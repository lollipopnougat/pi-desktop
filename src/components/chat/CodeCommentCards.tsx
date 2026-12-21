import { useEffect, useRef } from 'react';
import { usePiStore } from '../../store/pi-store';
import Icon from '../common/Icon';
import { t } from '../../i18n/zh';
import { codeCommentSummary } from '../../lib/code-comments';

/**
 * 代码评论卡片区：渲染在输入框上方（与引用批注/元素批注并列）。
 * 每张卡展示被评论的代码片段（折叠预览）和可编辑的评论输入框，发送后由 ChatInput 清理。
 */
export default function CodeCommentCards() {
  const comments = usePiStore((s) => s.codeComments);
  const updateCodeComment = usePiStore((s) => s.updateCodeComment);
  const removeCodeComment = usePiStore((s) => s.removeCodeComment);
  const clearCodeComments = usePiStore((s) => s.clearCodeComments);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    if (!comments.length) return;
    const latest = comments[comments.length - 1];
    if (latest && !latest.comment) {
      inputRefs.current[latest.id]?.focus();
    }
  }, [comments.length]);

  if (!comments.length) return null;

  return (
    <div className="mb-2 space-y-1.5" data-code-comment-cards>
      <div className="flex items-center justify-between px-1 text-xs text-od-text-dim">
        <span className="flex items-center gap-1.5">
          <Icon name="comment" className="w-3" />
          {t.codeComment.cardsTitle(comments.length)}
        </span>
        <button
          onClick={clearCodeComments}
          className="rounded px-1.5 py-0.5 hover:bg-od-bg-hover hover:text-od-text-bright"
          title={t.codeComment.clearAll}
        >
          {t.codeComment.clearAll}
        </button>
      </div>
      {comments.map((item) => (
        <div
          key={item.id}
          className="rounded-xl border border-od-border bg-od-bg-alt px-3 py-2 text-xs"
        >
          <div className="flex items-center gap-2">
            <Icon name="code" className="w-3 shrink-0 text-od-accent" />
            <span
              className="min-w-0 flex-1 truncate font-medium text-od-text-bright"
              title={codeCommentSummary(item)}
            >
              {codeCommentSummary(item)}
            </span>
            <button
              onClick={() => removeCodeComment(item.id)}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-od-text-dim hover:bg-od-bg-hover hover:text-od-red"
              title={t.codeComment.remove}
              aria-label={t.codeComment.remove}
            >
              <Icon name="close" className="w-2.5" />
            </button>
          </div>
          <pre className="mt-1.5 max-h-24 overflow-auto rounded bg-od-bg-dark px-2 py-1.5 font-mono text-xs leading-relaxed text-od-text-dim">
            <code>{item.code}</code>
          </pre>
          <input
            ref={(el) => {
              inputRefs.current[item.id] = el;
            }}
            value={item.comment}
            onChange={(e) => updateCodeComment(item.id, e.target.value)}
            placeholder={t.codeComment.placeholder}
            className="mt-1.5 w-full rounded-md border border-od-border bg-od-bg px-2 py-1.5 text-xs text-od-text-bright outline-none placeholder:text-od-text-dim focus:border-od-accent"
          />
        </div>
      ))}
    </div>
  );
}
