/**
 * TurnDiff Web Worker：把「从当前文件倒序反应用 patch」放在后台线程，
 * 避免大文件多 patch 时阻塞主线程。协议：{ id, change, current } -> { id, result }。
 */
import { revertPatch } from './patch-utils';
import type { TurnFileChange } from '../types/shared';

interface DiffWorkerRequest {
  id: number;
  change: TurnFileChange;
  current: string;
}

function compute(change: TurnFileChange, current: string) {
  if (change.kind === 'write') return { original: '', modified: current };
  let before = current;
  for (let index = change.patches.length - 1; index >= 0; index -= 1) {
    const reverted = revertPatch(before, change.patches[index]);
    if (reverted == null) return null;
    before = reverted;
  }
  return { original: before, modified: current };
}

self.onmessage = (event: MessageEvent<DiffWorkerRequest>) => {
  const { id, change, current } = event.data;
  let result = null;
  try {
    result = compute(change, current);
  } catch {
    result = null;
  }
  (self as unknown as { postMessage: (value: unknown) => void }).postMessage({ id, result });
};

export {};
