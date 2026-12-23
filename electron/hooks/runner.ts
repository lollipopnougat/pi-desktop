/**
 * 钩子执行器：按事件过滤启用的钩子并逐个执行 shell 命令。
 *
 * 执行模型（对齐 Claude Code / Codex 约定）：
 * - 命令经 `spawn(command, { shell: true })` 执行，cwd 为当前项目目录
 * - 事件 JSON 经 stdin 传入；同时注入环境变量 PI_HOOK_EVENT / PI_HOOK_NAME
 * - 超时（hook.timeoutSec，默认 60s）SIGTERM → 2s 后 SIGKILL 兜底
 * - 失败策略逐钩子配置：onError='continue'（默认，fail-open）只记录不阻塞；
 *   onError='block' 时 spawn 失败 / 超时 / 非 0 退出码会按阻止处理（仅可阻止事件）
 * - 阻止语义仅对 BLOCKABLE_EVENTS 生效：退出码 2 → 阻止/取消该事件动作，
 *   stderr（缺省回退 stdout）作为原因反馈给模型/用户
 * - 改写语义仅对 TRANSFORMABLE_EVENTS 生效：退出码 0 且 stdout 非空 →
 *   用 stdout 替换事件字段（input 事件替换用户输入文本）
 * - 工具事件按 matcher 过滤工具名；观察型事件并发执行，标记 async 的钩子后台运行不等待完成
 */
import { spawn } from 'child_process';
import {
  readHooks,
  BLOCKABLE_EVENTS,
  TRANSFORMABLE_EVENTS,
  matchesHookMatcher,
  type HookConfig,
  type HookEvent,
  DEFAULT_HOOK_TIMEOUT_SEC
} from './config';
import {
  readProjectHooks,
  checkWorkspaceHookTrust,
  recordUntrustedHookHit,
  type UntrustedHookNotice
} from './workspace-trust';

export interface HookOutcome {
  hookId: string;
  hookName: string;
  exitCode: number | null;
  timedOut: boolean;
  /** 截断后的 stdout / stderr（各最多 8KB） */
  stdout: string;
  stderr: string;
  error?: string;
}

export interface SkippedHook {
  hookId: string;
  hookName: string;
  scope: 'project';
  event: HookEvent;
  cwd: string;
  reasonCode: NonNullable<UntrustedHookNotice['reasonCode']>;
  reason: string;
}

export interface HookRunSummary {
  event: HookEvent;
  /** 实际执行的钩子数（不含被跳过的未信任项目钩子） */
  ran: number;
  /** 仅 BLOCKABLE_EVENTS：某钩子以退出码 2 请求阻止 */
  blocked: boolean;
  reason?: string;
  /** 仅 TRANSFORMABLE_EVENTS：退出码 0 且 stdout 非空 → 新文本 */
  transformed?: string;
  outcomes: HookOutcome[];
  /** 项目级钩子未信任 / 内容变更 / 不可读而被 fail-closed 跳过（会话照常继续） */
  skipped?: SkippedHook[];
  /** 观察型事件里以 async:true 后台启动、未等待完成的钩子数 */
  asyncRunning?: number;
}

const MAX_CAPTURE = 8 * 1024;
const MAX_REASON = 500;

function appendCapped(buf: string, chunk: Buffer): string {
  if (buf.length >= MAX_CAPTURE) return buf;
  return (buf + chunk.toString('utf-8')).slice(0, MAX_CAPTURE);
}

function runOne(
  hook: HookConfig,
  payload: Record<string, unknown>,
  cwd: string
): Promise<HookOutcome> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(hook.command, {
        shell: true,
        cwd,
        env: {
          ...process.env,
          PI_HOOK_EVENT: hook.event,
          PI_HOOK_NAME: hook.name
        },
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (err) {
      resolve({
        hookId: hook.id,
        hookName: hook.name,
        exitCode: null,
        timedOut: false,
        stdout: '',
        stderr: '',
        error: String(err)
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let killFallback: NodeJS.Timeout | null = null;

    const timeoutMs = (hook.timeoutSec || DEFAULT_HOOK_TIMEOUT_SEC) * 1000;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {}
      killFallback = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
      }, 2000);
    }, timeoutMs);

    const done = (exitCode: number | null, error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killFallback) clearTimeout(killFallback);
      resolve({ hookId: hook.id, hookName: hook.name, exitCode, timedOut, stdout, stderr, error });
    };

    child.stdout?.on('data', (d: Buffer) => {
      stdout = appendCapped(stdout, d);
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr = appendCapped(stderr, d);
    });
    child.on('error', (err) => done(null, String(err)));
    child.on('close', (code) => done(code));

    try {
      child.stdin?.write(JSON.stringify(payload));
      child.stdin?.end();
    } catch {
      // stdin 写入失败（进程已退出等）——close/error 会兜底结算
    }
  });
}

/**
 * 执行某事件下所有启用的钩子。
 * - 阻止/改写事件（顺序依赖，必须串行）：退出码 2 → blocked 并停止后续钩子；
 *   onError='block' 时执行失败同样 blocked；transformable 事件按顺序链式改写。
 * - 观察型事件：所有钩子并发启动；async=true 的钩子后台运行不等待完成，
 *   其余等待全部完成（总耗时约等于最慢一个钩子）。
 */
const isBlockable = (event: HookEvent) => (BLOCKABLE_EVENTS as readonly string[]).includes(event);
const isTransformable = (event: HookEvent) =>
  (TRANSFORMABLE_EVENTS as readonly string[]).includes(event);
const isToolEvent = (event: HookEvent) => event === 'tool_call' || event === 'tool_result';

function isHookFailure(outcome: HookOutcome, blockable: boolean): boolean {
  if (outcome.timedOut || outcome.error) return true;
  if (outcome.exitCode === 0) return false;
  // 可阻止事件的退出码 2 是显式阻止，不是执行失败
  if (blockable && outcome.exitCode === 2) return false;
  return true;
}

function failureDetail(hook: HookConfig, outcome: HookOutcome): string {
  if (outcome.error) return outcome.error;
  if (outcome.timedOut) return `超时 ${hook.timeoutSec}s`;
  return `退出码 ${outcome.exitCode ?? 'null'}`;
}

function failureBlockReason(hook: HookConfig, outcome: HookOutcome): string {
  const detail = failureDetail(hook, outcome);
  const output = outcome.stderr.trim() || outcome.stdout.trim();
  return `钩子「${hook.name}」执行失败（${detail}），按失败策略阻止了本次操作${
    output ? `：${output}` : ''
  }`.slice(0, MAX_REASON);
}

export async function runHooksForEvent(
  event: HookEvent,
  payload: Record<string, unknown>,
  cwd: string
): Promise<HookRunSummary> {
  // 用户级钩子（~/.pi-desktop/hooks.json）始终可信；项目级钩子（<cwd>/.pi-desktop/hooks.json）
  // 逐条按 workspaceIdentity + digest 校验，未信任/内容变更/脚本不可读一律 fail-closed 跳过。
  const matcherToolName =
    isToolEvent(event) && typeof payload.toolName === 'string' ? payload.toolName : '';
  const matchesEvent = (hook: HookConfig) =>
    hook.enabled &&
    hook.event === event &&
    (!isToolEvent(event) || matchesHookMatcher(hook.matcher, matcherToolName));
  const userHooks = readHooks()
    .filter(matchesEvent)
    .map((hook) => ({ hook, scope: 'user' as const }));
  const projectHooks = readProjectHooks(cwd)
    .hooks.filter(matchesEvent)
    .map((hook) => ({ hook, scope: 'project' as const }));

  const selected: Array<{ hook: HookConfig; scope: 'user' | 'project' }> = [];
  const skipped: SkippedHook[] = [];
  for (const entry of [...userHooks, ...projectHooks]) {
    if (entry.scope === 'project') {
      const verdict = checkWorkspaceHookTrust(cwd, entry.hook);
      if (!verdict.trusted) {
        const reasonCode = verdict.reasonCode ?? 'untrusted';
        const skipReason = verdict.reason ?? '项目钩子未信任，已跳过';
        skipped.push({
          hookId: entry.hook.id,
          hookName: entry.hook.name,
          scope: 'project',
          event,
          cwd,
          reasonCode,
          reason: skipReason
        });
        recordUntrustedHookHit({
          cwd,
          hookId: entry.hook.id,
          hookName: entry.hook.name,
          event,
          reasonCode,
          reason: skipReason,
          timestamp: Date.now()
        });
        continue;
      }
    }
    selected.push(entry);
  }

  const blockable = isBlockable(event);
  const transformable = isTransformable(event);

  // 观察型事件：并发启动；async:true 不等待完成
  if (!blockable && !transformable) {
    const started = selected.map(({ hook }) => ({ hook, promise: runOne(hook, payload, cwd) }));
    const awaited = started.filter((item) => item.hook.async !== true);
    const background = started.filter((item) => item.hook.async === true);
    for (const item of background) {
      void item.promise.then((outcome) => {
        if (isHookFailure(outcome, false)) {
          console.warn(
            `[hooks] 异步钩子「${item.hook.name}」执行失败：${failureDetail(item.hook, outcome)}`
          );
        }
      });
    }
    const outcomes = await Promise.all(awaited.map((item) => item.promise));
    return {
      event,
      ran: started.length,
      outcomes,
      blocked: false,
      ...(background.length > 0 ? { asyncRunning: background.length } : {}),
      ...(skipped.length > 0 ? { skipped } : {})
    };
  }

  // 阻止/改写事件：按配置顺序串行
  const outcomes: HookOutcome[] = [];
  let blocked = false;
  let reason: string | undefined;
  let transformed: string | undefined;

  for (const { hook } of selected) {
    const outcome = await runOne(hook, payload, cwd);
    outcomes.push(outcome);
    if (blockable && !outcome.timedOut && outcome.exitCode === 2) {
      blocked = true;
      reason = (
        outcome.stderr.trim() ||
        outcome.stdout.trim() ||
        `钩子「${hook.name}」阻止了本次操作`
      ).slice(0, MAX_REASON);
      break;
    }
    if (blockable && hook.onError === 'block' && isHookFailure(outcome, blockable)) {
      blocked = true;
      reason = failureBlockReason(hook, outcome);
      break;
    }
    if (transformable && outcome.exitCode === 0) {
      const text = outcome.stdout.replace(/\n+$/, '');
      if (text.trim()) transformed = text.slice(0, MAX_REASON);
    }
  }

  return {
    event,
    ran: outcomes.length,
    outcomes,
    blocked,
    reason,
    transformed,
    ...(skipped.length > 0 ? { skipped } : {})
  };
}
