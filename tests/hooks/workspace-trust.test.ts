import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { runHooksForEvent } from '../../electron/hooks/runner';
import {
  evaluateWorkspaceHooks,
  trustWorkspaceHook,
  workspaceIdentity,
  trustStorePath,
  markHookNoticesRead,
  getUnreadHookNoticeCount,
  __resetNoticesForTest
} from '../../electron/hooks/workspace-trust';

let tmpRoot: string;
let cwd: string;
let trustPath: string;
let userHooksPath: string;
const originalEnv = { ...process.env };

function writeProjectHooks(hooks: unknown[]) {
  const file = path.join(cwd, '.pi-desktop', 'hooks.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hooks }, null, 2), 'utf-8');
}

function writeProjectHook(partial: Record<string, unknown>) {
  writeProjectHooks([
    {
      id: 'proj-1',
      event: 'tool_call',
      name: 'project hook',
      command: "node -e \"require('fs').writeFileSync('ran.txt','1')\"",
      timeoutSec: 10,
      enabled: true,
      ...partial
    }
  ]);
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-hooks-trust-'));
  cwd = path.join(tmpRoot, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  trustPath = path.join(tmpRoot, 'hooks-trust.json');
  userHooksPath = path.join(tmpRoot, 'user-hooks.json');
  process.env.PI_DESKTOP_HOOK_TRUST_PATH = trustPath;
  process.env.PI_DESKTOP_HOOKS_PATH = userHooksPath;
  __resetNoticesForTest();
});

afterEach(() => {
  process.env = { ...originalEnv };
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {}
});

describe('项目级 hooks 信任模型', () => {
  it('项目 hooks 默认不信任：命中时跳过执行、会话不阻塞、记录未读通知', async () => {
    writeProjectHook({});
    const info = evaluateWorkspaceHooks(cwd);
    expect(info.hooks).toHaveLength(1);
    expect(info.hooks[0].trustState).toBe('untrusted');

    const summary = await runHooksForEvent('tool_call', { toolName: 'bash' }, cwd);
    expect(summary.ran).toBe(0);
    expect(summary.blocked).toBe(false);
    expect(summary.skipped?.[0]).toMatchObject({
      hookId: 'proj-1',
      scope: 'project',
      reasonCode: 'untrusted'
    });
    expect(fs.existsSync(path.join(cwd, 'ran.txt'))).toBe(false);
    expect(getUnreadHookNoticeCount(cwd)).toBe(1);

    markHookNoticesRead(cwd);
    expect(getUnreadHookNoticeCount(cwd)).toBe(0);
  });

  it('逐条信任后执行；命令是直接入口脚本时绑定脚本内容，改动即失效', async () => {
    const script = path.join(cwd, 'check.js');
    fs.writeFileSync(script, "require('fs').writeFileSync('script-ran.txt','v1')", 'utf-8');
    writeProjectHook({
      command: 'node ./check.js',
      event: 'agent_start'
    });

    const info = evaluateWorkspaceHooks(cwd);
    expect(info.hooks[0].scriptBound).toBe(true);
    expect(info.hooks[0].scriptRel).toBe('check.js');
    expect(info.hooks[0].trustState).toBe('untrusted');

    const res = trustWorkspaceHook(cwd, 'proj-1');
    expect(res.ok).toBe(true);
    expect(evaluateWorkspaceHooks(cwd).hooks[0].trustState).toBe('trusted');

    const first = await runHooksForEvent('agent_start', {}, cwd);
    expect(first.ran).toBe(1);
    expect(fs.readFileSync(path.join(cwd, 'script-ran.txt'), 'utf-8')).toBe('v1');

    // 脚本内容变更 → 信任自动失效，执行被跳过
    fs.writeFileSync(script, "require('fs').writeFileSync('script-ran.txt','v2')", 'utf-8');
    expect(evaluateWorkspaceHooks(cwd).hooks[0].trustState).toBe('changed');
    fs.rmSync(path.join(cwd, 'script-ran.txt'));
    const second = await runHooksForEvent('agent_start', {}, cwd);
    expect(second.ran).toBe(0);
    expect(second.skipped?.[0].reasonCode).toBe('digest_changed');
    expect(fs.existsSync(path.join(cwd, 'script-ran.txt'))).toBe(false);

    // 重新信任后可执行新内容
    expect(trustWorkspaceHook(cwd, 'proj-1').ok).toBe(true);
    const third = await runHooksForEvent('agent_start', {}, cwd);
    expect(third.ran).toBe(1);
    expect(fs.readFileSync(path.join(cwd, 'script-ran.txt'), 'utf-8')).toBe('v2');
  });

  it('入口脚本缺失/不可读时不可信任且执行跳过', async () => {
    writeProjectHook({ command: 'bash ./missing.sh', event: 'agent_start' });
    const info = evaluateWorkspaceHooks(cwd);
    expect(info.hooks[0].trustState).toBe('untrustable');
    expect(info.hooks[0].error).toContain('missing.sh');

    const res = trustWorkspaceHook(cwd, 'proj-1');
    expect(res.ok).toBe(false);
    expect(res.error).toContain('missing.sh');

    const summary = await runHooksForEvent('agent_start', {}, cwd);
    expect(summary.ran).toBe(0);
    expect(summary.skipped?.[0].reasonCode).toBe('untrustable');
  });

  it('复合命令/非直接脚本只做声明级信任并带提示；启停与改名不影响信任', async () => {
    writeProjectHook({ command: 'echo hello && echo world', event: 'agent_start' });
    const info = evaluateWorkspaceHooks(cwd);
    expect(info.hooks[0].scriptBound).toBe(false);
    expect(info.hooks[0].hint).toBe('只信任这条命令本身，不检查它调用的脚本');

    expect(trustWorkspaceHook(cwd, 'proj-1').ok).toBe(true);
    writeProjectHook({
      command: 'echo hello && echo world',
      event: 'agent_start',
      enabled: false,
      name: 'renamed'
    });
    const after = evaluateWorkspaceHooks(cwd);
    expect(after.hooks[0].trustState).toBe('trusted');
    expect(after.hooks[0].hint).toBe('只信任这条命令本身，不检查它调用的脚本');
  });

  it('超时/命令变更使声明级信任失效', async () => {
    writeProjectHook({ command: 'echo hi', event: 'agent_start', timeoutSec: 10 });
    expect(trustWorkspaceHook(cwd, 'proj-1').ok).toBe(true);
    writeProjectHook({ command: 'echo hi', event: 'agent_start', timeoutSec: 20 });
    expect(evaluateWorkspaceHooks(cwd).hooks[0].trustState).toBe('changed');
  });

  it('matcher/onError/async 变更也使信任失效（默认值不改变旧 digest）', () => {
    writeProjectHook({ command: 'echo hi', event: 'tool_call', matcher: 'bash' });
    expect(trustWorkspaceHook(cwd, 'proj-1').ok).toBe(true);
    expect(evaluateWorkspaceHooks(cwd).hooks[0].trustState).toBe('trusted');

    writeProjectHook({ command: 'echo hi', event: 'tool_call', matcher: 'write' });
    expect(evaluateWorkspaceHooks(cwd).hooks[0].trustState).toBe('changed');
    expect(trustWorkspaceHook(cwd, 'proj-1').ok).toBe(true);

    writeProjectHook({
      command: 'echo hi',
      event: 'tool_call',
      matcher: 'write',
      onError: 'block'
    });
    expect(evaluateWorkspaceHooks(cwd).hooks[0].trustState).toBe('changed');
    expect(trustWorkspaceHook(cwd, 'proj-1').ok).toBe(true);

    writeProjectHook({
      command: 'echo hi',
      event: 'tool_call',
      matcher: 'write',
      onError: 'block',
      async: true
    });
    expect(evaluateWorkspaceHooks(cwd).hooks[0].trustState).toBe('changed');
  });

  it('信任存储损坏时 fail-closed（全部未信任）并把坏文件改名保留', () => {
    writeProjectHook({ command: 'echo hi', event: 'agent_start' });
    fs.writeFileSync(trustPath, '{ not valid json', 'utf-8');

    const info = evaluateWorkspaceHooks(cwd);
    expect(info.storeError).toContain('损坏');
    expect(info.hooks[0].trustState).toBe('untrusted');
    expect(fs.existsSync(trustPath)).toBe(false);
    const corruptFiles = fs.readdirSync(tmpRoot).filter((f) => f.includes('.corrupt-'));
    expect(corruptFiles).toHaveLength(1);

    // 损坏后仍可重新逐条信任（新存储从空开始）
    expect(trustWorkspaceHook(cwd, 'proj-1').ok).toBe(true);
    expect(evaluateWorkspaceHooks(cwd).hooks[0].trustState).toBe('trusted');
  });

  it('schema 不合法（缺字段/非法 digest）同样按损坏处理', () => {
    writeProjectHook({ command: 'echo hi', event: 'agent_start' });
    fs.writeFileSync(
      trustStorePath(),
      JSON.stringify({
        version: 1,
        workspaces: { [workspaceIdentity(cwd)]: { hooks: { k: { digest: 'bad', trustedAt: 1 } } } }
      }),
      'utf-8'
    );
    const info = evaluateWorkspaceHooks(cwd);
    expect(info.storeError).toBeDefined();
    expect(info.hooks[0].trustState).toBe('untrusted');
  });

  it('用户级 hooks 不受项目信任存储影响，始终执行', async () => {
    fs.writeFileSync(
      userHooksPath,
      JSON.stringify({
        hooks: [
          {
            id: 'user-1',
            event: 'agent_start',
            name: 'user hook',
            command: "node -e \"require('fs').writeFileSync('user-ran.txt','1')\"",
            timeoutSec: 10,
            enabled: true
          }
        ]
      }),
      'utf-8'
    );
    fs.writeFileSync(trustPath, 'corrupt', 'utf-8');
    const summary = await runHooksForEvent('agent_start', {}, cwd);
    expect(summary.ran).toBe(1);
    expect(fs.existsSync(path.join(cwd, 'user-ran.txt'))).toBe(true);
  });

  it('同一 git 仓库的 worktree 共享 workspaceIdentity', () => {
    const repo = path.join(tmpRoot, 'repo');
    fs.mkdirSync(path.join(repo, '.git', 'worktrees', 'wt'), { recursive: true });
    const wt = path.join(tmpRoot, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(
      path.join(wt, '.git'),
      `gitdir: ${path.join(repo, '.git', 'worktrees', 'wt')}`,
      'utf-8'
    );

    const repoId = workspaceIdentity(repo);
    const wtId = workspaceIdentity(wt);
    expect(wtId).toBe(repoId);
    expect(workspaceIdentity(cwd)).not.toBe(repoId);
  });
});
