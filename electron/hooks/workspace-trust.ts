/**
 * 项目级 hooks（<cwd>/.pi-desktop/hooks.json）信任模型（对齐 ZCode workspace hooks）
 *
 * 约定：
 * - 项目 hooks 默认不信任；打开工作区、启用 hooks、重启等都不算授权
 * - 用户在设置页逐条点「信任」：记录 (workspaceIdentity + hookKey) → digest
 * - digest 覆盖 event / command / timeoutSec / matcher / onError / async；若命令是「直接调用 workspace 内的入口脚本」
 *   （./scripts/check.sh、bash script.sh、node script.mjs 等），还会绑定脚本文件内容哈希
 *   —— 脚本内容变更后信任自动失效；脚本缺失/不可读时不可信任、执行时也跳过
 * - 其他形式（管道、&&、cd 前缀、引号、解释器选项、npx 等）只做声明级信任，界面提示
 *   「只信任这条命令本身，不检查它调用的脚本」
 * - 信任存储 ~/.pi-desktop/hooks-trust.json 严格校验；损坏则整体 fail-closed（全部不信任），
 *   并把坏文件改名 .corrupt-<timestamp> 保留现场
 * - 执行时每次事件实时重读并重新计算 digest，因此脚本在会话中途被改也会立刻拦住
 * - 同一 git 仓库的 worktree 共享 workspaceIdentity（读 git common dir）
 */
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { getAgentDir } from '../provider-config';
import { normalizeHook, type HookConfig } from './config';

const STORE_VERSION = 1;
const HASH_RE = /^[0-9a-f]{64}$/;

export type HookTrustState = 'trusted' | 'untrusted' | 'changed' | 'untrustable';

export interface ScriptBinding {
  /** 是否识别为直接调用 workspace 内入口脚本 */
  scriptBound: boolean;
  /** 相对 workspace 的展示路径 */
  scriptRel?: string;
  /** 绝对路径（仅用于读内容 / 展示） */
  scriptPath?: string;
  /** 入口脚本内容 sha256（scriptBound 且可读时存在） */
  scriptSha256?: string;
  /** 非内容绑定的说明（声明级信任提示） */
  hint?: string;
  /** 内容绑定失败原因（缺失/不可读/越界） */
  error?: string;
}

export interface WorkspaceHookStatus {
  hook: HookConfig;
  key: string;
  digest: string;
  scriptBound: boolean;
  scriptRel?: string;
  scriptPath?: string;
  hint?: string;
  error?: string;
  trustState: HookTrustState;
}

export interface WorkspaceHooksInfo {
  cwd: string;
  workspaceIdentity: string;
  hooks: WorkspaceHookStatus[];
  /** 信任存储损坏等诊断信息（此时所有项目 hooks 均按未信任处理） */
  storeError?: string;
  /** 当前工作区尚未查看的未信任钩子命中次数 */
  unreadCount: number;
}

export interface UntrustedHookNotice {
  cwd: string;
  hookId: string;
  hookName: string;
  event: string;
  reasonCode: 'untrusted' | 'digest_changed' | 'untrustable' | 'trust_store_corrupt';
  reason: string;
  timestamp: number;
}

// =============================================================================
// 路径与身份
// =============================================================================

export function projectHooksPath(cwd: string): string {
  return path.join(cwd, '.pi-desktop', 'hooks.json');
}

export function trustStorePath(): string {
  return process.env.PI_DESKTOP_HOOK_TRUST_PATH || path.join(getAgentDir(), 'hooks-trust.json');
}

function safeRealpath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** 从 cwd 向上找最近的 .git；解析 worktree/submodule 的 gitdir 得到 common dir */
function resolveGitCommonDir(cwd: string): string | null {
  let dir = safeRealpath(cwd);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(dotGit);
    } catch {
      stat = null;
    }
    if (stat) {
      if (stat.isDirectory()) return safeRealpath(dotGit);
      // .git 文件：gitdir: <path>
      try {
        const text = fs.readFileSync(dotGit, 'utf-8');
        const m = /^gitdir:\s*(.+)\s*$/m.exec(text);
        if (!m) return null;
        const gitDir = path.resolve(dir, m[1].trim());
        // worktree 的 gitdir 形如 <repo>/.git/worktrees/<name> → common dir 是 .git
        const parent = path.dirname(gitDir);
        if (path.basename(parent).toLowerCase() === 'worktrees') {
          return safeRealpath(path.dirname(parent));
        }
        return safeRealpath(gitDir);
      } catch {
        return null;
      }
    }
    const next = path.dirname(dir);
    if (next === dir) return null;
    dir = next;
  }
}

/**
 * workspaceIdentity：同一 git 仓库（含 worktree）共享同一标识；
 * 非 git 项目退回规范化后的真实路径。Windows 下统一小写避免盘符大小写差异。
 */
export function workspaceIdentity(cwd: string): string {
  const id = resolveGitCommonDir(cwd) ?? safeRealpath(cwd);
  const normalized = process.platform === 'win32' ? id.toLowerCase() : id;
  return normalized.replace(/[/\\]+$/, '');
}

// =============================================================================
// 项目 hooks 读取
// =============================================================================

function readJsonFile(
  filePath: string
): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return { ok: true, value: JSON.parse(raw) };
  } catch (err: any) {
    if (err?.code === 'ENOENT') return { ok: false, error: 'missing' };
    return { ok: false, error: String(err?.message || err) };
  }
}

/**
 * 读取项目级 hooks（与用户 hooks 同 schema：{ hooks: HookConfig[] }）。
 * 文件不存在/损坏按空列表处理；非法条目被 normalizeHook 丢弃。
 */
export function readProjectHooks(cwd: string): { hooks: HookConfig[]; error?: string } {
  const filePath = projectHooksPath(cwd);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { hooks: [] };
  }
  if (!stat.isFile()) return { hooks: [], error: '项目 hooks 配置不是普通文件' };
  const parsed = readJsonFile(filePath);
  if (!parsed.ok) return { hooks: [], error: `读取项目 hooks 失败：${parsed.error}` };
  const arr = (parsed.value as { hooks?: unknown } | null)?.hooks;
  const list: unknown[] = Array.isArray(arr) ? arr : [];
  return { hooks: list.map(normalizeHook).filter((h): h is HookConfig => h !== null) };
}

// =============================================================================
// 入口脚本内容绑定
// =============================================================================

const SCRIPT_EXTENSIONS = new Set([
  '.sh',
  '.bash',
  '.zsh',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.mts',
  '.cts',
  '.py',
  '.ps1',
  '.bat',
  '.cmd'
]);
const DIRECT_INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'node', 'python', 'python3']);

/** 极简 shell 词法：按空白切分并去掉包裹引号（不做变量展开/管道解析） */
function splitCommandTokens(command: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function looksLikeScriptPath(token: string): boolean {
  if (!token || token.startsWith('-')) return false;
  const lower = token.toLowerCase();
  if (
    token.startsWith('./') ||
    token.startsWith('../') ||
    token.startsWith('.\\') ||
    token.startsWith('..\\')
  ) {
    return true;
  }
  if (token.includes('/') || token.includes('\\')) return true;
  return SCRIPT_EXTENSIONS.has(path.extname(lower));
}

const DECLARATION_HINT = '只信任这条命令本身，不检查它调用的脚本';

function isInsideWorkspace(cwd: string, target: string): boolean {
  const rel = path.relative(cwd, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 分析命令是否「直接调用 workspace 内的入口脚本」，并要求脚本可读。
 * - 管道 / && / ; / cd 前缀 / 引号 / 解释器选项 / npx 等：声明级信任（hint）
 * - 直接入口脚本：内容绑定；缺失、不可读、越出 workspace 均为不可信任错误
 */
export function analyzeHookCommand(cwd: string, command: string): ScriptBinding {
  const trimmed = command.trim();
  // 含 shell 元字符（管道、逻辑连接、重定向、命令替换、换行）一律视为复合命令
  if (/[|&;><`\n]/.test(trimmed.replace(/"[^"]*"|'[^']*'/g, ''))) {
    return { scriptBound: false, hint: DECLARATION_HINT };
  }
  const tokens = splitCommandTokens(trimmed);
  if (tokens.length === 0) return { scriptBound: false, hint: DECLARATION_HINT };

  let scriptToken: string | null = null;
  const first = tokens[0];
  const firstBase = path.basename(first).toLowerCase();
  if (DIRECT_INTERPRETERS.has(firstBase)) {
    // 解释器 + [可执行脚本路径]；带 -e/-c/-m 等选项或没有脚本参数的视为声明级
    if (tokens.length >= 2) {
      const second = tokens[1];
      if (!second.startsWith('-') && looksLikeScriptPath(second)) {
        scriptToken = second;
      }
    }
  } else if (looksLikeScriptPath(first) && !first.startsWith('-')) {
    scriptToken = first;
  }

  if (!scriptToken) return { scriptBound: false, hint: DECLARATION_HINT };

  const resolvedCwd = safeRealpath(cwd);
  const scriptPath = path.resolve(resolvedCwd, scriptToken);
  if (!isInsideWorkspace(resolvedCwd, scriptPath)) {
    // workspace 外脚本不做内容绑定，退回声明级信任（仍需用户显式信任命令）
    return { scriptBound: false, hint: DECLARATION_HINT };
  }
  const scriptRel = path.relative(resolvedCwd, scriptPath).split(path.sep).join('/');
  try {
    const stat = fs.statSync(scriptPath);
    if (!stat.isFile()) {
      return {
        scriptBound: true,
        scriptRel,
        scriptPath,
        error: `入口脚本不是普通文件：${scriptRel}`
      };
    }
    const content = fs.readFileSync(scriptPath);
    const scriptSha256 = createHash('sha256').update(content).digest('hex');
    return { scriptBound: true, scriptRel, scriptPath, scriptSha256 };
  } catch {
    return {
      scriptBound: true,
      scriptRel,
      scriptPath,
      error: `入口脚本不存在或不可读：${scriptRel}`
    };
  }
}

// =============================================================================
// digest / 信任存储
// =============================================================================

export function hookTrustKey(hook: Pick<HookConfig, 'event' | 'command'>): string {
  return createHash('sha256')
    .update(`${hook.event}\0${hook.command.trim()}`)
    .digest('hex')
    .slice(0, 16);
}

export function computeHookDigest(
  hook: Pick<HookConfig, 'event' | 'command' | 'timeoutSec' | 'matcher' | 'onError' | 'async'>,
  binding: ScriptBinding
): string {
  // 语义字段：event / command / timeoutSec / matcher / onError / async
  // +（内容绑定时）入口脚本内容哈希。
  // name、enabled、id 不参与 digest：启停开关和改名不改变信任状态。
  // 新字段仅在非默认值时写入 payload，旧记录（全默认值）digest 保持不变。
  const matcher = (hook.matcher ?? '').trim();
  const onError = hook.onError ?? 'continue';
  const async = hook.async === true;
  const payload = JSON.stringify({
    event: hook.event,
    command: hook.command.trim(),
    timeoutSec: hook.timeoutSec,
    script: binding.scriptBound ? (binding.scriptSha256 ?? null) : null,
    ...(matcher ? { matcher } : {}),
    ...(onError !== 'continue' ? { onError } : {}),
    ...(async ? { async: true } : {})
  });
  return createHash('sha256').update(payload).digest('hex');
}

interface TrustRecord {
  digest: string;
  trustedAt: number;
}
interface TrustWorkspaceEntry {
  hooks: Record<string, TrustRecord>;
}
interface TrustStore {
  version: typeof STORE_VERSION;
  workspaces: Record<string, TrustWorkspaceEntry>;
}

function emptyStore(): TrustStore {
  return { version: STORE_VERSION, workspaces: {} };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** 严格校验存储 schema；任何字段不合法整体判为损坏 */
function validateStore(raw: unknown): TrustStore | null {
  if (!isPlainObject(raw)) return null;
  if (raw.version !== STORE_VERSION) return null;
  if (!isPlainObject(raw.workspaces)) return null;
  const workspaces: Record<string, TrustWorkspaceEntry> = {};
  for (const [identity, entry] of Object.entries(raw.workspaces)) {
    if (!isPlainObject(entry) || !isPlainObject(entry.hooks)) return null;
    const hooks: Record<string, TrustRecord> = {};
    for (const [key, rec] of Object.entries(entry.hooks)) {
      if (!isPlainObject(rec)) return null;
      if (typeof rec.digest !== 'string' || !HASH_RE.test(rec.digest)) return null;
      if (typeof rec.trustedAt !== 'number' || !Number.isFinite(rec.trustedAt)) return null;
      hooks[key] = { digest: rec.digest, trustedAt: rec.trustedAt };
    }
    workspaces[identity] = { hooks };
  }
  return { version: STORE_VERSION, workspaces };
}

export interface LoadTrustStoreResult {
  store: TrustStore;
  corrupt: boolean;
  corruptPath?: string;
  error?: string;
}

export function loadTrustStore(): LoadTrustStoreResult {
  const filePath = trustStorePath();
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (err: any) {
    if (err?.code === 'ENOENT') return { store: emptyStore(), corrupt: false };
    return {
      store: emptyStore(),
      corrupt: false,
      error: `读取钩子信任存储失败：${err?.message || err}`
    };
  }
  let parsed: unknown;
  let parseOk = true;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parseOk = false;
  }
  const valid = parseOk ? validateStore(parsed) : null;
  if (valid) return { store: valid, corrupt: false };

  // 损坏：fail-closed（返回空信任）并把坏文件改名保留现场
  let corruptPath: string | undefined;
  try {
    const candidate = `${filePath}.corrupt-${Date.now()}`;
    fs.renameSync(filePath, candidate);
    corruptPath = candidate;
  } catch {
    // 改名失败仍然按空信任处理
  }
  return {
    store: emptyStore(),
    corrupt: true,
    corruptPath,
    error: `钩子信任存储已损坏，已按全部未信任处理${corruptPath ? `（原文件: ${corruptPath}）` : ''}`
  };
}

function saveTrustStore(store: TrustStore): void {
  const filePath = trustStorePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

// =============================================================================
// 求值 / 信任操作
// =============================================================================

function evaluateOneHook(
  cwd: string,
  hook: HookConfig,
  store: TrustStore,
  identity: string
): WorkspaceHookStatus {
  const binding = analyzeHookCommand(cwd, hook.command);
  const key = hookTrustKey(hook);
  const digest = computeHookDigest(hook, binding);
  const base = {
    hook,
    key,
    digest,
    scriptBound: binding.scriptBound,
    scriptRel: binding.scriptRel,
    scriptPath: binding.scriptPath,
    hint: binding.hint,
    error: binding.error
  };
  if (binding.error) {
    return { ...base, trustState: 'untrustable' };
  }
  const record = store.workspaces[identity]?.hooks[key];
  if (!record) return { ...base, trustState: 'untrusted' };
  if (record.digest !== digest) return { ...base, trustState: 'changed' };
  return { ...base, trustState: 'trusted' };
}

export function evaluateWorkspaceHooks(cwd: string): WorkspaceHooksInfo {
  const identity = workspaceIdentity(cwd);
  const loaded = loadTrustStore();
  const project = readProjectHooks(cwd);
  const hooks = project.hooks.map((hook) => evaluateOneHook(cwd, hook, loaded.store, identity));
  const unreadCount = pendingNotices.filter((n) => sameWorkspacePath(n.cwd, cwd)).length;
  return {
    cwd,
    workspaceIdentity: identity,
    hooks,
    storeError: [project.error, loaded.error].filter(Boolean).join('；') || undefined,
    unreadCount
  };
}

export function trustWorkspaceHook(
  cwd: string,
  hookId: string
): { ok: boolean; error?: string; status?: WorkspaceHookStatus } {
  const identity = workspaceIdentity(cwd);
  const loaded = loadTrustStore();
  if (loaded.corrupt) {
    // loadTrustStore 已把坏文件改名；新存储从空开始，允许重新逐条信任
  }
  const project = readProjectHooks(cwd);
  const hook = project.hooks.find((h) => h.id === hookId);
  if (!hook) return { ok: false, error: '项目钩子不存在' };
  const status = evaluateOneHook(cwd, hook, loaded.store, identity);
  if (status.trustState === 'untrustable') {
    return { ok: false, error: status.error || '该钩子入口脚本缺失或不可读，无法信任' };
  }
  const store = loaded.store;
  if (!store.workspaces[identity]) store.workspaces[identity] = { hooks: {} };
  store.workspaces[identity].hooks[status.key] = {
    digest: status.digest,
    trustedAt: Date.now()
  };
  saveTrustStore(store);
  return { ok: true, status: { ...status, trustState: 'trusted' } };
}

/** 运行期校验单个项目钩子是否可执行（每次事件实时重算 digest） */
export function checkWorkspaceHookTrust(
  cwd: string,
  hook: HookConfig
): {
  trusted: boolean;
  trustState: HookTrustState;
  reasonCode?: UntrustedHookNotice['reasonCode'];
  reason?: string;
} {
  const identity = workspaceIdentity(cwd);
  const loaded = loadTrustStore();
  const status = evaluateOneHook(cwd, hook, loaded.store, identity);
  if (status.trustState === 'trusted') return { trusted: true, trustState: 'trusted' };
  if (loaded.corrupt) {
    return {
      trusted: false,
      trustState: 'untrusted',
      reasonCode: 'trust_store_corrupt',
      reason: '钩子信任存储已损坏，项目钩子按未信任处理'
    };
  }
  if (status.trustState === 'untrustable') {
    return {
      trusted: false,
      trustState: status.trustState,
      reasonCode: 'untrustable',
      reason: status.error || '入口脚本不可读，已跳过'
    };
  }
  if (status.trustState === 'changed') {
    return {
      trusted: false,
      trustState: status.trustState,
      reasonCode: 'digest_changed',
      reason: '钩子内容（或入口脚本）已变更，需要重新信任'
    };
  }
  return {
    trusted: false,
    trustState: 'untrusted',
    reasonCode: 'untrusted',
    reason: '项目钩子未信任，已跳过'
  };
}

// =============================================================================
// 未信任命中通知（输入框图标 + 未读圆点）
// =============================================================================

const pendingNotices: UntrustedHookNotice[] = [];
const noticeListeners = new Set<(notice: UntrustedHookNotice) => void>();

function sameWorkspacePath(a: string, b: string): boolean {
  if (!a || !b) return false;
  const na = path.resolve(a).replace(/[/\\]+$/, '');
  const nb = path.resolve(b).replace(/[/\\]+$/, '');
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

export function recordUntrustedHookHit(notice: UntrustedHookNotice): void {
  pendingNotices.push(notice);
  if (pendingNotices.length > 200) pendingNotices.splice(0, pendingNotices.length - 200);
  for (const listener of noticeListeners) {
    try {
      listener(notice);
    } catch {}
  }
}

export function onUntrustedHookNotice(cb: (notice: UntrustedHookNotice) => void): () => void {
  noticeListeners.add(cb);
  return () => noticeListeners.delete(cb);
}

export function getUnreadHookNoticeCount(cwd: string): number {
  return pendingNotices.filter((n) => sameWorkspacePath(n.cwd, cwd)).length;
}

export function markHookNoticesRead(cwd: string): void {
  for (let i = pendingNotices.length - 1; i >= 0; i--) {
    if (sameWorkspacePath(pendingNotices[i].cwd, cwd)) pendingNotices.splice(i, 1);
  }
}

/** 仅供测试重置模块级通知状态 */
export function __resetNoticesForTest(): void {
  pendingNotices.length = 0;
}
