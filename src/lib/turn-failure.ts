/**
 * 失败轮次分类（纯函数）：把 SDK 的 assistant stopReason/errorMessage 归成人类可读的失败信息，
 * 尽量从错误文本里抽取错误码、HTTP 状态与 requestId，供 TurnFailedCard 展示。
 */
export type TurnFailureKind =
  'aborted' | 'auth' | 'rate-limit' | 'context' | 'network' | 'server' | 'unknown';

export interface TurnFailure {
  kind: TurnFailureKind;
  stopReason?: string;
  /** 原始错误信息（aborted 时保留但 UI 不作为错误展示） */
  rawMessage: string;
  httpStatus?: number;
  code?: string;
  requestId?: string;
}

export interface TurnFailureInput {
  stopReason?: string;
  errorMessage?: string;
}

function extractHttpStatus(message: string): number | undefined {
  const patterns = [
    /\bHTTP\s*(\d{3})\b/i,
    /\bstatus(?:\s*code)?\s*[:=]?\s*(\d{3})\b/i,
    /\b(4\d\d|5\d\d)\s*(?:Unauthorized|Forbidden|Not Found|Too Many Requests|Internal Server Error|Bad Gateway|Service Unavailable|Overloaded|Error)\b/i,
    /"status(?:_code)?"\s*:\s*(\d{3})/i
  ];
  for (const re of patterns) {
    const m = message.match(re);
    if (m) {
      const n = Number(m[1]);
      if (n >= 400 && n <= 599) return n;
    }
  }
  return undefined;
}

function extractCode(message: string): string | undefined {
  const patterns = [
    /"?(?:error_)?code"?\s*[:=]\s*"?([A-Za-z][A-Za-z0-9._-]{2,})"?/i,
    /\b([a-z]+_(?:error|exceeded|invalid|not_found|denied|limit|quota))\b/i
  ];
  for (const re of patterns) {
    const m = message.match(re);
    if (m && m[1]) {
      const code = m[1].trim();
      if (!/^\d+$/.test(code)) return code;
    }
  }
  return undefined;
}

function extractRequestId(message: string): string | undefined {
  const patterns = [
    /(?:x[-_]?request[-_]?id|request[_-]?id|req[_-]?id)\s*[:=]?\s*["']?([A-Za-z0-9._:-]{6,})["']?/i,
    /\brequest[_\s-]+id\b[^A-Za-z0-9]{0,4}([A-Za-z0-9._:-]{6,})/i
  ];
  for (const re of patterns) {
    const m = message.match(re);
    if (m && m[1]) return m[1].replace(/[.,;)]+$/, '');
  }
  return undefined;
}

export function classifyTurnFailure(input: TurnFailureInput): TurnFailure | null {
  const raw = (input.errorMessage ?? '').trim();
  const stopReason = input.stopReason;
  const aborted = stopReason === 'aborted' || /\b(operation\s+)?(aborted|cancel+ed)\b/i.test(raw);
  if (aborted) {
    return { kind: 'aborted', rawMessage: raw, stopReason };
  }
  if (stopReason !== 'error' && !raw) return null;

  const lower = raw.toLowerCase();
  const httpStatus = extractHttpStatus(raw);
  const code = extractCode(raw);
  const requestId = extractRequestId(raw);

  let kind: TurnFailureKind = 'unknown';
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    /api\s*key|unauthorized|invalid[_ ]?token|authentication|permission denied|forbidden|401|403/.test(
      lower
    )
  ) {
    kind = 'auth';
  } else if (
    httpStatus === 429 ||
    /rate[\s_-]?limit|too many requests|quota|insufficient_quota|overloaded|529/.test(lower)
  ) {
    kind = 'rate-limit';
  } else if (
    /context[\s_-]?length|context[\s_-]?window|maximum context|too many tokens|token limit|prompt is too long|max_tokens/.test(
      lower
    )
  ) {
    kind = 'context';
  } else if (
    /econnrefused|econnreset|etimedout|enotfound|network|fetch failed|socket|timeout|timed out|upstream connect/.test(
      lower
    )
  ) {
    kind = 'network';
  } else if (
    httpStatus === 500 ||
    httpStatus === 502 ||
    httpStatus === 503 ||
    httpStatus === 504 ||
    httpStatus === 520 ||
    httpStatus === 522 ||
    httpStatus === 524 ||
    httpStatus === 529 ||
    /internal server error|bad gateway|service unavailable|server error/.test(lower)
  ) {
    kind = 'server';
  }

  return {
    kind,
    rawMessage: raw || (stopReason === 'error' ? '请求失败（无错误详情）' : ''),
    stopReason,
    ...(httpStatus ? { httpStatus } : {}),
    ...(code ? { code } : {}),
    ...(requestId ? { requestId } : {})
  };
}

/** 点击「继续/重试」时自动发给模型的提示词 */
export function failureContinuePrompt(failure: TurnFailure): string {
  if (failure.kind === 'aborted') {
    return '请从上一轮被中断的地方继续完成任务。继续前先核对当前工作区与任务清单的实际状态，不要重复已完成的步骤，也不要假设未执行的步骤已完成。';
  }
  return '上一轮请求失败并中断了。请先核对当前工作区和任务状态，然后从失败处继续完成任务；不要重复已经成功的步骤。';
}
