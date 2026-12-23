/**
 * 「本次改动」的完整前后内容还原。
 *
 * 一轮里同一文件可能被 edit 多次，每个 patch 都基于各自时刻的文件内容生成，
 * 因此不能拼接。这里从当前文件内容出发，按时间倒序把 patch 逐个反应用回去，
 * 得到这一轮开始时（或上一个改动点）的完整内容 —— 两侧都是整份文件，
 * Monaco DiffEditor 才能像 IDE 一样展示未受影响的区域。
 *
 * 任一 patch 反应用失败（文件在这轮之后又被改过 / 内容被外部工具重写）
 * 返回 null，调用方退回 patch 片段渲染（`reconstructFromPatch`）。
 */
import type { TurnFileChange } from '../types/shared';
import { revertPatch } from './patch-utils';

export interface ResolvedFileDiff {
  original: string;
  modified: string;
}

/**
 * 还原一个文件的「本轮改动前后」完整内容。
 * @param readFile 读取当前文件内容（渲染进程传 `window.pi.readFile`，测试可注入替身）
 */
export function resolveTurnFileDiffFromContent(
  change: TurnFileChange,
  current: string
): ResolvedFileDiff | null {
  // write 是整文件写入：工具没留下改动前内容，只能按「整份文件新增」展示
  if (change.kind === 'write') return { original: '', modified: current };

  let before = current;
  for (let index = change.patches.length - 1; index >= 0; index -= 1) {
    const reverted = revertPatch(before, change.patches[index]);
    if (reverted == null) return null;
    before = reverted;
  }
  return { original: before, modified: current };
}

export async function resolveTurnFileDiff(
  change: TurnFileChange,
  readFile: (path: string) => Promise<string>
): Promise<ResolvedFileDiff | null> {
  let current: string;
  try {
    current = await readFile(change.path);
  } catch {
    return null;
  }
  return resolveTurnFileDiffFromContent(change, current);
}

interface PendingWorkerRequest {
  resolve: (value: ResolvedFileDiff | null) => void;
  timer: number;
}

let diffWorker: Worker | null = null;
let workerFailed = false;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingWorkerRequest>();

function getDiffWorker(): Worker | null {
  if (typeof Worker === 'undefined' || workerFailed) return null;
  if (diffWorker) return diffWorker;
  try {
    diffWorker = new Worker(new URL('./turn-diff.worker.ts', import.meta.url), {
      type: 'module'
    });
    diffWorker.onmessage = (
      event: MessageEvent<{ id: number; result: ResolvedFileDiff | null }>
    ) => {
      const pending = pendingRequests.get(event.data.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingRequests.delete(event.data.id);
      pending.resolve(event.data.result);
    };
    diffWorker.onerror = () => {
      workerFailed = true;
      for (const [id, pending] of pendingRequests) {
        clearTimeout(pending.timer);
        pending.resolve(null);
        pendingRequests.delete(id);
      }
      diffWorker?.terminate();
      diffWorker = null;
    };
    return diffWorker;
  } catch {
    workerFailed = true;
    return null;
  }
}

/**
 * 优先在 Web Worker 中做 patch 逆向（大文件不卡 UI）；Worker 不可用或超时时退回主线程。
 * readFile 始终在主线程执行（走 preload IPC）。
 */
export async function resolveTurnFileDiffFast(
  change: TurnFileChange,
  readFile: (path: string) => Promise<string>
): Promise<ResolvedFileDiff | null> {
  let current: string;
  try {
    current = await readFile(change.path);
  } catch {
    return null;
  }
  if (change.kind === 'write' || change.patches.length === 0) {
    return resolveTurnFileDiffFromContent(change, current);
  }
  const worker = getDiffWorker();
  if (!worker) return resolveTurnFileDiffFromContent(change, current);
  const id = nextRequestId++;
  return new Promise<ResolvedFileDiff | null>((resolve) => {
    const timer = window.setTimeout(() => {
      pendingRequests.delete(id);
      resolve(resolveTurnFileDiffFromContent(change, current));
    }, 4000);
    pendingRequests.set(id, { resolve, timer });
    try {
      worker.postMessage({ id, change, current });
    } catch {
      clearTimeout(timer);
      pendingRequests.delete(id);
      resolve(resolveTurnFileDiffFromContent(change, current));
    }
  });
}
