/**
 * 文件历史快照：在 write/edit 工具真正落盘前，把目标文件当前内容备份到
 * ~/.pi-desktop/file-history/，按会话 + 轮次记录。支持「还原本轮」把本轮改过的
 * 文件恢复到轮次开始前的状态（原本不存在的文件会被删除）。
 *
 * 大小与保留上限：单文件最大 5MB，超过则不备份（避免拖慢工具调用）；
 * 每会话最多保留 50 轮、每轮最多 200 个文件；索引损坏时按空处理。
 */
import fs from 'fs';
import path from 'path';
import type { InlineExtension } from '@earendil-works/pi-coding-agent';
import { DESKTOP_AGENT_DIR } from '../config-dir';

const MAX_BACKUP_BYTES = 5 * 1024 * 1024;
const MAX_TURNS_PER_SESSION = 50;
const MAX_FILES_PER_TURN = 200;
const MAX_SESSIONS = 80;
const MAX_INDEX_SESSIONS = 50;

export interface FileHistoryEntry {
  path: string;
  existed: boolean;
  /** 相对于 file-history 目录的备份文件路径；existed=false 时为空 */
  backupFile?: string;
  toolName: string;
  toolCallId?: string;
  at: number;
}

export interface FileHistoryTurn {
  turnId: string;
  startedAt: number;
  files: FileHistoryEntry[];
}

export interface FileHistorySession {
  sessionId: string;
  turns: FileHistoryTurn[];
  updatedAt: number;
}

interface FileHistoryIndex {
  sessions: Record<string, FileHistorySession>;
}

function historyRoot(agentDir: string = DESKTOP_AGENT_DIR): string {
  return path.join(agentDir, 'file-history');
}

function indexPath(agentDir: string = DESKTOP_AGENT_DIR): string {
  return path.join(historyRoot(agentDir), 'index.json');
}

function readIndex(agentDir: string = DESKTOP_AGENT_DIR): FileHistoryIndex {
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath(agentDir), 'utf-8'));
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.sessions &&
      typeof parsed.sessions === 'object'
    ) {
      return parsed as FileHistoryIndex;
    }
  } catch {
    /* 索引损坏/不存在：按空处理 */
  }
  return { sessions: {} };
}

function writeIndex(index: FileHistoryIndex, agentDir: string = DESKTOP_AGENT_DIR): void {
  const entries = Object.entries(index.sessions);
  if (entries.length > MAX_SESSIONS) {
    const kept = entries
      .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
      .slice(0, MAX_INDEX_SESSIONS);
    index.sessions = Object.fromEntries(kept);
  }
  const fullPath = indexPath(agentDir);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  const tmp = `${fullPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(index), 'utf-8');
  fs.renameSync(tmp, fullPath);
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'session';
}

/** 读取某会话的文件历史（最新轮次在前），供 IPC/UI 使用 */
export function getFileHistory(
  sessionId: string,
  agentDir: string = DESKTOP_AGENT_DIR
): FileHistoryTurn[] {
  const index = readIndex(agentDir);
  const session = index.sessions[sessionId];
  if (!session) return [];
  return [...session.turns].sort((a, b) => b.startedAt - a.startedAt);
}

export interface RestoreResult {
  restored: string[];
  removed: string[];
  errors: Array<{ path: string; error: string }>;
  turnId?: string;
}

/** 还能落入单独模块的单测：纯函数选出要恢复的轮次 */
export function pickTurnToRestore(
  turns: FileHistoryTurn[],
  paths?: string[],
  turnId?: string
): FileHistoryTurn | null {
  if (turnId) return turns.find((turn) => turn.turnId === turnId) ?? null;
  if (!turns.length) return null;
  // 没有指定轮次时：从最新往旧找第一轮，包含用户提供的任一文件路径（或最新一轮）
  if (paths && paths.length > 0) {
    const wanted = new Set(paths.map((p) => path.resolve(p).toLowerCase()));
    for (const turn of [...turns].sort((a, b) => b.startedAt - a.startedAt)) {
      if (turn.files.some((file) => wanted.has(path.resolve(file.path).toLowerCase()))) {
        return turn;
      }
    }
  }
  return [...turns].sort((a, b) => b.startedAt - a.startedAt)[0] ?? null;
}

/** 把指定轮次（或默认匹配 paths 的最新一轮）的改动还原 */
export function restoreFileHistory(
  sessionId: string,
  options: { paths?: string[]; turnId?: string } = {},
  agentDir: string = DESKTOP_AGENT_DIR
): RestoreResult {
  const index = readIndex(agentDir);
  const session = index.sessions[sessionId];
  if (!session) return { restored: [], removed: [], errors: [] };
  const turn = pickTurnToRestore(session.turns, options.paths, options.turnId);
  if (!turn) return { restored: [], removed: [], errors: [] };

  const restored: string[] = [];
  const removed: string[] = [];
  const errors: Array<{ path: string; error: string }> = [];
  // 同一文件一轮内多次修改：按快照时间倒序取最早那份（即轮次开始前）
  const earliestByPath = new Map<string, FileHistoryEntry>();
  for (const entry of turn.files) {
    const key = entry.path.toLowerCase();
    const prev = earliestByPath.get(key);
    if (!prev || entry.at < prev.at) earliestByPath.set(key, entry);
  }

  for (const entry of earliestByPath.values()) {
    try {
      if (entry.existed && entry.backupFile) {
        const backupPath = path.join(historyRoot(agentDir), entry.backupFile);
        const data = fs.readFileSync(backupPath);
        fs.mkdirSync(path.dirname(entry.path), { recursive: true });
        fs.writeFileSync(entry.path, data);
        restored.push(entry.path);
      } else if (!entry.existed) {
        if (fs.existsSync(entry.path)) {
          fs.unlinkSync(entry.path);
          removed.push(entry.path);
        }
      }
    } catch (err) {
      errors.push({ path: entry.path, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { restored, removed, errors, turnId: turn.turnId };
}

/** 捕获单个文件的快照并写入当前轮次索引（测试可直接调用） */
export function captureFileSnapshot(params: {
  agentDir?: string;
  sessionId: string;
  turnId: string;
  filePath: string;
  toolName: string;
  toolCallId?: string;
}): void {
  const agentDir = params.agentDir ?? DESKTOP_AGENT_DIR;
  const absPath = path.resolve(params.filePath);
  const index = readIndex(agentDir);
  const now = Date.now();
  let session = index.sessions[params.sessionId];
  if (!session) {
    session = { sessionId: params.sessionId, turns: [], updatedAt: now };
    index.sessions[params.sessionId] = session;
  }
  let turn = session.turns.find((t) => t.turnId === params.turnId);
  if (!turn) {
    turn = { turnId: params.turnId, startedAt: now, files: [] };
    session.turns.push(turn);
  }
  if (turn.files.length >= MAX_FILES_PER_TURN) return;
  // 同一轮同一文件只记录第一次（轮次开始前内容）
  if (
    turn.files.some(
      (entry) =>
        entry.toolCallId &&
        params.toolCallId &&
        entry.toolCallId === params.toolCallId &&
        entry.path.toLowerCase() === absPath.toLowerCase()
    )
  ) {
    return;
  }

  let existed = false;
  let backupFile: string | undefined;
  try {
    const stat = fs.statSync(absPath);
    if (stat.isFile() && stat.size <= MAX_BACKUP_BYTES) {
      existed = true;
      const fileName = `${safeSegment(params.sessionId)}-${now}-${Math.random().toString(36).slice(2, 8)}.bak`;
      const backupDir = path.join(historyRoot(agentDir), 'files');
      fs.mkdirSync(backupDir, { recursive: true });
      fs.copyFileSync(absPath, path.join(backupDir, fileName));
      backupFile = path.join('files', fileName);
    } else if (stat.isFile() && stat.size > MAX_BACKUP_BYTES) {
      // 文件超限不备份
      return;
    }
  } catch {
    existed = false;
  }

  turn.files.push({
    path: absPath,
    existed,
    ...(backupFile ? { backupFile } : {}),
    toolName: params.toolName,
    ...(params.toolCallId ? { toolCallId: params.toolCallId } : {}),
    at: now
  });
  session.updatedAt = now;
  if (session.turns.length > MAX_TURNS_PER_SESSION) {
    session.turns = session.turns
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, MAX_TURNS_PER_SESSION)
      .sort((a, b) => a.startedAt - b.startedAt);
  }
  try {
    writeIndex(index, agentDir);
  } catch {
    /* 磁盘失败不影响工具执行 */
  }
}

/** 内联扩展：在 write/edit 的 tool_call 前抓快照 */
export function fileHistoryExtensionFactory(): InlineExtension {
  return {
    name: 'file-history',
    hidden: true,
    factory: (pi) => {
      const activeTurn = new Map<string, string>();
      let counter = 0;

      const resolveSessionId = (ctx: any): string =>
        typeof ctx?.sessionManager?.getSessionId === 'function'
          ? String(ctx.sessionManager.getSessionId() || 'default')
          : 'default';

      pi.on('before_agent_start', (event: any, ctx: any) => {
        if (!('messageType' in event) || event.messageType !== 'user') return undefined;
        const sessionId = resolveSessionId(ctx);
        counter += 1;
        activeTurn.set(sessionId, `turn-${Date.now()}-${counter}`);
        return undefined;
      });

      pi.on('tool_call', (event: any, ctx: any) => {
        try {
          const toolName = String(event?.toolName ?? '');
          if (toolName !== 'write' && toolName !== 'edit') return undefined;
          const rawPath = event?.input?.path;
          if (typeof rawPath !== 'string' || !rawPath.trim()) return undefined;
          const sessionId = resolveSessionId(ctx);
          const turnId = activeTurn.get(sessionId) ?? `turn-${Date.now()}`;
          activeTurn.set(sessionId, turnId);
          const cwd = typeof ctx?.cwd === 'string' ? ctx.cwd : process.cwd();
          const absPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(cwd, rawPath);
          captureFileSnapshot({
            sessionId,
            turnId,
            filePath: absPath,
            toolName,
            toolCallId: event?.toolCallId
          });
        } catch {
          /* 快照失败绝不阻断工具 */
        }
        return undefined;
      });
    }
  };
}
