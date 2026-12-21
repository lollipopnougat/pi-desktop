/**
 * PermissionController 持久化规则集成单测：
 * - deny 规则在 allow-all 之外所有策略中最先拦截，不弹审批
 * - allow 规则在 ask-all / auto-safe 放行；危险命令仍弹审批；classifier-auto 不吃 allow 规则
 * - resolvePermission('allow-rule' / 'deny-rule' / 'deny' + 原因) 的落盘与模型可见理由
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const { tmpDir } = vi.hoisted(() => {
  const { join } = require('path') as typeof import('path');
  const { tmpdir } = require('os') as typeof import('os');
  const dir = join(
    tmpdir(),
    `pi-desktop-permission-rules-controller-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  return { tmpDir: dir };
});

vi.mock('../../electron/config-dir', () => ({ DESKTOP_AGENT_DIR: tmpDir }));

import { PermissionController } from '../../electron/permission/controller';
import { readPermissionRules, writePermissionRules } from '../../electron/permission/rules';

const BASH = (command: string) => ({ command });

function makeFakeBridge() {
  const requests: any[] = [];
  const win = {
    isDestroyed: () => false,
    webContents: {
      send: (_channel: string, request: any) => {
        requests.push(request);
      }
    }
  };
  const bridge = {
    win,
    agentDir: tmpDir,
    modelRuntime: null,
    sendSessionEvent: (channel: string, request: unknown) => {
      win.webContents.send(channel, request);
      return true;
    }
  } as any;
  const host = {
    current: () => null,
    cwd: () => tmpDir,
    sendSessionEvent: (channel: string, request: unknown) => {
      win.webContents.send(channel, request);
      return true;
    }
  };
  return { bridge, host, requests };
}

/** 跑一次闸门：若弹审批，记录请求并按 settle 决策结算（默认 deny） */
async function runGate(
  ctrl: PermissionController,
  fake: ReturnType<typeof makeFakeBridge>,
  toolName: string,
  input: unknown,
  settle?: (ctrl: PermissionController, id: string) => void
): Promise<{ blocked: boolean; reason?: string; pushed: boolean; request?: any }> {
  fake.requests.length = 0;
  let settled = false;
  const promise = ctrl.gateForTest(toolName, input).then((result) => {
    settled = true;
    return result;
  });
  for (let i = 0; i < 200 && !settled && fake.requests.length === 0; i += 1) {
    await Promise.resolve();
  }
  const pushed = fake.requests.length > 0;
  const request = pushed ? fake.requests[fake.requests.length - 1] : undefined;
  if (pushed) {
    if (settle) settle(ctrl, request.id);
    else ctrl.resolvePermission(request.id, 'deny');
  }
  const result = await promise;
  return { blocked: !!result?.block, reason: result?.reason, pushed, request };
}

beforeEach(() => {
  process.env.PI_PERMISSION_RULES = path.join(tmpDir, `permission-rules-${Math.random()}.json`);
  writePermissionRules([]);
});

afterEach(() => {
  delete process.env.PI_PERMISSION_RULES;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('PermissionController persistent rules', () => {
  it('deny rule blocks without approval in ask-all / auto-safe / reviewer-auto', async () => {
    const saved = writePermissionRules([
      { tool: 'bash', pattern: 'rm -rf', action: 'deny' },
      { tool: 'write', pattern: '*', action: 'deny' }
    ]);
    expect(saved).toHaveLength(2);
    for (const policy of ['ask-all', 'auto-safe', 'reviewer-auto'] as const) {
      const fake = makeFakeBridge();
      const ctrl = new PermissionController(fake.bridge, fake.host);
      ctrl.setPolicy(policy);
      const r = await runGate(ctrl, fake, 'bash', BASH('echo ok && rm -rf dist'));
      expect(r.pushed, policy).toBe(false);
      expect(r.blocked, policy).toBe(true);
      expect(r.reason).toContain('持久化拒绝规则');
      expect(r.reason).toContain('不要尝试');
      const w = await runGate(ctrl, fake, 'write', { path: 'a.ts', content: '' });
      expect(w.pushed, policy).toBe(false);
      expect(w.blocked, policy).toBe(true);
    }
  });

  it('deny rule is ignored under allow-all policy', async () => {
    writePermissionRules([{ tool: 'bash', pattern: 'rm -rf', action: 'deny' }]);
    const fake = makeFakeBridge();
    const ctrl = new PermissionController(fake.bridge, fake.host);
    ctrl.setPolicy('allow-all');
    const r = await runGate(ctrl, fake, 'bash', BASH('rm -rf /tmp/x'));
    expect(r.pushed).toBe(false);
    expect(r.blocked).toBe(false);
  });

  it('deny rule wins over allow rule with same prefix', async () => {
    writePermissionRules([
      { tool: 'bash', pattern: 'npm run', action: 'allow' },
      { tool: 'bash', pattern: 'npm run deploy', action: 'deny' }
    ]);
    const fake = makeFakeBridge();
    const ctrl = new PermissionController(fake.bridge, fake.host);
    ctrl.setPolicy('ask-all');
    const r = await runGate(ctrl, fake, 'bash', BASH('npm run deploy'));
    expect(r.pushed).toBe(false);
    expect(r.blocked).toBe(true);
    expect(r.reason).toContain('bash: npm run deploy');
  });

  it('allow rule skips approval in ask-all / auto-safe, but not dangerous commands', async () => {
    writePermissionRules([
      { tool: 'bash', pattern: 'npm run', action: 'allow' },
      { tool: 'bash', pattern: 'rm -rf', action: 'allow' }
    ]);
    for (const policy of ['ask-all', 'auto-safe'] as const) {
      const fake = makeFakeBridge();
      const ctrl = new PermissionController(fake.bridge, fake.host);
      ctrl.setPolicy(policy);
      const r = await runGate(ctrl, fake, 'bash', BASH('npm run build && npm run test'));
      expect(r.pushed, policy).toBe(false);
      expect(r.blocked, policy).toBe(false);

      // 危险的 rm -rf 即使有 allow 规则也仍要人工确认
      const d = await runGate(ctrl, fake, 'bash', BASH('rm -rf dist'));
      expect(d.pushed, policy).toBe(true);
      expect(d.request.danger).toBeTruthy();
    }
  });

  it('allow rule does not short-circuit classifier-auto', async () => {
    writePermissionRules([{ tool: 'bash', pattern: 'npm run', action: 'allow' }]);
    const fake = makeFakeBridge();
    const ctrl = new PermissionController(fake.bridge, fake.host);
    ctrl.setPolicy('classifier-auto');
    const r = await runGate(ctrl, fake, 'bash', BASH('npm run build'));
    // 未配置决策模型 → 未能判定 → 回退人工审批；allow 规则不该跳过模型分支
    expect(r.pushed).toBe(true);
    expect(r.request.classifier).toBeTruthy();
  });

  it('allow-rule decision persists rule and later calls skip approval', async () => {
    const fake = makeFakeBridge();
    const ctrl = new PermissionController(fake.bridge, fake.host);
    ctrl.setPolicy('ask-all');
    const first = await runGate(ctrl, fake, 'bash', BASH('npm run build'), (c, id) =>
      c.resolvePermission(id, 'allow-rule')
    );
    expect(first.pushed).toBe(true);
    expect(first.blocked).toBe(false);
    expect(first.request.ruleSuggestion).toEqual({ tool: 'bash', pattern: 'npm run' });
    expect(readPermissionRules()).toEqual([
      expect.objectContaining({ tool: 'bash', pattern: 'npm run', action: 'allow' })
    ]);
    const second = await runGate(ctrl, fake, 'bash', BASH('npm run test'));
    expect(second.pushed).toBe(false);
    expect(second.blocked).toBe(false);
  });

  it('deny-rule decision persists rule, blocks current call and future calls', async () => {
    const fake = makeFakeBridge();
    const ctrl = new PermissionController(fake.bridge, fake.host);
    ctrl.setPolicy('ask-all');
    const first = await runGate(ctrl, fake, 'bash', BASH('npm publish --access public'), (c, id) =>
      c.resolvePermission(id, 'deny-rule')
    );
    expect(first.pushed).toBe(true);
    expect(first.blocked).toBe(true);
    expect(first.reason).toContain('持久化拒绝规则');
    expect(readPermissionRules()).toEqual([
      expect.objectContaining({ tool: 'bash', pattern: 'npm publish', action: 'deny' })
    ]);
    const second = await runGate(ctrl, fake, 'bash', BASH('npm publish'));
    expect(second.pushed).toBe(false);
    expect(second.blocked).toBe(true);
    expect(second.reason).toContain('不要尝试');
  });

  it('deny reason is forwarded to the model in block reason', async () => {
    const fake = makeFakeBridge();
    const ctrl = new PermissionController(fake.bridge, fake.host);
    ctrl.setPolicy('ask-all');
    const r = await runGate(ctrl, fake, 'write', { path: 'src/a.ts', content: 'x' }, (c, id) =>
      c.resolvePermission(id, 'deny', '  不要修改这个文件，先用 plan 讨论  ')
    );
    expect(r.blocked).toBe(true);
    expect(r.reason).toContain('用户给出的原因：不要修改这个文件，先用 plan 讨论。');
  });

  it('allow-rule is downgraded to single allow when classifier is present', async () => {
    const fake = makeFakeBridge();
    const ctrl = new PermissionController(fake.bridge, fake.host);
    ctrl.setPolicy('classifier-auto');
    const r = await runGate(ctrl, fake, 'bash', BASH('npm run build'), (c, id) =>
      c.resolvePermission(id, 'allow-rule')
    );
    expect(r.pushed).toBe(true);
    expect(r.blocked).toBe(false);
    expect(readPermissionRules()).toEqual([]);
  });
});
