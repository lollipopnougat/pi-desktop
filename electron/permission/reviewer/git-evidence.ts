/**
 * 评审员的仓库状态证据：只读 `git status --short --branch`。
 *
 * 用途：`rm -rf` / `git reset --hard` / `git clean` 等破坏性操作需要知道工作树里
 * 到底有哪些未提交改动/未跟踪文件，评审员（只有 read/grep/find/ls）看不到 git 元数据。
 * 失败（不是 git 仓库、超时、git 不存在）一律返回 undefined，不影响评审。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';

export const GIT_EVIDENCE_TIMEOUT_MS = 1500;
export const GIT_EVIDENCE_MAX_BUFFER = 64 * 1024;

export function readGitStatusEvidence(cwd: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    if (!cwd) {
      resolve(undefined);
      return;
    }
    try {
      if (!fs.statSync(cwd).isDirectory()) {
        resolve(undefined);
        return;
      }
    } catch {
      resolve(undefined);
      return;
    }
    try {
      execFile(
        'git',
        ['status', '--short', '--branch'],
        {
          cwd,
          timeout: GIT_EVIDENCE_TIMEOUT_MS,
          maxBuffer: GIT_EVIDENCE_MAX_BUFFER,
          windowsHide: true
        },
        (error, stdout) => {
          if (error) {
            resolve(undefined);
            return;
          }
          const text = String(stdout ?? '').trim();
          resolve(text || undefined);
        }
      );
    } catch {
      resolve(undefined);
    }
  });
}
