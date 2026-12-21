import { describe, expect, it, vi } from 'vitest';
import { refreshSessionModelFromRegistry } from '../../electron/session-model-refresh';

function makeSession(initial: Record<string, unknown> | undefined) {
  const session: any = {
    agent: { state: { model: initial } },
    get model() {
      return this.agent.state.model;
    }
  };
  return session;
}

describe('refreshSessionModelFromRegistry', () => {
  it('替换为 registry 中的新模型对象，保留 provider/id、不改其他状态', () => {
    const before = { provider: 'custom', id: 'm1', contextWindow: 200_000, input: ['text'] };
    const fresh = {
      provider: 'custom',
      id: 'm1',
      contextWindow: 1_000_000,
      input: ['text', 'image']
    };
    const session = makeSession(before);
    const runtime = { getModel: vi.fn(() => fresh) };

    expect(refreshSessionModelFromRegistry(session, runtime)).toBe(true);
    expect(session.model).toBe(fresh);
    expect(session.model.provider).toBe('custom');
    expect(session.model.id).toBe('m1');
    expect(session.model.contextWindow).toBe(1_000_000);
    expect(session.model.input).toEqual(['text', 'image']);
  });

  it('模型/供应商被删除时保持原模型，不打断会话', () => {
    const before = { provider: 'custom', id: 'removed', contextWindow: 200_000 };
    const session = makeSession(before);
    const runtime = { getModel: vi.fn(() => undefined) };

    expect(refreshSessionModelFromRegistry(session, runtime)).toBe(false);
    expect(session.model).toBe(before);
  });

  it('registry 返回同一个对象时视为未变化', () => {
    const before = { provider: 'p', id: 'm' };
    const session = makeSession(before);
    const runtime = { getModel: vi.fn(() => before) };

    expect(refreshSessionModelFromRegistry(session, runtime)).toBe(false);
  });

  it('优先调用会话自带的 _refreshCurrentModelFromRegistry（与 SDK 自身语义一致）', () => {
    const before = { provider: 'p', id: 'm', contextWindow: 100 };
    const fresh = { provider: 'p', id: 'm', contextWindow: 1000 };
    const session = makeSession(before);
    session._refreshCurrentModelFromRegistry = vi.fn(() => {
      session.agent.state.model = fresh;
    });
    const runtime = { getModel: vi.fn(() => fresh) };

    expect(refreshSessionModelFromRegistry(session, runtime)).toBe(true);
    expect(session._refreshCurrentModelFromRegistry).toHaveBeenCalledTimes(1);
    expect(session.model).toBe(fresh);
    expect(runtime.getModel).not.toHaveBeenCalled();
  });

  it('缺少会话/模型或 runtime 时安全返回 false', () => {
    expect(refreshSessionModelFromRegistry(null, { getModel: vi.fn() })).toBe(false);
    expect(refreshSessionModelFromRegistry(makeSession(undefined), { getModel: vi.fn() })).toBe(
      false
    );
    const session = makeSession({ provider: 'p', id: 'm' });
    expect(refreshSessionModelFromRegistry(session, undefined)).toBe(false);
    expect(session.model).toEqual({ provider: 'p', id: 'm' });
  });
});
