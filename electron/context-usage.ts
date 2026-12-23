/**
 * 上下文占用统计：把 SDK 的 contextUsage 与「实测 / 估算」口径、自动压缩阈值组合成
 * 渲染进程可直接展示的结构。
 *
 * SDK 的 estimateProjectedContextTokens 在有有效 assistant usage 时返回
 * usageTokens + trailingTokens，压缩后/无 usage 时退化为纯消息估算。
 * 这里不重复估算，只按当前投影消息判断最后一个有效 usage 是否可信，
 * 并把总占用拆成「实测 usage」+「其后追加消息的估算」两部分。
 */

export interface ContextUsageInfo {
  /** 当前上下文占用 token（未知时为 null） */
  tokens: number | null;
  contextWindow: number | null;
  percent: number | null;
  /** measured = 有有效 assistant usage；estimated = 纯消息估算；unknown = 尚无数据 */
  source: 'measured' | 'estimated' | 'unknown';
  /** 实测 usage 部分（无有效 usage 时为 null） */
  measuredTokens: number | null;
  /** 估算补足部分（含纯估算场景的全部 tokens） */
  estimatedTokens: number | null;
  /** 自动压缩阈值（contextWindow - reserveTokens）；压缩关闭或窗口未知时为 null */
  autoCompactThreshold: number | null;
  autoCompactPercent: number | null;
  compactionEnabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
}

const DEFAULT_COMPACTION = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };

function usageTotal(usage: any): number {
  if (!usage) return 0;
  if (typeof usage.totalTokens === 'number' && usage.totalTokens > 0) return usage.totalTokens;
  return (
    (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)
  );
}

function isValidAssistantUsage(msg: any): number {
  if (!msg || msg.role !== 'assistant') return 0;
  if (msg.stopReason === 'aborted' || msg.stopReason === 'error') return 0;
  return usageTotal(msg.usage);
}

function getMeasuredUsageTokens(session: any): number | null {
  try {
    const messages: any[] = Array.isArray(session?.messages) ? session.messages : [];
    // 压缩后的旧 assistant usage 反映的是压缩前的上下文大小：只看最后一次压缩之后的消息
    let lastCompactionIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      const role = messages[i]?.role;
      if (role === 'compactionSummary') {
        lastCompactionIdx = i;
        break;
      }
    }
    for (let i = messages.length - 1; i > lastCompactionIdx; i--) {
      const total = isValidAssistantUsage(messages[i]);
      if (total > 0) return total;
    }
  } catch {
    /* 结构异常时退化为纯估算 */
  }
  return null;
}

function getCompactionSettings(session: any): {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
} {
  try {
    const s = session?.settingsManager?.getCompactionSettings?.(session?.model);
    if (s && typeof s === 'object') {
      return {
        enabled: s.enabled !== false,
        reserveTokens:
          typeof s.reserveTokens === 'number' && s.reserveTokens >= 0
            ? s.reserveTokens
            : DEFAULT_COMPACTION.reserveTokens,
        keepRecentTokens:
          typeof s.keepRecentTokens === 'number' && s.keepRecentTokens >= 0
            ? s.keepRecentTokens
            : DEFAULT_COMPACTION.keepRecentTokens
      };
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_COMPACTION };
}

export function buildContextUsageInfo(session: any): ContextUsageInfo {
  const compaction = getCompactionSettings(session);
  let tokens: number | null = null;
  let contextWindow: number | null =
    typeof session?.model?.contextWindow === 'number' && session.model.contextWindow > 0
      ? session.model.contextWindow
      : null;
  let percent: number | null = null;

  try {
    const usage = session?.getContextUsage?.();
    if (usage) {
      if (typeof usage.tokens === 'number') tokens = usage.tokens;
      if (typeof usage.contextWindow === 'number' && usage.contextWindow > 0) {
        contextWindow = usage.contextWindow;
      }
      if (typeof usage.percent === 'number') percent = usage.percent;
    }
  } catch {
    /* ignore */
  }

  if (tokens != null && contextWindow && contextWindow > 0) {
    percent = (tokens / contextWindow) * 100;
  }

  let source: ContextUsageInfo['source'] = 'unknown';
  let measuredTokens: number | null = null;
  let estimatedTokens: number | null = null;
  if (tokens != null) {
    const measured = getMeasuredUsageTokens(session);
    if (measured != null && measured <= tokens + 1) {
      measuredTokens = measured;
      estimatedTokens = Math.max(0, tokens - measured);
      source = 'measured';
    } else {
      measuredTokens = null;
      estimatedTokens = tokens;
      source = 'estimated';
    }
  }

  let autoCompactThreshold: number | null = null;
  let autoCompactPercent: number | null = null;
  if (contextWindow && contextWindow > 0 && compaction.enabled) {
    autoCompactThreshold = Math.max(0, contextWindow - compaction.reserveTokens);
    autoCompactPercent = (autoCompactThreshold / contextWindow) * 100;
  }

  return {
    tokens,
    contextWindow,
    percent,
    source,
    measuredTokens,
    estimatedTokens,
    autoCompactThreshold,
    autoCompactPercent,
    compactionEnabled: compaction.enabled,
    reserveTokens: compaction.reserveTokens,
    keepRecentTokens: compaction.keepRecentTokens
  };
}
