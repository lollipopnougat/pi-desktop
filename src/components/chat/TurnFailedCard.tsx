import { useCallback, useState } from 'react';
import Icon from '../common/Icon';
import { t } from '../../i18n/zh';
import { usePiStore } from '../../store/pi-store';
import { failureContinuePrompt, type TurnFailure } from '../../lib/turn-failure';

function titleForFailure(failure: TurnFailure): string {
  switch (failure.kind) {
    case 'aborted':
      return t.turnFailedAbortedTitle;
    case 'auth':
      return t.turnFailedAuthTitle;
    case 'rate-limit':
      return t.turnFailedRateLimitTitle;
    case 'context':
      return t.turnFailedContextTitle;
    case 'network':
      return t.turnFailedNetworkTitle;
    case 'server':
      return t.turnFailedServerTitle;
    default:
      return t.turnFailedGenericTitle;
  }
}

function detailForFailure(failure: TurnFailure): string {
  switch (failure.kind) {
    case 'aborted':
      return t.turnFailedAbortedDesc;
    case 'auth':
      return t.turnFailedAuthDesc;
    case 'rate-limit':
      return t.turnFailedRateLimitDesc;
    case 'context':
      return t.turnFailedContextDesc;
    case 'network':
      return t.turnFailedNetworkDesc;
    case 'server':
      return t.turnFailedServerDesc;
    default:
      return failure.kind === 'unknown' ? failure.rawMessage || t.turnFailedGenericDesc : '';
  }
}

/** 失败轮次卡片：分类展示错误码/HTTP 状态/requestId，并提供继续/重试与复制。 */
export default function TurnFailedCard({ failure }: { failure: TurnFailure }) {
  const [sending, setSending] = useState(false);
  const aborted = failure.kind === 'aborted';
  const title = titleForFailure(failure);
  const detail = detailForFailure(failure);
  const rawVisible =
    failure.kind !== 'aborted' && failure.kind !== 'unknown' ? failure.rawMessage : '';

  const handleContinue = useCallback(async () => {
    if (sending) return;
    setSending(true);
    try {
      const result = await window.pi.prompt(failureContinuePrompt(failure));
      if (result?.queued) {
        usePiStore.getState().showToast(t.promptQueued, { variant: 'info' });
      }
    } catch (e: any) {
      usePiStore.getState().showToast(e?.message || t.turnFailedSendFailed, { variant: 'error' });
    } finally {
      setSending(false);
    }
  }, [failure, sending]);

  const handleCopy = useCallback(() => {
    const meta = [
      title,
      failure.httpStatus ? `HTTP ${failure.httpStatus}` : '',
      failure.code ? `code: ${failure.code}` : '',
      failure.requestId ? `requestId: ${failure.requestId}` : '',
      failure.rawMessage
    ].filter(Boolean);
    void navigator.clipboard.writeText(meta.join('\n'));
    usePiStore.getState().showToast(t.turnFailedCopied, { variant: 'info' });
  }, [failure, title]);

  return (
    <div
      className={`mb-3 rounded-lg border px-3 py-2.5 text-xs ${
        aborted
          ? 'border-od-border bg-od-bg-alt text-od-text'
          : 'border-od-red/30 bg-od-red/10 text-od-red'
      }`}
    >
      <div className="flex items-start gap-2">
        <Icon
          name={aborted ? 'circleExclamation' : 'warning'}
          className={`mt-0.5 w-3.5 shrink-0 ${aborted ? 'text-od-text-dim' : ''}`}
        />
        <div className="min-w-0 flex-1">
          <div className="font-medium">{title}</div>
          {detail && (
            <div className={aborted ? 'mt-0.5 text-od-text-dim' : 'mt-0.5 opacity-90'}>
              {detail}
            </div>
          )}
          {rawVisible && (
            <div className="mt-1 break-words opacity-80 whitespace-pre-wrap">{rawVisible}</div>
          )}
          {(failure.httpStatus || failure.code || failure.requestId) && (
            <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[0.7rem]">
              {failure.httpStatus && (
                <span className="rounded bg-black/10 px-1.5 py-0.5">HTTP {failure.httpStatus}</span>
              )}
              {failure.code && (
                <span className="rounded bg-black/10 px-1.5 py-0.5">{failure.code}</span>
              )}
              {failure.requestId && (
                <span className="rounded bg-black/10 px-1.5 py-0.5">
                  requestId: {failure.requestId}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        <button
          type="button"
          onClick={handleContinue}
          disabled={sending}
          className="inline-flex items-center gap-1 rounded bg-od-accent px-2 py-1 text-xs text-od-bg hover:bg-od-accent/80 active:bg-od-accent/65 disabled:opacity-50"
        >
          <Icon name="refresh" className="w-3" />
          {aborted ? t.turnFailedContinue : t.turnFailedRetry}
        </button>
        {!aborted && (
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded border border-od-border px-2 py-1 text-xs text-od-text hover:bg-od-bg-hover active:bg-od-border"
          >
            <Icon name="copy" className="w-3" />
            {t.turnFailedCopy}
          </button>
        )}
      </div>
    </div>
  );
}
