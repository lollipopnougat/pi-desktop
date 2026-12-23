/**
 * Composer 草稿 / 输入历史按会话持久化：~/.pi-desktop/composer-state.json
 *
 * 只存文本（草稿、长文本附件、输入历史），不存图片 base64（可能很大且是临时附件）。
 * 文件损坏/不存在时按空处理；写入走临时文件 + rename 原子替换。
 */
import { ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';
import { getAgentDir } from '../provider-config';

export interface ComposerSessionState {
  draft?: string;
  longText?: string | null;
  history?: string[];
  updatedAt?: number;
}

export type ComposerStateMap = Record<string, ComposerSessionState>;

const MAX_SESSIONS = 100;
const MAX_DRAFT_CHARS = 200_000;
const MAX_HISTORY_ENTRIES = 50;
const MAX_HISTORY_ITEM_CHARS = 50_000;

function statePath(): string {
  return process.env.PI_COMPOSER_STATE || path.join(getAgentDir(), 'composer-state.json');
}

function normalizeText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.length > max ? value.slice(0, max) : value;
}

function normalizeState(raw: unknown): ComposerSessionState {
  if (!raw || typeof raw !== 'object') return {};
  const src = raw as Record<string, unknown>;
  const out: ComposerSessionState = {};
  const draft = normalizeText(src.draft, MAX_DRAFT_CHARS);
  if (draft !== undefined) out.draft = draft;
  if (src.longText === null) out.longText = null;
  else {
    const longText = normalizeText(src.longText, MAX_DRAFT_CHARS);
    if (longText !== undefined) out.longText = longText;
  }
  if (Array.isArray(src.history)) {
    out.history = src.history
      .map((item) => normalizeText(item, MAX_HISTORY_ITEM_CHARS))
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .slice(-MAX_HISTORY_ENTRIES);
  }
  if (typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt)) {
    out.updatedAt = src.updatedAt;
  }
  return out;
}

export function readComposerState(): ComposerStateMap {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(), 'utf-8'));
    if (!parsed || typeof parsed !== 'object') return {};
    const out: ComposerStateMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key || key.length > 512) continue;
      const normalized = normalizeState(value);
      if (
        normalized.draft !== undefined ||
        normalized.longText !== undefined ||
        normalized.history !== undefined
      ) {
        out[key] = normalized;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function pruneSessions(map: ComposerStateMap): ComposerStateMap {
  const entries = Object.entries(map);
  if (entries.length <= MAX_SESSIONS) return map;
  entries.sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0));
  return Object.fromEntries(entries.slice(0, MAX_SESSIONS));
}

function writeComposerState(map: ComposerStateMap): void {
  const fullPath = statePath();
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  const tmp = `${fullPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(pruneSessions(map), null, 2), 'utf-8');
  fs.renameSync(tmp, fullPath);
}

function sessionKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim() || '__default__';
  return trimmed.length > 512 ? trimmed.slice(0, 512) : trimmed;
}

export function registerComposerIpc() {
  ipcMain.handle('pi:getComposerState', async (_e, sessionId: unknown) => {
    const key = sessionKey(sessionId);
    if (!key) return null;
    return readComposerState()[key] ?? null;
  });

  ipcMain.handle(
    'pi:setComposerState',
    async (_e, sessionId: unknown, patch: ComposerSessionState | null) => {
      const key = sessionKey(sessionId);
      if (!key || !patch || typeof patch !== 'object') return { ok: false };
      try {
        const map = readComposerState();
        const merged: ComposerSessionState = { ...(map[key] ?? {}) };
        const normalized = normalizeState(patch);
        if (normalized.draft !== undefined) merged.draft = normalized.draft;
        if (normalized.longText !== undefined) merged.longText = normalized.longText;
        if (normalized.history !== undefined) merged.history = normalized.history;
        merged.updatedAt = Date.now();
        map[key] = merged;
        writeComposerState(map);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }
  );
}
