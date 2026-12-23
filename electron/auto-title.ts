/**
 * 自动会话标题：首轮对话结束后，用当前会话模型（失败则首个可用模型）
 * 让轻量补全生成一个短标题并写入 SDK session_info（session.setSessionName）。
 * - 已有用户自定义标题（session.sessionName）时绝不覆盖；
 * - 每个 AgentSession 只尝试一次（WeakSet），失败不影响主流程；
 * - 15 秒超时、maxTokens 64；标题清洗为单行、最长 24 个字符。
 */
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';

const attempted = new WeakSet<object>();

export const AUTO_TITLE_MAX_CHARS = 24;

export function sanitizeGeneratedTitle(raw: string): string {
  let text = String(raw ?? '').trim();
  // 取第一行非空文本
  text =
    text
      .split(/\r?\n/)
      .find((line) => line.trim())
      ?.trim() ?? '';
  text = text.replace(/^(标题|title|会话标题)\s*[:：]\s*/i, '');
  text = text.replace(/\s+/g, ' ').trim();
  text = text.replace(/^["'“”‘’`「」『』]+|["'“”‘’`「」『』]+$/g, '').trim();
  if (text.length > AUTO_TITLE_MAX_CHARS) text = text.slice(0, AUTO_TITLE_MAX_CHARS).trim();
  return text;
}

function messageText(message: any): string {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
    .map((part: any) => part.text)
    .join('\n');
}

export interface AutoTitleOptions {
  session: any;
  modelRuntime?: ModelRuntime | null;
  /** 自定义补全函数，测试可注入 */
  complete?: (model: any, systemPrompt: string, userPrompt: string) => Promise<string>;
}

export async function maybeGenerateSessionTitle(options: AutoTitleOptions): Promise<string | null> {
  const { session, modelRuntime } = options;
  if (!session || typeof session.setSessionName !== 'function') return null;
  if (typeof session.sessionName === 'string' && session.sessionName.trim()) return null;
  if (attempted.has(session)) return null;
  attempted.add(session);

  const messages: any[] = Array.isArray(session.messages) ? session.messages : [];
  const firstUser = messages.find((message) => message?.role === 'user');
  if (!firstUser) return null;
  const userText = messageText(firstUser)
    .replace(/<goal[^>]*>[\s\S]*?<\/goal>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 800);
  if (!userText) return null;
  const firstAssistant = messages.find((message) => message?.role === 'assistant');
  const assistantText = firstAssistant
    ? messageText(firstAssistant).replace(/\s+/g, ' ').trim().slice(0, 300)
    : '';

  const model = session.model ?? modelRuntime?.getAvailableSnapshot?.()?.[0] ?? null;
  if (!model && !options.complete) return null;

  const systemPrompt =
    '你负责给 AI 编程助手会话起标题。根据用户请求和助手回答，输出一个简洁的中文标题。' +
    '要求：不超过 16 个汉字（或 24 个英文字符），概括任务主题，不要引号、不要句号、不要前缀。';
  const userPrompt = `用户：${userText}\n${assistantText ? `助手：${assistantText}\n` : ''}请只输出标题本身。`;

  try {
    let raw: string;
    if (options.complete) {
      raw = await options.complete(model, systemPrompt, userPrompt);
    } else {
      if (!modelRuntime || !model) return null;
      const response = await modelRuntime.completeSimple(
        model,
        {
          systemPrompt,
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: userPrompt }],
              timestamp: Date.now()
            } as any
          ]
        },
        {
          maxTokens: 64,
          cacheRetention: 'none' as const,
          signal: AbortSignal.timeout(15_000)
        }
      );
      const stopReason = (response as any)?.stopReason;
      if (stopReason === 'error' || stopReason === 'aborted') return null;
      const content = (response as any)?.content;
      raw =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
                .map((part: any) => part.text)
                .join('')
            : '';
    }
    const title = sanitizeGeneratedTitle(raw);
    if (!title) return null;
    session.setSessionName(title);
    return title;
  } catch {
    return null;
  }
}
