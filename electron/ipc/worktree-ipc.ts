/**
 * 工作树配置 IPC：设置页「工作树」tab 读写 `~/.pi-desktop/worktree.json`
 * 以及受管工作树列表（`~/.pi-desktop/worktrees.json`）。
 *
 * 三处同步之一：本文件注册 handler，preload.ts 暴露，pi.d.ts 声明类型。
 * 工作树的创建 / 删除仍走 git-ipc（每次调用现读配置，改动即时生效）。
 */
import { ipcMain } from 'electron';
import { readWorktreeConfig, writeWorktreeConfig, type WorktreeConfig } from '../worktree/config';
import { listExistingManagedWorktrees } from '../worktree/registry';

export function registerWorktreeIpc() {
  ipcMain.handle('pi:worktree:getConfig', () => readWorktreeConfig());

  ipcMain.handle('pi:worktree:setConfig', (_e, patch: Record<string, unknown>) => {
    try {
      return { ok: true, config: writeWorktreeConfig(sanitize(patch)) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('pi:worktree:listManaged', () => listExistingManagedWorktrees());
}

/** 白名单过滤：只放行已知字段且类型正确的值（越界值由 normalizeWorktreeConfig 兜底） */
function sanitize(patch: Record<string, unknown> | undefined): Partial<WorktreeConfig> {
  const out: Partial<WorktreeConfig> = {};
  if (typeof patch?.root === 'string') out.root = patch.root;
  if (typeof patch?.fetchBeforeCreate === 'boolean') out.fetchBeforeCreate = patch.fetchBeforeCreate;
  if (typeof patch?.askBeforeDelete === 'boolean') out.askBeforeDelete = patch.askBeforeDelete;
  return out;
}
