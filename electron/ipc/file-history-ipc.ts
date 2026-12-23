import { ipcMain } from 'electron';
import { getFileHistory, restoreFileHistory } from '../file-history/extension';

function sessionKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 512 ? trimmed : null;
}

export function registerFileHistoryIpc() {
  ipcMain.handle('pi:fileHistory:get', async (_e, sessionId: unknown) => {
    const key = sessionKey(sessionId);
    if (!key) return [];
    try {
      return getFileHistory(key);
    } catch {
      return [];
    }
  });

  ipcMain.handle('pi:fileHistory:restore', async (_e, sessionId: unknown, options: unknown) => {
    const key = sessionKey(sessionId);
    if (!key) return { restored: [], removed: [], errors: [] };
    const raw = options && typeof options === 'object' ? (options as Record<string, unknown>) : {};
    const paths = Array.isArray(raw.paths)
      ? raw.paths.filter((item): item is string => typeof item === 'string')
      : undefined;
    const turnId = typeof raw.turnId === 'string' ? raw.turnId : undefined;
    try {
      const result = restoreFileHistory(key, { paths, turnId });
      return { ok: result.errors.length === 0, ...result };
    } catch (err) {
      return {
        ok: false,
        restored: [],
        removed: [],
        errors: [{ path: '', error: err instanceof Error ? err.message : String(err) }]
      };
    }
  });
}
