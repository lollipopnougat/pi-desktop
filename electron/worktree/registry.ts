/**
 * 受管工作树注册表：`~/.pi-desktop/worktrees.json`
 *
 * 只登记由 pi-desktop 创建的 worktree（对齐 Codex 的 Managed worktrees），
 * 用于设置页「工作树」tab 展示与删除；用户手动 / 其他工具创建的不在此列。
 * 测试用 `PI_WORKTREE_REGISTRY` 环境变量重定向文件路径。
 */
import fs from 'fs';
import path from 'path';
import { DESKTOP_AGENT_DIR } from '../config-dir';

export interface ManagedWorktree {
  /** 工作树目录（绝对路径） */
  path: string;
  /** 所属主仓库顶层目录（绝对路径），删除时作为 git cwd */
  repoRoot: string;
  branch: string;
  /** 创建时间（epoch ms；0 = 记录缺失） */
  createdAt: number;
}

interface WorktreeRegistryFile {
  version: 1;
  worktrees: ManagedWorktree[];
}

export function getWorktreeRegistryPath(): string {
  return process.env.PI_WORKTREE_REGISTRY || path.join(DESKTOP_AGENT_DIR, 'worktrees.json');
}

function samePath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

/** 容错归一化单条记录：缺关键字段返回 null */
export function normalizeManagedWorktree(value: unknown): ManagedWorktree | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const p = typeof raw.path === 'string' ? raw.path.trim() : '';
  const repoRoot = typeof raw.repoRoot === 'string' ? raw.repoRoot.trim() : '';
  if (!p || !repoRoot) return null;
  return {
    path: path.resolve(p),
    repoRoot: path.resolve(repoRoot),
    branch: typeof raw.branch === 'string' ? raw.branch.trim() : '',
    createdAt:
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt > 0
        ? raw.createdAt
        : 0
  };
}

/** 读取注册表：文件缺失/损坏返回空数组；兼容裸数组与 `{ worktrees }` 两种形态 */
export function readManagedWorktrees(): ManagedWorktree[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(getWorktreeRegistryPath(), 'utf-8'));
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.worktrees)
        ? parsed.worktrees
        : [];
    const out: ManagedWorktree[] = [];
    for (const item of list) {
      const entry = normalizeManagedWorktree(item);
      if (entry && !out.some((existing) => samePath(existing.path, entry.path))) out.push(entry);
    }
    return out;
  } catch {
    return [];
  }
}

function writeManagedWorktrees(entries: ManagedWorktree[]): void {
  const file = getWorktreeRegistryPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload: WorktreeRegistryFile = { version: 1, worktrees: entries };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
}

/** 登记一个由 pi-desktop 创建的工作树（同路径覆盖）；返回落盘后的完整列表 */
export function addManagedWorktree(entry: {
  path: string;
  repoRoot: string;
  branch: string;
  createdAt?: number;
}): ManagedWorktree[] {
  const normalized = normalizeManagedWorktree({
    createdAt: Date.now(),
    ...entry
  });
  if (!normalized) return readManagedWorktrees();
  const next = readManagedWorktrees().filter((item) => !samePath(item.path, normalized.path));
  next.push(normalized);
  writeManagedWorktrees(next);
  return next;
}

/** 注销指定路径的工作树（不存在时原样返回） */
export function removeManagedWorktree(worktreePath: string): ManagedWorktree[] {
  const current = readManagedWorktrees();
  const next = current.filter((item) => !samePath(item.path, worktreePath));
  if (next.length !== current.length) {
    try {
      writeManagedWorktrees(next);
    } catch {
      // 注册表写失败不影响删除流程
    }
  }
  return next;
}

/** 列出仍存在的受管工作树；顺手清理目录已被外部删除的失效记录 */
export function listExistingManagedWorktrees(): ManagedWorktree[] {
  const current = readManagedWorktrees();
  const existing = current.filter((item) => {
    try {
      return fs.existsSync(item.path);
    } catch {
      return false;
    }
  });
  if (existing.length !== current.length) {
    try {
      writeManagedWorktrees(existing);
    } catch {
      // 忽略清理失败：本次仍返回过滤后的列表
    }
  }
  return existing;
}
