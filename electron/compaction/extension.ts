/**
 * 上下文压缩内联扩展：增强 SDK 的 session_before_compact 流程。
 *
 * 提供四件事（全部失败时返回 undefined，回退 SDK 默认压缩）：
 * 1. 读取 settings.json 的 compaction.customInstructions，附加默认 handoff 关注项；
 * 2. 从 branchEntries 提取最近一次 update_plan 的 TODO 清单，要求摘要保留；
 * 3. 尾附加会话恢复指针（sessionFile / leafEntryId / tokensBefore）；
 * 4. 校验空/过短/被截断的摘要并对消息做缩量重试（最多 3 档）。
 *
 * 不替换 SDK 的压缩提示词/截点算法：仍调用公开的 `compact()`，因此 split turn、
 * 文件操作列表（read/modified files）、usage 统计和重试/错误语义保持一致。
 */
import fs from 'fs';
import path from 'path';
import {
  compact,
  type CompactionResult,
  type InlineExtension
} from '@earendil-works/pi-coding-agent';

type CompactionPreparation = Parameters<typeof compact>[0];
import { DESKTOP_AGENT_DIR } from '../config-dir';

/** 摘要最少字符数（低于此视为失败，走重试） */
export const MIN_SUMMARY_CHARS = 20;

/** 缩量重试档位：每档最大字符数（Infinity 表示原始消息不截断） */
const SHRINK_ATTEMPTS: number[] = [Infinity, 6000, 2000];

const DEFAULT_HANDOFF_FOCUS = [
  '保留以下信息（不要丢失）：',
  '- 用户的总体目标、明确约束与未完成请求；',
  '- 已完成的改动（具体文件路径与改动要点）、关键决策及其原因；',
  '- 错误与失败尝试（什么失败、为什么）；',
  '- 验证结果（运行的测试/构建命令与结果）；',
  '- 尚未解决的问题与后续待办。'
].join('\n');

export interface CompactionSettingsFile {
  enabled?: boolean;
  reserveTokens?: number;
  keepRecentTokens?: number;
  customInstructions?: string;
}

/** 每次压缩现读 settings.json，设置页修改立即生效 */
export function readCompactionSettingsFile(
  agentDir: string = DESKTOP_AGENT_DIR
): CompactionSettingsFile {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(agentDir, 'settings.json'), 'utf-8'));
    return raw && typeof raw === 'object' && raw.compaction && typeof raw.compaction === 'object'
      ? (raw.compaction as CompactionSettingsFile)
      : {};
  } catch {
    return {};
  }
}

/** 从 branchEntries 提取最近一次 update_plan 工具结果的阶段/任务清单文本 */
export function extractTodoSnapshot(branchEntries: unknown[]): string {
  if (!Array.isArray(branchEntries)) return '';
  for (let i = branchEntries.length - 1; i >= 0; i--) {
    const entry = branchEntries[i] as any;
    const msg = entry?.type === 'message' ? entry.message : entry?.message;
    if (!msg || msg.role !== 'toolResult' || msg.toolName !== 'update_plan') continue;
    const phases = msg.details?.phases;
    if (!Array.isArray(phases) || phases.length === 0) continue;
    const lines: string[] = [];
    for (const phase of phases) {
      const tasks = Array.isArray(phase?.tasks) ? phase.tasks : [];
      const phaseName = typeof phase?.name === 'string' ? phase.name.trim() : '';
      if (phaseName && phaseName !== 'Tasks') lines.push(`### ${phaseName}`);
      for (const task of tasks) {
        const status = typeof task?.status === 'string' ? task.status : 'pending';
        const content = typeof task?.content === 'string' ? task.content : '';
        lines.push(`- [${status}] ${content}`);
      }
    }
    if (lines.length > 0) return lines.join('\n');
  }
  return '';
}

/** 组装传给压缩模型的附加指令（用户自定义 + 默认关注项 + TODO + 恢复指针） */
export function buildCompactionInstructions(params: {
  customInstructions?: string;
  todoSnapshot?: string;
  sessionFile?: string | null;
  leafEntryId?: string | null;
  tokensBefore?: number;
}): string {
  const sections: string[] = [];
  const custom = (params.customInstructions || '').trim();
  if (custom) {
    sections.push(`## 用户自定义关注项\n${custom}`);
  }
  sections.push(`## 通用保留要求\n${DEFAULT_HANDOFF_FOCUS}`);
  if (params.todoSnapshot && params.todoSnapshot.trim()) {
    sections.push(
      `## 当前任务清单（压缩后必须保留；状态与内容原样写进摘要）\n${params.todoSnapshot.trim()}`
    );
  }
  const pointerLines: string[] = [];
  if (params.sessionFile) pointerLines.push(`- 会话文件: ${params.sessionFile}`);
  if (params.leafEntryId) pointerLines.push(`- 压缩前叶子条目: ${params.leafEntryId}`);
  if (typeof params.tokensBefore === 'number') {
    pointerLines.push(`- 压缩前上下文 tokens: ${params.tokensBefore}`);
  }
  if (pointerLines.length > 0) {
    sections.push(
      `## 会话恢复指针（用于必要时回溯压缩前原文，请原样保留）\n${pointerLines.join('\n')}`
    );
  }
  return sections.join('\n\n');
}

/** 递归截断对象中的长字符串（用于缩量重试） */
function truncateDeep(value: any, maxChars: number, seen: WeakSet<object>): any {
  if (!Number.isFinite(maxChars)) return value;
  if (typeof value === 'string') {
    if (value.length <= maxChars) return value;
    const head = Math.floor(maxChars * 0.7);
    const tail = Math.floor(maxChars * 0.3);
    return `${value.slice(0, head)}\n...[truncated ${value.length - head - tail} chars]...\n${value.slice(-tail)}`;
  }
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => truncateDeep(item, maxChars, seen));
  }
  // 保留 image/data 等大型二进制字段交由 SDK 自己的序列化规则处理
  const out: Record<string, any> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'data' && typeof child === 'string' && child.length > 1000) {
      out[key] = child;
      continue;
    }
    out[key] = truncateDeep(child, maxChars, seen);
  }
  return out;
}

/** 生成缩量后的 preparation（不修改原对象） */
export function shrinkPreparation(
  preparation: CompactionPreparation,
  maxCharsPerString: number
): CompactionPreparation {
  if (!Number.isFinite(maxCharsPerString)) return preparation;
  const clone = (messages: any[]) =>
    messages.map((m) => truncateDeep(m, maxCharsPerString, new WeakSet<object>()));
  return {
    ...preparation,
    messagesToSummarize: clone(preparation.messagesToSummarize as any[]) as any,
    turnPrefixMessages: clone(preparation.turnPrefixMessages as any[]) as any
  };
}

export function compactionExtensionFactory(): InlineExtension {
  return {
    name: 'compaction-enhance',
    hidden: true,
    factory: (pi) => {
      pi.on('session_before_compact', async (event, ctx) => {
        try {
          if (event.signal?.aborted) return undefined;
          const model = ctx.model;
          if (!model) return undefined;

          const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
          if (!auth || !auth.ok) return undefined;

          const settings = readCompactionSettingsFile();
          const todoSnapshot = extractTodoSnapshot(event.branchEntries as any[]);
          let sessionFile: string | null = null;
          let leafEntryId: string | null = null;
          try {
            sessionFile = ctx.sessionManager.getSessionFile?.() ?? null;
            leafEntryId = ctx.sessionManager.getLeafId?.() ?? null;
          } catch {
            /* ignore */
          }
          const instructions = buildCompactionInstructions({
            customInstructions: event.customInstructions || settings.customInstructions,
            todoSnapshot,
            sessionFile,
            leafEntryId,
            tokensBefore: event.preparation?.tokensBefore
          });

          const requestModel = auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model;

          let lastError: unknown;
          for (const maxChars of SHRINK_ATTEMPTS) {
            if (event.signal?.aborted) return undefined;
            try {
              const prep = shrinkPreparation(event.preparation, maxChars);
              const cleanHeaders = auth.headers
                ? Object.fromEntries(
                    Object.entries(auth.headers).filter(
                      (entry): entry is [string, string] => typeof entry[1] === 'string'
                    )
                  )
                : undefined;
              const result: CompactionResult = await compact(
                prep,
                requestModel,
                auth.apiKey,
                cleanHeaders,
                instructions,
                event.signal,
                ctx.thinkingLevel,
                undefined,
                auth.env
              );
              const summary = typeof result?.summary === 'string' ? result.summary.trim() : '';
              if (summary.length < MIN_SUMMARY_CHARS) {
                throw new Error(
                  `compaction summary too short (${summary.length} < ${MIN_SUMMARY_CHARS} chars)`
                );
              }
              return { compaction: { ...result, summary } };
            } catch (err) {
              lastError = err;
              // 用户在等待时取消：直接放弃，不重试
              if (event.signal?.aborted) return undefined;
            }
          }
          console.warn(
            '[compaction] 扩展压缩失败，回退 SDK 默认压缩:',
            lastError instanceof Error ? lastError.message : String(lastError)
          );
          return undefined;
        } catch (err) {
          console.warn(
            '[compaction] 扩展压缩异常，回退 SDK 默认压缩:',
            err instanceof Error ? err.message : String(err)
          );
          return undefined;
        }
      });
    }
  };
}
