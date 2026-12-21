/**
 * Goal 与 Plan 的主进程侧互斥（Plan 优先）：
 * - 进入 plan 时 PiBridge 调 GoalController.pauseForPlan：暂停 active goal、中止当前 turn、
 *   且 refreshGoalToolVisibility 在 plan 期间不得把 goal 工具加回白名单
 * - 恢复 goal（resumeGoal）先退出 plan，再恢复并触发续跑
 * - goal 扩展钩子在 plan 期间整体让位（假 controller 没有 isPlanActive 也要兼容）
 */
import { describe, expect, it, vi } from 'vitest';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { GoalController } from '../../electron/goal/controller';
import { goalExtensionFactory } from '../../electron/goal/extension';
import type { GoalController as GoalControllerType } from '../../electron/goal/controller';

function makeHarness() {
  let planActive = false;
  let activeTools = ['read', 'write', 'goal_complete', 'goal_blocked'];
  const allToolNames = ['read', 'write', 'goal_complete', 'goal_blocked'];
  const session = {
    isStreaming: false,
    abort: vi.fn(),
    getActiveToolNames: vi.fn(() => activeTools.slice()),
    setActiveToolsByName: vi.fn((names: string[]) => {
      activeTools = names.slice();
    }),
    getAllTools: vi.fn(() => allToolNames.map((name) => ({ name }))),
    getSessionStats: vi.fn(() => ({
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    })),
    sendUserMessage: vi.fn(),
    messages: [],
    sessionManager: {
      getBranch: () => [],
      appendCustomEntry: vi.fn()
    }
  };
  const host = {
    current: () => session,
    cwd: () => '/project',
    sendSessionEvent: () => true,
    setPlanMode: vi.fn((enabled: boolean) => {
      planActive = enabled;
    }),
    isPlanActive: () => planActive
  };
  const controller = new GoalController({} as any, host as any);
  return {
    controller,
    session,
    host,
    setPlanActive: (value: boolean) => {
      planActive = value;
    },
    setActiveTools: (names: string[]) => {
      activeTools = names.slice();
    },
    activeTools: () => activeTools
  };
}

describe('GoalController 与 Plan 互斥（主进程侧）', () => {
  it('pauseForPlan 暂停 active goal、中止 turn，且 plan 期间不把 goal 工具加回白名单', () => {
    const h = makeHarness();
    expect(h.controller.createGoal('长期目标')).toBe(true);
    expect(h.controller.rt.goal?.status).toBe('active');

    // 模拟 PiBridge.setPlanModeFor：先进入 planning（工具集被 plan 换成白名单）
    h.setPlanActive(true);
    h.setActiveTools(['read', 'grep', 'find', 'ls', 'ask', 'propose_plan']);
    h.session.abort.mockClear();

    h.controller.pauseForPlan();

    expect(h.controller.rt.goal?.status).toBe('paused');
    expect(h.session.abort).toHaveBeenCalled();
    // plan 白名单保持纯净：refreshGoalToolVisibility 提前返回，不注入 goal_complete/goal_blocked
    expect(h.activeTools()).toEqual(['read', 'grep', 'find', 'ls', 'ask', 'propose_plan']);

    // 即使 plan 期间别处再调 refresh，也不会污染白名单
    h.controller.refreshGoalToolVisibility();
    expect(h.activeTools()).toEqual(['read', 'grep', 'find', 'ls', 'ask', 'propose_plan']);
  });

  it('pauseForPlan 对非 active goal 是无操作', () => {
    const h = makeHarness();
    h.setPlanActive(true);
    h.controller.pauseForPlan();
    expect(h.controller.rt.goal).toBeNull();
    expect(h.session.abort).not.toHaveBeenCalled();
  });

  it('resumeGoal 先退出 plan（setPlanMode(false)），再恢复目标并重新拿回 goal 工具', () => {
    const h = makeHarness();
    h.controller.createGoal('长期目标');
    h.setPlanActive(true);
    h.setActiveTools(['read', 'grep', 'find', 'ls', 'ask', 'propose_plan']);
    h.controller.pauseForPlan();
    expect(h.controller.rt.goal?.status).toBe('paused');
    h.host.setPlanMode.mockClear();

    h.controller.resumeGoal();

    expect(h.host.setPlanMode).toHaveBeenCalledWith(false);
    expect(h.controller.rt.goal?.status).toBe('active');
    expect(h.activeTools()).toContain('goal_complete');
    expect(h.activeTools()).toContain('goal_blocked');
  });
});

describe('goal 扩展钩子在 plan 模式期间让位', () => {
  type Handler = (event: unknown, ctx: unknown) => unknown;

  function setup(isPlanActive: boolean) {
    const rt = {
      goal: {
        id: 'g1',
        text: 'x',
        status: 'active',
        startedAt: 0,
        updatedAt: 0,
        iteration: 1,
        tokensUsed: 0,
        timeUsedSeconds: 0,
        baselineTokens: 0,
        automaticModelTurns: 0,
        toolFreeRepeatCount: 0
      },
      isOwnContinuation: vi.fn(() => false),
      claimContinuation: vi.fn(() => true),
      beginAgentRun: vi.fn(),
      finishAgentRun: vi.fn(() => ({ shouldContinue: true })),
      requestContinuation: vi.fn(),
      dispatchContinuation: vi.fn(() => 'CONTINUE'),
      shouldBlockToolCall: vi.fn(() => true),
      markToolAttempted: vi.fn(),
      flushUsage: vi.fn(),
      setLastAssistantText: vi.fn(),
      resetSafetyEpoch: vi.fn(),
      clearDeferral: vi.fn()
    };
    const controller = {
      rt,
      isPlanActive: () => isPlanActive
    } as unknown as GoalControllerType;
    const handlers = new Map<string, Handler>();
    const api = {
      on: vi.fn((name: string, handler: Handler) => handlers.set(name, handler)),
      registerTool: vi.fn(),
      registerCommand: vi.fn(),
      sendMessage: vi.fn(),
      sendUserMessage: vi.fn()
    };
    goalExtensionFactory(controller).factory(api as unknown as ExtensionAPI);
    return { handlers, rt, api };
  }

  it('plan 期间 before_agent_start / tool_call / agent_end / agent_settled / input / message_end 都不介入', () => {
    const { handlers, rt, api } = setup(true);
    const ctx = { abort: vi.fn(), isIdle: () => true, hasPendingMessages: () => false };

    expect(
      handlers.get('before_agent_start')?.(
        {
          messageType: 'user',
          prompt: 'hi',
          systemPrompt: 'BASE',
          systemPromptOptions: {}
        },
        ctx
      )
    ).toBeUndefined();
    expect(rt.beginAgentRun).not.toHaveBeenCalled();

    expect(handlers.get('tool_call')?.({ toolName: 'bash', input: {} }, ctx)).toBeUndefined();
    expect(rt.shouldBlockToolCall).not.toHaveBeenCalled();
    expect(ctx.abort).not.toHaveBeenCalled();

    handlers.get('tool_execution_end')?.({}, ctx);
    expect(rt.flushUsage).not.toHaveBeenCalled();

    handlers.get('message_end')?.({ message: { role: 'assistant', content: 'hello' } }, ctx);
    expect(rt.setLastAssistantText).not.toHaveBeenCalled();

    handlers.get('agent_end')?.({ messages: [] }, ctx);
    expect(rt.finishAgentRun).not.toHaveBeenCalled();
    expect(rt.requestContinuation).not.toHaveBeenCalled();

    handlers.get('agent_settled')?.({}, ctx);
    expect(rt.dispatchContinuation).not.toHaveBeenCalled();
    expect(api.sendUserMessage).not.toHaveBeenCalled();

    expect(handlers.get('input')?.({ text: 'hi', source: 'interactive' }, ctx)).toBeUndefined();
    expect(rt.resetSafetyEpoch).not.toHaveBeenCalled();
  });

  it('plan 不活跃时 goal 钩子照常工作（含测试用假 controller 无 isPlanActive 方法）', () => {
    const { rt } = setup(false);
    // 兼容没有 isPlanActive 的假 controller（如 extension-before-agent-start.test.ts）
    const handlers = new Map<string, Handler>();
    const api = {
      on: vi.fn((name: string, handler: Handler) => handlers.set(name, handler)),
      registerTool: vi.fn(),
      registerCommand: vi.fn(),
      sendMessage: vi.fn(),
      sendUserMessage: vi.fn()
    };
    goalExtensionFactory({ rt } as unknown as GoalControllerType).factory(
      api as unknown as ExtensionAPI
    );
    const ctx = { abort: vi.fn(), isIdle: () => true, hasPendingMessages: () => false };
    handlers.get('tool_call')?.({ toolName: 'bash', input: {} }, ctx);
    expect(rt.shouldBlockToolCall).toHaveBeenCalled();
  });
});
