/**
 * 命令级持久化权限规则：~/.pi-desktop/permission-rules.json
 *
 * 与 ui-config.json 里的 auto-safe 白名单不同，这里的规则是**显式逐条持久化**的
 * 允许/拒绝规则，可在设置页编辑，也可由审批面板的「始终允许/始终拒绝」一键添加。
 *
 * 规则语义：
 * - `deny` 规则优先级最高（除 allow-all 策略外），命中即阻断，不会弹审批；
 * - `allow` 规则用于跳过审批，但**不能绕过危险命令检测**（rm -rf / dd 等仍会弹审批），
 *   也不在 classifier-auto 下生效（该策略的不变量是每次调用都先交决策模型）；
 * - bash 按命令前缀（token 前缀）匹配：allow 规则要求复合命令的**每个单元**都匹配，
 *   且单元内不能含重定向/变量展开等 shell 结构；deny 规则只要任一单元匹配即命中；
 * - 非 bash 工具只支持 pattern = `*`（匹配该工具的全部调用）。
 *
 * 文件损坏/缺失一律回退空规则（不会意外放行或阻断）；写临时文件再 rename 原子替换。
 * 文件路径可用 `PI_PERMISSION_RULES` 环境变量重定向（测试用）。
 */
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { DESKTOP_AGENT_DIR } from '../config-dir';
import { splitCommandUnits } from './policy';

export type PermissionRuleAction = 'allow' | 'deny';

export interface PermissionRule {
  id: string;
  /** 工具名（bash / write / edit / mcp ...） */
  tool: string;
  /** bash 为命令前缀（token 序列）；其它工具只支持 `*` */
  pattern: string;
  action: PermissionRuleAction;
}

/** 审批面板里可一键创建的规则建议 */
export interface PermissionRuleSuggestion {
  tool: string;
  pattern: string;
}

export const MAX_PERMISSION_RULES = 200;
const MAX_FIELD_CHARS = 400;

export function getPermissionRulesPath(): string {
  return process.env.PI_PERMISSION_RULES || path.join(DESKTOP_AGENT_DIR, 'permission-rules.json');
}

/** 规范化单条规则；无效返回 null */
export function normalizePermissionRule(value: unknown): PermissionRule | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const tool = typeof raw.tool === 'string' ? raw.tool.trim() : '';
  if (!tool || tool.length > 128 || /\s/.test(tool)) return null;
  const action = raw.action;
  if (action !== 'allow' && action !== 'deny') return null;
  let pattern = typeof raw.pattern === 'string' ? raw.pattern.trim() : '';
  if (!pattern) return null;
  if (tool === 'bash') {
    pattern = pattern.replace(/\s+/g, ' ');
  } else if (pattern !== '*') {
    // 非 bash 工具无法可靠按参数前缀匹配，只支持整工具规则
    return null;
  }
  if (pattern.length > MAX_FIELD_CHARS) pattern = pattern.slice(0, MAX_FIELD_CHARS);
  const id = typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : randomUUID();
  return { id, tool, pattern, action };
}

/** 规范化规则列表（接受数组或 { rules }；过滤无效项并去重） */
export function normalizePermissionRules(value: unknown): PermissionRule[] {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray((value as { rules?: unknown }).rules)
      ? (value as { rules: unknown[] }).rules
      : [];
  const out: PermissionRule[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const rule = normalizePermissionRule(item);
    if (!rule) continue;
    const key = `${rule.action}\u0000${rule.tool}\u0000${rule.pattern}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rule);
    if (out.length >= MAX_PERMISSION_RULES) break;
  }
  return out;
}

/** 读取规则：文件缺失/损坏一律返回空数组 */
export function readPermissionRules(): PermissionRule[] {
  try {
    const raw = fs.readFileSync(getPermissionRulesPath(), 'utf-8');
    return normalizePermissionRules(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** 整表写入（规范化后落盘，原子替换），返回落盘后重新读出的规则 */
export function writePermissionRules(rules: unknown): PermissionRule[] {
  const normalized = normalizePermissionRules(rules);
  const file = getPermissionRulesPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ rules: normalized }, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
  return normalized;
}

/** 宽松词法：按空白/引号切 token，并把 shell 元字符单独成 token（用于 deny 前缀匹配） */
function tokenizeLoose(unit: string): string[] {
  const tokens: string[] = [];
  let token = '';
  const push = () => {
    if (token) tokens.push(token);
    token = '';
  };
  let quote: string | null = null;
  for (const ch of unit) {
    if (quote) {
      if (ch === quote) quote = null;
      else token += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ' ' || ch === '\t') {
      push();
    } else if (';&|<>()'.includes(ch)) {
      push();
      tokens.push(ch);
    } else {
      token += ch;
    }
  }
  push();
  return tokens;
}

/**
 * 严格词法（与 policy.ts 的安全白名单同语义）：含变量展开/转义/重定向/glob 等结构时返回 null。
 * allow 规则必须建立在严格解析上，避免 `npm test > ~/.bashrc` 被前缀规则放行。
 */
function tokenizeStrict(unit: string): string[] | null {
  const tokens: string[] = [];
  let token = '';
  let started = false;
  let quote: string | null = null;
  for (const ch of unit) {
    if (ch === '$' || ch === '`' || ch === '\\' || (ch < ' ' && ch !== '\t')) return null;
    if (quote) {
      if (ch === quote) quote = null;
      else token += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (ch === ' ' || ch === '\t') {
      if (started) tokens.push(token);
      token = '';
      started = false;
    } else {
      if ('<>&;|(){}*?[]#'.includes(ch)) return null;
      token += ch;
      started = true;
    }
  }
  if (quote) return null;
  if (started) tokens.push(token);
  return tokens;
}

/** 取命令前缀的 token 序列（用宽松词法解析规则本身） */
function patternTokens(pattern: string): string[] {
  return tokenizeLoose(pattern);
}

/** 把建议的前缀 token 序列拼回可被 loose 词法还原的字符串（含空白/元字符的 token 需要引号） */
function formatTokenPrefix(tokens: string[]): string | null {
  const parts: string[] = [];
  for (const token of tokens) {
    if (/^[\w@%+=:,./-]+$/.test(token)) {
      parts.push(token);
      continue;
    }
    if (!token.includes("'")) parts.push(`'${token}'`);
    else if (!token.includes('"')) parts.push(`"${token}"`);
    else return null;
  }
  return parts.join(' ');
}

function startsWithTokens(tokens: string[], prefix: string[]): boolean {
  if (prefix.length === 0 || tokens.length < prefix.length) return false;
  return prefix.every((t, i) => tokens[i] === t);
}

/** 规则是否匹配一次工具调用 */
export function matchesPermissionRule(
  rule: PermissionRule,
  toolName: string,
  input: unknown
): boolean {
  if (rule.tool !== toolName) return false;
  if (toolName !== 'bash') return rule.pattern === '*';
  const command = (input as { command?: unknown } | null)?.command;
  if (typeof command !== 'string' || command.trim().length === 0) return false;
  if (rule.pattern === '*') return true;
  const units = splitCommandUnits(command);
  if (units.length === 0) return false;
  const prefix = patternTokens(rule.pattern);
  if (prefix.length === 0) return false;
  if (rule.action === 'deny') {
    return units.some((unit) => startsWithTokens(tokenizeLoose(unit), prefix));
  }
  // allow：每个单元都必须经严格词法解析且以规则前缀开头
  return units.every((unit) => {
    const tokens = tokenizeStrict(unit);
    return tokens !== null && startsWithTokens(tokens, prefix);
  });
}

/** 找出第一条命中的规则（deny / allow 各自按文件顺序） */
export function findMatchingPermissionRule(
  rules: readonly PermissionRule[],
  action: PermissionRuleAction,
  toolName: string,
  input: unknown
): PermissionRule | null {
  for (const rule of rules) {
    if (rule.action !== action) continue;
    if (matchesPermissionRule(rule, toolName, input)) return rule;
  }
  return null;
}

/** 给审批面板生成规则建议（bash 取命令前两个 token 作为保守前缀；其它工具整工具规则） */
export function suggestPermissionRule(toolName: string, input: unknown): PermissionRuleSuggestion {
  if (toolName !== 'bash') {
    return { tool: toolName, pattern: '*' };
  }
  const command = (input as { command?: unknown } | null)?.command;
  const firstUnit =
    typeof command === 'string' ? (splitCommandUnits(command.trim())[0] ?? '').trim() : '';
  // 建议必须能被严格词法解析（否则 allow 规则永远无法命中）；结构复杂时回退到首单元原文，
  // 至少可用于创建 deny 规则。
  // 先按严格词法取前缀；含重定向/变量等结构时退回宽松词法（取前两个 token，跳过操作符），
  // 这样「始终允许」仍给出有用的保守前缀（Matcher 仍会拒绝带重定向的命令匹配）。
  const tokens =
    tokenizeStrict(firstUnit) ?? tokenizeLoose(firstUnit).filter((t) => !';&|<>()'.includes(t));
  const formatted = tokens.length > 0 ? formatTokenPrefix(tokens.slice(0, 2)) : null;
  const prefix = formatted ?? firstUnit.replace(/\s+/g, ' ');
  return { tool: 'bash', pattern: prefix.slice(0, MAX_FIELD_CHARS) || '*' };
}

/** 规则的简短展示文本（日志/拒绝理由/设置页用） */
export function describePermissionRule(rule: Pick<PermissionRule, 'tool' | 'pattern'>): string {
  return rule.pattern === '*' ? `${rule.tool}（全部调用）` : `${rule.tool}: ${rule.pattern}`;
}

/** 追加一条规则（去重，保留已有 id；写盘并返回新列表） */
export function appendPermissionRule(input: {
  tool: string;
  pattern: string;
  action: PermissionRuleAction;
}): PermissionRule | null {
  const rule = normalizePermissionRule({ ...input, id: randomUUID() });
  if (!rule) return null;
  const current = readPermissionRules();
  if (
    current.some(
      (r) => r.tool === rule.tool && r.pattern === rule.pattern && r.action === rule.action
    )
  ) {
    return current.find(
      (r) => r.tool === rule.tool && r.pattern === rule.pattern && r.action === rule.action
    )!;
  }
  const next = normalizePermissionRules([...current, rule]);
  writePermissionRules(next);
  return next.find((r) => r.id === rule.id) ?? next[next.length - 1] ?? null;
}
