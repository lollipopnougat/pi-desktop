import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { runHooksForEvent } from '../../electron/hooks/runner';
import { matchesHookMatcher, normalizeHook, isValidHookMatcher } from '../../electron/hooks/config';

let tmpRoot: string;
let cwd: string;
let userHooksPath: string;
const originalEnv = { ...process.env };

function writeUserHooks(hooks: unknown[]) {
  fs.writeFileSync(userHooksPath, JSON.stringify({ hooks }, null, 2), 'utf-8');
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-hooks-runner-'));
  cwd = path.join(tmpRoot, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  userHooksPath = path.join(tmpRoot, 'user-hooks.json');
  process.env.PI_DESKTOP_HOOKS_PATH = userHooksPath;
  process.env.PI_DESKTOP_HOOK_TRUST_PATH = path.join(tmpRoot, 'hooks-trust.json');
});

afterEach(() => {
  process.env = { ...originalEnv };
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {}
});

describe('hooks 配置：matcher / onError / async', () => {
  it('normalizeHook 补齐默认值并拒绝非法 matcher', () => {
    const normalized = normalizeHook({
      id: 'h1',
      event: 'tool_call',
      name: 'hook',
      command: 'echo hi',
      timeoutSec: 10,
      enabled: true
    });
    expect(normalized).toMatchObject({
      matcher: '',
      onError: 'continue',
      async: false
    });
    expect(
      normalizeHook({
        event: 'tool_call',
        command: 'echo hi',
        matcher: 'bash|write',
        onError: 'block',
        async: true
      })
    ).toMatchObject({ matcher: 'bash|write', onError: 'block', async: true });
    expect(normalizeHook({ event: 'tool_call', command: 'echo hi', matcher: '[invalid' })).toBe(
      null
    );
    expect(isValidHookMatcher('')).toBe(true);
    expect(isValidHookMatcher('*')).toBe(true);
    expect(isValidHookMatcher('bash|write')).toBe(true);
    expect(isValidHookMatcher('^read_.*$')).toBe(true);
    expect(isValidHookMatcher('bash|')).toBe(false);
    expect(isValidHookMatcher('[invalid')).toBe(false);
  });

  it('matchesHookMatcher：空/* 全匹配、| 精确、其它正则、非法正则不匹配', () => {
    expect(matchesHookMatcher('', 'bash')).toBe(true);
    expect(matchesHookMatcher('*', 'bash')).toBe(true);
    expect(matchesHookMatcher('bash|write', 'bash')).toBe(true);
    expect(matchesHookMatcher('bash|write', 'bash_output')).toBe(false);
    expect(matchesHookMatcher('^read', 'read_file')).toBe(true);
    expect(matchesHookMatcher('^read', 'bash_read')).toBe(false);
    expect(matchesHookMatcher('[invalid', 'bash')).toBe(false);
  });

  it('tool_call 按 matcher 过滤用户钩子', async () => {
    writeUserHooks([
      {
        id: 'h-bash',
        event: 'tool_call',
        name: 'bash',
        command: "node -e \"require('fs').writeFileSync('matched.txt','1')\"",
        timeoutSec: 10,
        matcher: 'bash',
        enabled: true
      },
      {
        id: 'h-other',
        event: 'tool_call',
        name: 'other',
        command: "node -e \"require('fs').writeFileSync('other.txt','1')\"",
        timeoutSec: 10,
        matcher: 'write|edit',
        enabled: true
      }
    ]);
    const summary = await runHooksForEvent('tool_call', { toolName: 'bash' }, cwd);
    expect(summary.ran).toBe(1);
    expect(fs.existsSync(path.join(cwd, 'matched.txt'))).toBe(true);
    expect(fs.existsSync(path.join(cwd, 'other.txt'))).toBe(false);

    const readSummary = await runHooksForEvent('tool_result', { toolName: 'read_file' }, cwd);
    expect(readSummary.ran).toBe(0);
  });
});

describe('hooks 执行策略', () => {
  it('观察型事件并发执行（总耗时接近最慢钩子而非串行之和）', async () => {
    const sleepCmd = (file: string) =>
      `node -e "setTimeout(()=>require('fs').writeFileSync('${file}','1'),500)"`;
    writeUserHooks([
      {
        id: 'a',
        event: 'agent_start',
        name: 'slow-a',
        command: sleepCmd('a.txt'),
        timeoutSec: 10,
        enabled: true
      },
      {
        id: 'b',
        event: 'agent_start',
        name: 'slow-b',
        command: sleepCmd('b.txt'),
        timeoutSec: 10,
        enabled: true
      }
    ]);
    const started = Date.now();
    const summary = await runHooksForEvent('agent_start', {}, cwd);
    const elapsed = Date.now() - started;
    expect(summary.ran).toBe(2);
    expect(summary.outcomes).toHaveLength(2);
    expect(fs.existsSync(path.join(cwd, 'a.txt'))).toBe(true);
    expect(fs.existsSync(path.join(cwd, 'b.txt'))).toBe(true);
    // 串行至少 1000ms+ 两个进程开销；并发约 500ms+ 开销
    expect(elapsed).toBeLessThan(900);
  });

  it('观察型 async 钩子后台运行：立即返回，完成后落盘', async () => {
    writeUserHooks([
      {
        id: 'bg',
        event: 'agent_start',
        name: 'background',
        command: "node -e \"setTimeout(()=>require('fs').writeFileSync('async.txt','1'),400)\"",
        timeoutSec: 10,
        async: true,
        enabled: true
      }
    ]);
    const started = Date.now();
    const summary = await runHooksForEvent('agent_start', {}, cwd);
    const elapsed = Date.now() - started;
    expect(summary.ran).toBe(1);
    expect(summary.asyncRunning).toBe(1);
    expect(summary.outcomes).toHaveLength(0);
    expect(elapsed).toBeLessThan(300);
    const target = path.join(cwd, 'async.txt');
    expect(await waitFor(() => fs.existsSync(target))).toBe(true);
  });

  it('可阻止事件 onError=block：非 0 退出码按阻止处理并带原因', async () => {
    writeUserHooks([
      {
        id: 'fail-block',
        event: 'tool_call',
        name: 'strict',
        command: 'node -e "process.stderr.write(\'boom\');process.exit(3)"',
        timeoutSec: 10,
        onError: 'block',
        enabled: true
      }
    ]);
    const strict = await runHooksForEvent('tool_call', { toolName: 'bash' }, cwd);
    expect(strict.blocked).toBe(true);
    expect(strict.reason).toContain('执行失败');
    expect(strict.reason).toContain('退出码 3');
    expect(strict.reason).toContain('boom');
  });

  it('可阻止事件默认 onError=continue：失败只记录不阻止', async () => {
    writeUserHooks([
      {
        id: 'fail-open',
        event: 'tool_call',
        name: 'loose',
        command: 'node -e "process.exit(3)"',
        timeoutSec: 10,
        enabled: true
      }
    ]);
    const summary = await runHooksForEvent('tool_call', { toolName: 'bash' }, cwd);
    expect(summary.blocked).toBe(false);
    expect(summary.outcomes[0].exitCode).toBe(3);
  });

  it('可阻止事件仍保持串行与退出码 2 阻止语义', async () => {
    writeUserHooks([
      {
        id: 'first',
        event: 'tool_call',
        name: 'first',
        command: "node -e \"require('fs').writeFileSync('first.txt','1')\"",
        timeoutSec: 10,
        enabled: true
      },
      {
        id: 'second',
        event: 'tool_call',
        name: 'second',
        command: 'node -e "process.stderr.write(\'denied\');process.exit(2)"',
        timeoutSec: 10,
        enabled: true
      },
      {
        id: 'third',
        event: 'tool_call',
        name: 'third',
        command: "node -e \"require('fs').writeFileSync('third.txt','1')\"",
        timeoutSec: 10,
        enabled: true
      }
    ]);
    const summary = await runHooksForEvent('tool_call', { toolName: 'bash' }, cwd);
    expect(summary.blocked).toBe(true);
    expect(summary.reason).toBe('denied');
    expect(summary.outcomes).toHaveLength(2);
    expect(fs.existsSync(path.join(cwd, 'first.txt'))).toBe(true);
    expect(fs.existsSync(path.join(cwd, 'third.txt'))).toBe(false);
  });
});
