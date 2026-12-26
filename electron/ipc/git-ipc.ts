/**
 * Git 分支 IPC：检测 git 安装、读取当前分支/分支列表、切换分支。
 *
 * 用 execFile 调用系统 git（renderer 禁 nodeIntegration，全部经主进程）：
 * - getGitStatus: { installed, isRepo, currentBranch, error? }
 * - getGitBranches: { installed, isRepo, branches: [{name, current}], error? }
 * - switchGitBranch: { ok, error? }
 * - initGitRepo: { ok, error? }（非 Git 项目一键 `git init`）
 */
import { ipcMain } from 'electron';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { PiBridgeContext } from './types';
import { readWorktreeConfig } from '../worktree/config';
import { resolveWorktreeTarget } from '../worktree/paths';
import { addManagedWorktree, removeManagedWorktree } from '../worktree/registry';

/** 带 5s 超时执行 git 命令 */
function git(
  args: string[],
  cwd: string,
  timeoutMs = 5000
): Promise<{ ok: true; stdout: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    try {
      execFile(
        'git',
        args,
        { cwd, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout) => {
          if (err) {
            const code = (err as any)?.code;
            // code 128 = git 仓库错误（非 repo 等）；ENOENT = git 未安装
            resolve({
              ok: false,
              error: code === 'ENOENT' ? 'git-not-installed' : String((err as any)?.message || err)
            });
          } else {
            resolve({ ok: true, stdout: stdout || '' });
          }
        }
      );
    } catch (err: any) {
      resolve({ ok: false, error: String(err?.message || err) });
    }
  });
}

/** 探测 git 是否安装（git --version，任意 cwd 均可） */
function isGitInstalled(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile('git', ['--version'], { timeout: 3000 }, (err) => resolve(!err));
    } catch {
      resolve(false);
    }
  });
}

export function registerGitIpc(ctx: PiBridgeContext) {
  /** 解析探测目录：优先用渲染层传入的会话 cwd（加载历史会话可能是其他项目），
   *  回退主进程 runtime cwd */
  const resolveCwd = (input?: string): string => {
    if (typeof input === 'string' && input.trim() && input !== '/') return input;
    return ctx.cwd;
  };

  ipcMain.handle('pi:gitStatus', async (_e, cwdInput?: string) => {
    const cwd = resolveCwd(cwdInput);
    const installed = await isGitInstalled();
    if (!installed) return { installed: false, isRepo: false, currentBranch: null };
    // 用 --is-inside-work-tree 判定仓库本身：刚 `git init` 还没有提交时
    // `rev-parse --abbrev-ref HEAD` 会失败（HEAD 未指向任何提交），
    // 若直接拿它判 repo，初始化完的项目会一直显示「非 Git 仓库」
    const repo = await git(['rev-parse', '--is-inside-work-tree'], cwd);
    if (!repo.ok || repo.stdout.trim() !== 'true') {
      return { installed: true, isRepo: false, currentBranch: null };
    }
    const r = await git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
    if (r.ok) return { installed: true, isRepo: true, currentBranch: r.stdout.trim() || null };
    // 未出生的分支（空仓库）：symbolic-ref 仍能读到默认分支名（main/master）
    const sym = await git(['symbolic-ref', '--short', 'HEAD'], cwd);
    return {
      installed: true,
      isRepo: true,
      currentBranch: sym.ok ? sym.stdout.trim() || null : null
    };
  });

  ipcMain.handle('pi:gitBranches', async (_e, cwdInput?: string) => {
    const cwd = resolveCwd(cwdInput);
    const installed = await isGitInstalled();
    if (!installed) return { installed: false, isRepo: false, branches: [] };
    // --format 含 HEAD 指向，过滤 HEAD 游标行；本地分支即可（远程分支切换需先 fetch，UI 保持简单）
    const r = await git(['branch', '--format=%(refname:short)%09%(HEAD)'], cwd);
    if (!r.ok) return { installed: true, isRepo: false, branches: [] };
    const branches: { name: string; current: boolean }[] = r.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, headMark] = line.split('\t');
        return { name, current: headMark === '*' };
      });
    if (branches.length === 0) {
      // 空仓库（刚 init、还没提交）：`git branch` 无输出，
      // 用 symbolic-ref 补上未出生的默认分支，避免下拉显示「无分支」
      const sym = await git(['symbolic-ref', '--short', 'HEAD'], cwd);
      const name = sym.ok ? sym.stdout.trim() : '';
      if (name) branches.push({ name, current: true });
    }
    return { installed: true, isRepo: true, branches };
  });

  ipcMain.handle('pi:gitInit', async (_e, cwdInput?: string) => {
    const cwd = resolveCwd(cwdInput);
    const installed = await isGitInstalled();
    if (!installed) return { ok: false, error: 'git-not-installed' };
    // 不带参数：沿用用户的 init.defaultBranch 配置（不硬编码 main）
    const r = await git(['init'], cwd);
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true };
  });

  ipcMain.handle('pi:gitSwitchBranch', async (_e, branch: string, cwdInput?: string) => {
    const cwd = resolveCwd(cwdInput);
    if (typeof branch !== 'string' || !branch.trim() || /[\s`$;&|]/.test(branch)) {
      return { ok: false, error: 'invalid branch name' };
    }
    const r = await git(['checkout', branch.trim()], cwd);
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true };
  });

  /** 列出 git worktree（含主工作树与附加工作树） */
  ipcMain.handle('pi:gitWorktreeList', async (_e, cwdInput?: string) => {
    const cwd = resolveCwd(cwdInput);
    const installed = await isGitInstalled();
    if (!installed) return { installed: false, isRepo: false, worktrees: [] };
    const r = await git(['worktree', 'list', '--porcelain'], cwd);
    if (!r.ok) return { installed: true, isRepo: false, worktrees: [] };
    const worktrees: Array<{
      path: string;
      head: string;
      branch: string | null;
      detached: boolean;
      bare: boolean;
      isMain: boolean;
    }> = [];
    let current: Record<string, any> | null = null;
    const flush = () => {
      if (!current?.path) return;
      worktrees.push({
        path: current.path,
        head: current.head || '',
        branch: current.branch ? String(current.branch).replace(/^refs\/heads\//, '') : null,
        detached: !!current.detached,
        bare: !!current.bare,
        isMain: worktrees.length === 0
      });
      current = null;
    };
    for (const line of r.stdout.split('\n')) {
      if (!line.trim()) {
        flush();
        continue;
      }
      if (line.startsWith('worktree ')) {
        flush();
        current = { path: line.slice('worktree '.length).trim() };
      } else if (current) {
        if (line.startsWith('HEAD ')) current.head = line.slice(5).trim();
        else if (line.startsWith('branch ')) current.branch = line.slice(7).trim();
        else if (line.trim() === 'detached') current.detached = true;
        else if (line.trim() === 'bare') current.bare = true;
      }
    }
    flush();
    return { installed: true, isRepo: worktrees.length > 0, worktrees };
  });

  /**
   * 新建 git worktree：按配置的 root（空 = 仓库同级 <repo>-worktrees）与分支名创建并检出分支。
   * 本地无该分支但远端存在同名分支时，自动建立跟踪分支（开启「创建前先 fetch」时先更新远端引用）。
   */
  ipcMain.handle('pi:gitWorktreeAdd', async (_e, branchInput: string, cwdInput?: string) => {
    const cwd = resolveCwd(cwdInput);
    const branch = typeof branchInput === 'string' ? branchInput.trim() : '';
    if (
      !branch ||
      branch.length > 120 ||
      /[\s`$;&|\\~^:?*[\]]/.test(branch) ||
      branch.startsWith('-')
    ) {
      return { ok: false, error: 'invalid branch name' };
    }
    const top = await git(['rev-parse', '--show-toplevel'], cwd);
    if (!top.ok) return { ok: false, error: top.error };
    const root = path.resolve(top.stdout.trim());
    const cfg = readWorktreeConfig();
    const resolved = resolveWorktreeTarget(root, branch, cfg.root);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const target = resolved.path;
    try {
      if (fs.existsSync(target)) return { ok: false, error: 'worktree path already exists' };
      fs.mkdirSync(path.dirname(target), { recursive: true });
    } catch (err: any) {
      return { ok: false, error: String(err?.message || err) };
    }
    const remotesResult = await git(['remote'], cwd);
    const remotes = remotesResult.ok
      ? remotesResult.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
    let fetchWarning: string | undefined;
    if (cfg.fetchBeforeCreate && remotes.length > 0) {
      const fetched = await git(['fetch', '--prune'], cwd, 15000);
      if (!fetched.ok) fetchWarning = fetched.error;
    }
    const exists = await git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], cwd);
    let remoteRef = '';
    if (!exists.ok) {
      for (const remote of remotes) {
        const ref = `${remote}/${branch}`;
        const has = await git(['show-ref', '--verify', '--quiet', `refs/remotes/${ref}`], cwd);
        if (has.ok) {
          remoteRef = ref;
          break;
        }
      }
    }
    const args = exists.ok
      ? ['worktree', 'add', target, branch]
      : remoteRef
        ? ['worktree', 'add', '--track', '-b', branch, target, remoteRef]
        : ['worktree', 'add', '-b', branch, target];
    const added = await git(args, cwd, 15000);
    if (!added.ok) return { ok: false, error: added.error };
    try {
      addManagedWorktree({ path: target, repoRoot: root, branch, createdAt: Date.now() });
    } catch {
      // 注册表写失败不影响创建结果
    }
    return fetchWarning
      ? { ok: true, path: target, branch, fetchWarning }
      : { ok: true, path: target, branch };
  });

  /** 移除附加 git worktree（拒绝移除主工作树与当前工作目录） */
  ipcMain.handle(
    'pi:gitWorktreeRemove',
    async (_e, worktreePath: string, cwdInput?: string, force?: boolean) => {
      const cwd = resolveCwd(cwdInput);
      const target = typeof worktreePath === 'string' ? path.resolve(worktreePath) : '';
      if (!target) return { ok: false, error: 'invalid worktree path' };
      if (target === path.resolve(cwd))
        return { ok: false, error: 'cannot remove current workspace' };
      const list = await git(['worktree', 'list', '--porcelain'], cwd);
      if (!list.ok) return { ok: false, error: list.error };
      const paths = list.stdout
        .split('\n')
        .filter((line) => line.startsWith('worktree '))
        .map((line) => path.resolve(line.slice('worktree '.length).trim()));
      if (!paths.includes(target)) return { ok: false, error: 'not a registered worktree' };
      if (paths[0] === target) return { ok: false, error: 'cannot remove main worktree' };
      const args = ['worktree', 'remove', ...(force ? ['--force'] : []), target];
      const removed = await git(args, cwd, 15000);
      if (!removed.ok) return { ok: false, error: removed.error };
      try {
        removeManagedWorktree(target);
      } catch {
        // 注册表写失败不影响删除结果
      }
      return { ok: true };
    }
  );
}
