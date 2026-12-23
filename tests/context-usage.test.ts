import { describe, it, expect } from 'vitest';
import { buildContextUsageInfo } from '../electron/context-usage';

describe('context-usage 口径', () => {
  it('有有效 assistant usage 时拆分为 measured + estimated，并给出自动压缩阈值', () => {
    const session: any = {
      model: { contextWindow: 100000 },
      settingsManager: {
        getCompactionSettings: () => ({
          enabled: true,
          reserveTokens: 10000,
          keepRecentTokens: 5000
        })
      },
      messages: [
        {
          role: 'assistant',
          stopReason: 'stop',
          usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150 }
        },
        { role: 'user', content: '后续问题' }
      ],
      getContextUsage: () => ({ tokens: 200, contextWindow: 100000, percent: 0.2 })
    };
    const info = buildContextUsageInfo(session);
    expect(info.tokens).toBe(200);
    expect(info.source).toBe('measured');
    expect(info.measuredTokens).toBe(150);
    expect(info.estimatedTokens).toBe(50);
    expect(info.autoCompactThreshold).toBe(90000);
    expect(info.autoCompactPercent).toBe(90);
  });

  it('压缩摘要之后的旧 usage 不作为 measured', () => {
    const session: any = {
      model: { contextWindow: 100000 },
      settingsManager: {
        getCompactionSettings: () => ({
          enabled: true,
          reserveTokens: 10000,
          keepRecentTokens: 5000
        })
      },
      messages: [
        { role: 'assistant', stopReason: 'stop', usage: { totalTokens: 80000 } },
        { role: 'compactionSummary', summary: '压缩' }
      ],
      getContextUsage: () => ({ tokens: 300, contextWindow: 100000 })
    };
    const info = buildContextUsageInfo(session);
    expect(info.source).toBe('estimated');
    expect(info.measuredTokens).toBeNull();
    expect(info.estimatedTokens).toBe(300);
  });
});
