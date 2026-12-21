/**
 * 代码行评论（Code Comment）：用户在编辑器选中一段代码或从助手代码块发起评论，
 * 评论卡片附在输入框上方，发送时与用户输入一起拼成带文件/行号锚点的提示词。
 *
 * 数据形状与 QuoteAnnotation 一致（纯数据 + id + comment），区别在于锚定的是代码块
 * 而非自然语言引用；与「元素批注」「对话引用」并列成为第三类上下文注入。
 */

export const MAX_CODE_COMMENT_CHARS = 4000;

export type CodeCommentSource = 'editor' | 'assistant';

export interface CodeComment {
  id: string;
  createdAt: number;
  /** 编辑器来源的文件路径（助手代码块没有文件路径时为空） */
  filePath?: string;
  /** 代码块语言（编辑器从文件名推断；助手代码块取 data-lang） */
  language?: string;
  /** 1 基行号；助手代码块没有真实文件行号时用代码块内相对行号 */
  startLine: number;
  endLine: number;
  /** 被评论的代码原文（截断保护由 createCodeComment 负责） */
  code: string;
  /** 用户评论；允许为空（编辑后由输入框校验引导补充） */
  comment: string;
  source: CodeCommentSource;
}

function newId(): string {
  return `cc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 归一化换行并截断过长片段，避免把巨量代码塞进上下文 */
export function normalizeCodeSnippet(code: string): string {
  const text = code.replace(/\r\n?/g, '\n').replace(/\s+$/g, '');
  if (text.length <= MAX_CODE_COMMENT_CHARS) return text;
  return `${text.slice(0, MAX_CODE_COMMENT_CHARS)}\n… (代码片段过长，已截断)`;
}

export function createCodeComment(input: {
  filePath?: string;
  language?: string;
  startLine: number;
  endLine: number;
  code: string;
  comment?: string;
  source: CodeCommentSource;
  now?: number;
}): CodeComment | null {
  const code = normalizeCodeSnippet(input.code ?? '');
  if (!code.trim()) return null;
  const start = Math.max(1, Math.floor(Number.isFinite(input.startLine) ? input.startLine : 1));
  const end = Math.max(start, Math.floor(Number.isFinite(input.endLine) ? input.endLine : start));
  return {
    id: newId(),
    createdAt: input.now ?? Date.now(),
    filePath: input.filePath?.trim() || undefined,
    language: input.language?.trim() || undefined,
    startLine: start,
    endLine: end,
    code,
    comment: (input.comment ?? '').trim(),
    source: input.source
  };
}

/** 卡片标题用的一行摘要：路径（或语言/来源）+ 行号范围 + 行数 */
export function codeCommentSummary(comment: CodeComment): string {
  const location = comment.filePath || comment.language || '代码';
  const range =
    comment.startLine === comment.endLine
      ? `L${comment.startLine}`
      : `L${comment.startLine}-L${comment.endLine}`;
  return `${location} · ${range}`;
}

/** 发送前检查是否有未填写评论的卡片 */
export function codeCommentsMissingText(comments: readonly CodeComment[]): boolean {
  return comments.some((item) => !item.comment.trim());
}

function languageTag(comment: CodeComment): string {
  return (comment.language || '').replace(/[^a-zA-Z0-9+#_-]/g, '') || '';
}

function formatOne(comment: CodeComment, index: number): string {
  const heading = comment.filePath
    ? `\`${comment.filePath}\` 第 ${comment.startLine}-${comment.endLine} 行`
    : `${comment.language || '代码块'} 第 ${comment.startLine}-${comment.endLine} 行`;
  const fence = '```';
  const body = comment.comment.trim() || '（未填写具体意见，请结合代码上下文理解意图）';
  return [
    `### 代码评论 ${index + 1}：${heading}`,
    `${fence}${languageTag(comment)}`,
    comment.code,
    fence,
    `用户意见：${body}`
  ].join('\n');
}

export function buildCodeCommentsPrompt(comments: readonly CodeComment[]): string {
  if (!comments.length) return '';
  const intro =
    '以下是用户对代码的评论。请先定位到对应文件/行号（若无文件路径则按代码块上下文匹配），再根据用户意见修改；不要只复述代码。';
  return [intro, ...comments.map(formatOne)].join('\n\n');
}

/** 把代码评论块追加到用户输入之后（输入为空时仍保留评论内容） */
export function withCodeCommentsPrompt(text: string, comments: readonly CodeComment[]): string {
  const block = buildCodeCommentsPrompt(comments);
  if (!block) return text;
  const trimmed = text.trim();
  return trimmed ? `${trimmed}\n\n${block}` : block;
}
