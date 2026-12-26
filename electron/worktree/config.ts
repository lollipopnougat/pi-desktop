/**
 * 工作树（git worktree）配置：`~/.pi-desktop/worktree.json`
 *
 * 纯 node 依赖（fs/path/config-dir），可被 vitest 直接测试；测试用
 * `PI_WORKTREE_CONFIG` 环境变量把文件路径重定向到临时目录。
 *
 * 创建 / 删除时主进程每次读一次本文件，因此设置页改动**即时生效**，无需重启。
 */
import fs from 'fs';
import path from 'path';
import { DESKTOP_AGENT_DIR } from '../config-dir';

export interface WorktreeConfig {
  /**
   * 工作树根目录：空串 = 默认位置（仓库同级 `<repo>-worktrees/<branch>`）；
   * 填写后在该目录下按 `<repo>-worktrees/<branch>` 存放，支持 `~` 写法，须为绝对路径。
   */
  root: string;
  /** 创建前先 `git fetch --prune`（有远端时），便于复用远端新分支 */
  fetchBeforeCreate: boolean;
  /** 手动删除工作树前是否弹出确认（含未提交改动时始终会确认强制移除） */
  askBeforeDelete: boolean;
}

export const DEFAULT_WORKTREE_CONFIG: WorktreeConfig = {
  root: '',
  fetchBeforeCreate: false,
  askBeforeDelete: true
};

/** 配置文件路径（测试可经 PI_WORKTREE_CONFIG 重定向到临时文件） */
export function getWorktreeConfigPath(): string {
  return process.env.PI_WORKTREE_CONFIG || path.join(DESKTOP_AGENT_DIR, 'worktree.json');
}

/** 容错归一化：字段缺失/类型不对一律回退默认值（不抛错） */
export function normalizeWorktreeConfig(value: unknown): WorktreeConfig {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    root: typeof raw.root === 'string' ? raw.root.trim() : DEFAULT_WORKTREE_CONFIG.root,
    fetchBeforeCreate:
      typeof raw.fetchBeforeCreate === 'boolean'
        ? raw.fetchBeforeCreate
        : DEFAULT_WORKTREE_CONFIG.fetchBeforeCreate,
    askBeforeDelete:
      typeof raw.askBeforeDelete === 'boolean'
        ? raw.askBeforeDelete
        : DEFAULT_WORKTREE_CONFIG.askBeforeDelete
  };
}

/** 读取配置：文件缺失/损坏一律返回默认值 */
export function readWorktreeConfig(): WorktreeConfig {
  try {
    const raw = fs.readFileSync(getWorktreeConfigPath(), 'utf-8');
    return normalizeWorktreeConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WORKTREE_CONFIG };
  }
}

/**
 * 写入配置（只接受已知字段的增量 patch），返回落盘后重新读出的结果。
 * 写临时文件再 rename，避免半截文件把配置读成默认值。
 */
export function writeWorktreeConfig(patch: Partial<WorktreeConfig>): WorktreeConfig {
  const current = readWorktreeConfig();
  const next: WorktreeConfig = normalizeWorktreeConfig({
    ...current,
    ...pick(patch, Object.keys(DEFAULT_WORKTREE_CONFIG) as (keyof WorktreeConfig)[])
  });
  const file = getWorktreeConfigPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
  return readWorktreeConfig();
}

function pick<T extends object>(
  obj: Record<string, unknown>,
  keys: readonly (keyof T)[]
): Partial<T> {
  const out: Partial<T> = {};
  for (const k of keys) {
    if (obj[k as string] !== undefined)
      (out as Record<string, unknown>)[k as string] = obj[k as string];
  }
  return out;
}
