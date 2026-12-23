import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  captureFileSnapshot,
  getFileHistory,
  pickTurnToRestore,
  restoreFileHistory
} from '../../electron/file-history/extension';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pi-file-history-'));
}

describe('file-history：快照与还原', () => {
  it('捕获已存在文件与新建文件，还原到本轮开始前并删除新建文件', () => {
    const agentDir = makeTempDir();
    const workDir = makeTempDir();
    const a = path.join(workDir, 'a.txt');
    const b = path.join(workDir, 'new.txt');
    fs.writeFileSync(a, 'old-content', 'utf-8');

    captureFileSnapshot({
      agentDir,
      sessionId: 's1',
      turnId: 't1',
      filePath: a,
      toolName: 'edit',
      toolCallId: 'c1'
    });
    fs.writeFileSync(a, 'new-content', 'utf-8');
    captureFileSnapshot({
      agentDir,
      sessionId: 's1',
      turnId: 't1',
      filePath: b,
      toolName: 'write',
      toolCallId: 'c2'
    });
    fs.writeFileSync(b, 'brand-new', 'utf-8');

    const turns = getFileHistory('s1', agentDir);
    expect(turns).toHaveLength(1);
    expect(turns[0].turnId).toBe('t1');
    expect(turns[0].files).toHaveLength(2);

    const result = restoreFileHistory('s1', { turnId: 't1' }, agentDir);
    expect(result.errors).toEqual([]);
    expect(result.restored).toContain(path.resolve(a));
    expect(result.removed).toContain(path.resolve(b));
    expect(fs.readFileSync(a, 'utf-8')).toBe('old-content');
    expect(fs.existsSync(b)).toBe(false);
  });

  it('未指定 turnId 时优先匹配包含指定路径的最新轮次', () => {
    const turns = [
      {
        turnId: 'old',
        startedAt: 1,
        files: [{ path: '/x/a.ts', existed: true, toolName: 'edit', at: 1 }]
      },
      {
        turnId: 'new',
        startedAt: 2,
        files: [{ path: '/x/b.ts', existed: true, toolName: 'edit', at: 2 }]
      }
    ];
    expect(pickTurnToRestore(turns, ['/x/a.ts'])?.turnId).toBe('old');
    expect(pickTurnToRestore(turns, ['/x/unknown.ts'])?.turnId).toBe('new');
    expect(pickTurnToRestore(turns, undefined, 'old')?.turnId).toBe('old');
  });
});
