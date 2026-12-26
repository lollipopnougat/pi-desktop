/**
 * 工作树路径解析（纯函数，便于单测）。
 *
 * 默认布局：`<repo 同级>/<repo>-worktrees/<branch>`
 * 自定义 root：`<root>/<repo>-worktrees/<branch>`（按仓库名隔离，避免不同仓库同名分支碰撞）
 */
import os from 'os';
import path from 'path';

/** 展开路径开头的 `~`（Windows GUI 进程无 HOME，用 os.homedir()） */
export function expandHomePath(input: string, homeDir: string = os.homedir()): string {
  const trimmed = input.trim();
  if (trimmed === '~') return homeDir;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

export type WorktreeTargetResult =
  | { ok: true; path: string; baseDir: string }
  | { ok: false; error: string };

/** 由仓库顶层目录、分支名与配置的 root 计算工作树存放路径 */
export function resolveWorktreeTarget(
  repoRoot: string,
  branch: string,
  configuredRoot: string
): WorktreeTargetResult {
  const root = path.resolve(repoRoot);
  const dirName = `${path.basename(root)}-worktrees`;
  let parent = path.dirname(root);
  const trimmed = (configuredRoot || '').trim();
  if (trimmed) {
    const expanded = expandHomePath(trimmed);
    if (!path.isAbsolute(expanded)) return { ok: false, error: 'invalid worktree root' };
    parent = path.resolve(expanded);
  }
  const baseDir = path.join(parent, dirName);
  const sanitizedBranch = branch.replace(/[/\\]/g, '-');
  return { ok: true, path: path.join(baseDir, sanitizedBranch), baseDir };
}
