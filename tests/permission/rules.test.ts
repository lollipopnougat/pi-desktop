/**
 * 持久化权限规则（electron/permission/rules.ts）单测：
 * 规范化/持久化、bash 前缀匹配（allow 每段严格匹配、deny 任一段匹配）、
 * 非 bash 工具整工具规则、规则建议与追加去重。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  appendPermissionRule,
  describePermissionRule,
  findMatchingPermissionRule,
  getPermissionRulesPath,
  matchesPermissionRule,
  normalizePermissionRule,
  normalizePermissionRules,
  readPermissionRules,
  suggestPermissionRule,
  writePermissionRules,
  type PermissionRule
} from '../../electron/permission/rules';

let dir = '';
let prevEnv: string | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-permission-rules-'));
  prevEnv = process.env.PI_PERMISSION_RULES;
  process.env.PI_PERMISSION_RULES = path.join(dir, 'permission-rules.json');
});

afterEach(() => {
  if (prevEnv === undefined) delete process.env.PI_PERMISSION_RULES;
  else process.env.PI_PERMISSION_RULES = prevEnv;
  fs.rmSync(dir, { recursive: true, force: true });
});

function rule(partial: Partial<PermissionRule>): PermissionRule {
  return { id: 'r1', tool: 'bash', pattern: 'npm run', action: 'allow', ...partial };
}

describe('permission rules storage & normalization', () => {
  it('normalizes valid rules and drops invalid ones', () => {
    expect(normalizePermissionRule(null)).toBeNull();
    expect(normalizePermissionRule({ tool: '', pattern: 'npm', action: 'allow' })).toBeNull();
    expect(normalizePermissionRule({ tool: 'bash', pattern: '   ', action: 'allow' })).toBeNull();
    expect(normalizePermissionRule({ tool: 'bash', pattern: 'x', action: 'maybe' })).toBeNull();
    // 非 bash 工具只支持通配 whole-tool 规则
    expect(
      normalizePermissionRule({ tool: 'write', pattern: 'src/a.ts', action: 'allow' })
    ).toBeNull();
    const bash = normalizePermissionRule({
      id: ' a ',
      tool: ' bash ',
      pattern: '  npm   run   build ',
      action: 'allow'
    });
    expect(bash).toEqual({ id: 'a', tool: 'bash', pattern: 'npm run build', action: 'allow' });
    const write = normalizePermissionRule({ tool: 'write', pattern: '*', action: 'deny' });
    expect(write?.pattern).toBe('*');
    expect(write?.id).toBeTruthy();
  });

  it('dedupes rules and preserves limit', () => {
    const list = normalizePermissionRules({
      rules: [
        { tool: 'bash', pattern: 'npm run', action: 'allow' },
        { tool: 'bash', pattern: 'npm   run', action: 'allow' },
        { tool: 'bash', pattern: 'npm run', action: 'deny' }
      ]
    });
    expect(list).toHaveLength(2);
    expect(list.map((r) => r.action)).toEqual(['allow', 'deny']);
  });

  it('round-trips through disk, corrupt file falls back to empty', () => {
    const saved = writePermissionRules([
      { tool: 'bash', pattern: 'npm run', action: 'allow' },
      { tool: 'bash', pattern: 'rm -rf', action: 'deny' }
    ]);
    expect(saved).toHaveLength(2);
    expect(readPermissionRules()).toEqual(saved);
    fs.writeFileSync(getPermissionRulesPath(), '{ invalid json', 'utf8');
    expect(readPermissionRules()).toEqual([]);
  });

  it('appendPermissionRule dedupes and persists', () => {
    const first = appendPermissionRule({ tool: 'bash', pattern: 'npm run', action: 'allow' });
    const second = appendPermissionRule({ tool: 'bash', pattern: 'npm run', action: 'allow' });
    expect(first).not.toBeNull();
    expect(second?.id).toBe(first?.id);
    expect(readPermissionRules()).toHaveLength(1);
    expect(appendPermissionRule({ tool: '', pattern: 'x', action: 'allow' })).toBeNull();
  });
});

describe('permission rule matching', () => {
  it('allow bash prefix requires every command unit to parse strictly', () => {
    const r = rule({ pattern: 'npm run', action: 'allow' });
    expect(matchesPermissionRule(r, 'bash', { command: 'npm run build' })).toBe(true);
    expect(matchesPermissionRule(r, 'bash', { command: 'npm run build && npm run test' })).toBe(
      true
    );
    expect(matchesPermissionRule(r, 'bash', { command: 'npm install' })).toBe(false);
    // 重定向 / 变量展开 / 分号接危险命令：allow 规则一律不匹配
    expect(matchesPermissionRule(r, 'bash', { command: 'npm run build > ~/.bashrc' })).toBe(false);
    expect(matchesPermissionRule(r, 'bash', { command: 'npm run build; rm -rf /' })).toBe(false);
    expect(matchesPermissionRule(r, 'bash', { command: 'FOO=1 npm run build' })).toBe(false);
    expect(matchesPermissionRule(r, 'bash', { command: 'npm run build `id`' })).toBe(false);
  });

  it('deny bash prefix matches any unit, even with redirects/quotes', () => {
    const r = rule({ pattern: 'rm -rf', action: 'deny' });
    expect(matchesPermissionRule(r, 'bash', { command: 'rm -rf dist' })).toBe(true);
    expect(matchesPermissionRule(r, 'bash', { command: 'echo ok && rm -rf /tmp/x' })).toBe(true);
    expect(matchesPermissionRule(r, 'bash', { command: 'rm -rf dist > log 2>&1' })).toBe(true);
    expect(matchesPermissionRule(r, 'bash', { command: 'echo "rm -rf"' })).toBe(false);
  });

  it('wildcard and non-bash rules', () => {
    const allBash = rule({ pattern: '*', action: 'allow' });
    expect(matchesPermissionRule(allBash, 'bash', { command: 'anything; goes' })).toBe(true);
    const writeRule = rule({ tool: 'write', pattern: '*', action: 'deny' });
    expect(matchesPermissionRule(writeRule, 'write', { path: 'a.ts' })).toBe(true);
    expect(matchesPermissionRule(writeRule, 'edit', { path: 'a.ts' })).toBe(false);
    const specific = rule({ tool: 'write', pattern: 'src/a.ts', action: 'deny' });
    expect(matchesPermissionRule(specific, 'write', { path: 'src/a.ts' })).toBe(false);
  });

  it('finds first matching rule by action', () => {
    const rules: PermissionRule[] = [
      rule({ id: 'allow-npm', pattern: 'npm run', action: 'allow' }),
      rule({ id: 'deny-deploy', pattern: 'npm run deploy', action: 'deny' })
    ];
    const deny = findMatchingPermissionRule(rules, 'deny', 'bash', {
      command: 'npm run deploy'
    });
    expect(deny?.id).toBe('deny-deploy');
    const allow = findMatchingPermissionRule(rules, 'allow', 'bash', { command: 'npm run build' });
    expect(allow?.id).toBe('allow-npm');
  });
});

describe('rule suggestions & descriptions', () => {
  it('suggests first two tokens for bash and wildcard for other tools', () => {
    expect(suggestPermissionRule('bash', { command: 'npm run build -- --watch' })).toEqual({
      tool: 'bash',
      pattern: 'npm run'
    });
    expect(suggestPermissionRule('bash', { command: '"npm run" deploy' })).toEqual({
      tool: 'bash',
      pattern: "'npm run' deploy"
    });
    // 建议前缀必须能反过来匹配原命令（引号不能丢）
    const quoted = suggestPermissionRule('bash', { command: '"npm run" deploy --prod' });
    expect(
      matchesPermissionRule(
        rule({ tool: 'bash', pattern: quoted.pattern, action: 'allow' }),
        'bash',
        { command: '"npm run" deploy --prod' }
      )
    ).toBe(true);
    expect(suggestPermissionRule('bash', { command: 'npm run build > out.log' })).toEqual({
      tool: 'bash',
      pattern: 'npm run'
    });
    expect(suggestPermissionRule('bash', { command: 'FOO=1 BAR=2 cmd' })).toEqual({
      tool: 'bash',
      pattern: 'FOO=1 BAR=2'
    });
    expect(suggestPermissionRule('write', { path: 'a.ts', content: '...' })).toEqual({
      tool: 'write',
      pattern: '*'
    });
  });

  it('describes wildcard and prefix rules', () => {
    expect(describePermissionRule({ tool: 'bash', pattern: 'npm run' })).toBe('bash: npm run');
    expect(describePermissionRule({ tool: 'write', pattern: '*' })).toBe('write（全部调用）');
  });
});
