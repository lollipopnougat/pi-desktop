/**
 * Command Center 的纯函数：统一动作 / 会话 / 文件 / 斜杠命令的模糊匹配与排序。
 * 无 React 依赖，便于单测。
 */

export type CommandItemKind = 'action' | 'settings' | 'session' | 'file' | 'command';

export interface CommandSearchItem {
  id: string;
  kind: CommandItemKind;
  title: string;
  subtitle?: string;
  keywords?: string;
}

/**
 * 轻量模糊匹配：查询按空白拆分，每个词都必须命中（标题 / 副标题 / 关键词不区分大小写）。
 * 返回分数（越小越靠前）；不匹配返回 null。
 */
export function scoreCommandMatch(query: string, item: CommandSearchItem): number | null {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return 0;

  const title = item.title.toLowerCase();
  const haystack = [title, item.subtitle ?? '', item.keywords ?? ''].join('\n').toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (!haystack.includes(term)) return null;
    if (title === term) score -= 100;
    else if (title.startsWith(term)) score -= 60;
    else if (title.includes(term)) score -= 30;
    else score += 10;
  }
  // 同类内短标题优先
  return score + Math.min(title.length, 80) * 0.05;
}

export function rankCommandItems<T extends CommandSearchItem>(
  query: string,
  items: readonly T[],
  limit = 40
): T[] {
  const scored: Array<{ item: T; score: number; order: number }> = [];
  for (let i = 0; i < items.length; i++) {
    const score = scoreCommandMatch(query, items[i]);
    if (score === null) continue;
    scored.push({ item: items[i], score, order: i });
  }
  scored.sort((a, b) => a.score - b.score || a.order - b.order);
  return scored.slice(0, limit).map((entry) => entry.item);
}

/** 展示分组标题（无匹配时由调用方跳过） */
export const COMMAND_KIND_ORDER: CommandItemKind[] = [
  'action',
  'settings',
  'command',
  'file',
  'session'
];
