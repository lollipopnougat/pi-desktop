import { describe, it, expect } from 'vitest';
import {
  buildCompactionInstructions,
  extractTodoSnapshot,
  shrinkPreparation
} from '../../electron/compaction/extension';
import {
  interruptionExtensionFactory,
  INTERRUPTION_REMINDER_TYPE
} from '../../electron/interruption/extension';

describe('compaction 增强辅助函数', () => {
  it('从 branchEntries 提取最近一次 update_plan 的 TODO 清单', () => {
    const branchEntries = [
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolName: 'update_plan',
          details: {
            phases: [
              {
                name: '实现',
                tasks: [
                  { status: 'done', content: '压缩指令' },
                  { status: 'pending', content: '校验重试' }
                ]
              }
            ]
          }
        }
      }
    ];
    const text = extractTodoSnapshot(branchEntries);
    expect(text).toContain('- [done] 压缩指令');
    expect(text).toContain('- [pending] 校验重试');
  });

  it('组装自定义指令、TODO 与恢复指针', () => {
    const text = buildCompactionInstructions({
      customInstructions: '重点关注数据库迁移',
      todoSnapshot: '- [pending] 补测试',
      sessionFile: '/tmp/s.jsonl',
      leafEntryId: 'leaf-1',
      tokensBefore: 12000
    });
    expect(text).toContain('重点关注数据库迁移');
    expect(text).toContain('补测试');
    expect(text).toContain('/tmp/s.jsonl');
    expect(text).toContain('leaf-1');
    expect(text).toContain('12000');
  });

  it('shrinkPreparation 截断长字符串且不修改原对象', () => {
    const long = 'x'.repeat(1000);
    const prep: any = {
      messagesToSummarize: [{ role: 'user', content: long }],
      turnPrefixMessages: [{ role: 'assistant', content: 'short' }]
    };
    const shrunk: any = shrinkPreparation(prep, 100);
    expect(shrunk.messagesToSummarize[0].content.length).toBeLessThan(long.length);
    expect(prep.messagesToSummarize[0].content).toBe(long);
    expect(shrunk.turnPrefixMessages[0].content).toBe('short');
  });
});

describe('interruption 扩展', () => {
  it('aborted 轮次后下一条 user 消息注入隐藏提醒，custom run 不消费', () => {
    const handlers: Record<string, any> = {};
    const ext: any = interruptionExtensionFactory();
    ext.factory({ on: (name: string, fn: any) => (handlers[name] = fn) });
    handlers.agent_end({ messages: [{ role: 'assistant', stopReason: 'aborted' }] });
    expect(handlers.before_agent_start({ messageType: 'custom' })).toBeUndefined();
    const res = handlers.before_agent_start({ messageType: 'user' });
    expect(res?.message?.customType).toBe(INTERRUPTION_REMINDER_TYPE);
    expect(res?.message?.display).toBe(false);
    expect(handlers.before_agent_start({ messageType: 'user' })).toBeUndefined();
  });
});
