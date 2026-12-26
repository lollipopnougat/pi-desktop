import { useEffect, useState, useRef, useCallback } from 'react';
import { usePiStore } from '../store/pi-store';
import Icon from './common/Icon';
import { t } from '../i18n/zh';
import { transitionSession } from '../hooks/loadSession';
import { confirmStopRunning } from '../lib/stopRunningConfirm';

/** 用户家目录（主进程经 preload 暴露；注意不能用 window.__X__ —— preload 在隔离世界里） */
const HOME_DIR: string = window.pi?.homeDir || '';

/**
 * Git 分支按钮（ChatHeader 路径右侧 / Footer 状态栏共用）：
 * - 有 git 且在 repo 中：分支图标 + 当前分支名，点击弹出分支列表可切换
 * - 有 git 非 repo：图标 + 「非 Git 仓库」（禁用态）+ 右侧「创建 git 仓库」按钮
 * - 无 git：图标 + 「未安装 Git」（禁用态）
 * - 用户家目录不探测（避免 dotfiles 的 .git 误报，直接按非 repo 处理）
 *
 * cwd 从外部传入（会话 cwd，加载历史会话时是其他项目路径），变化时重新探测。
 */
export default function GitBranchButton({
  cwd,
  onBranchChanged
}: {
  cwd?: string;
  onBranchChanged?: () => void;
}) {
  const [status, setStatus] = useState<{
    installed: boolean;
    isRepo: boolean;
    currentBranch: string | null;
  } | null>(null);
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<{ name: string; current: boolean }[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [initing, setIniting] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [worktrees, setWorktrees] = useState<
    Array<{ path: string; branch: string | null; head: string; isMain: boolean; detached: boolean }>
  >([]);
  const [worktreeInputOpen, setWorktreeInputOpen] = useState(false);
  const [worktreeBranch, setWorktreeBranch] = useState('');
  const [worktreeBusy, setWorktreeBusy] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // 跨实例同步：状态栏与聊天区两处按钮共用本组件，任一处切换分支成功后
  // bump gitBranchVersion，所有实例在此重新探测当前分支
  const gitBranchVersion = usePiStore((s) => s.gitBranchVersion);
  const showToast = usePiStore((s) => s.showToast);
  // 家目录不探测（dotfiles 有 .git 会误报），也不提供「初始化仓库」入口
  const isHomeDir = !!cwd && cwd.replace(/[/\\]$/, '') === HOME_DIR;

  const loadStatus = useCallback(async () => {
    if (isHomeDir) {
      setStatus({ installed: true, isRepo: false, currentBranch: null });
      return;
    }
    try {
      const s = await window.pi.gitStatus(cwd);
      setStatus(s);
    } catch {
      setStatus({ installed: false, isRepo: false, currentBranch: null });
    }
  }, [cwd, isHomeDir]);

  useEffect(() => {
    loadStatus();
    // cwd 变化时关闭已开的下拉
    setOpen(false);
  }, [loadStatus]);

  // 其他实例切换分支后重新拉取当前分支名
  useEffect(() => {
    if (gitBranchVersion > 0) loadStatus();
  }, [gitBranchVersion]);

  // 点击外部关闭
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  const openList = async () => {
    if (!status?.isRepo) return;
    setOpen((v) => !v);
    if (!open) {
      setLoadingList(true);
      setError(null);
      try {
        const r = await window.pi.gitBranches(cwd);
        setBranches(r.branches || []);
        const wt = await window.pi.gitWorktreeList(cwd);
        setWorktrees(wt.worktrees || []);
      } catch (e: any) {
        setError(String(e?.message || e));
      } finally {
        setLoadingList(false);
      }
    }
  };

  const switchBranch = async (name: string) => {
    if (switching || name === status?.currentBranch) return;
    setSwitching(name);
    setError(null);
    try {
      const r = await window.pi.gitSwitchBranch(name, cwd);
      if (r.ok) {
        setStatus((s) => (s ? { ...s, currentBranch: name } : s));
        setOpen(false);
        // 通知其他实例（状态栏/聊天区另一处按钮）重新探测
        usePiStore.getState().bumpGitBranchVersion();
        onBranchChanged?.();
      } else {
        setError(r.error || t.gitSwitchFailed);
      }
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setSwitching(null);
    }
  };

  const createWorktree = async () => {
    const branch = worktreeBranch.trim();
    if (!branch || worktreeBusy) return;
    setWorktreeBusy('create');
    try {
      const r = await window.pi.gitWorktreeAdd(branch, cwd);
      if (r.ok && r.path) {
        showToast(t.gitWorktreeCreated(r.path), { variant: 'success' });
        if (r.fetchWarning) {
          showToast(t.gitWorktreeFetchWarning(r.fetchWarning), { variant: 'warning' });
        }
        setWorktreeBranch('');
        setWorktreeInputOpen(false);
        const wt = await window.pi.gitWorktreeList(cwd);
        setWorktrees(wt.worktrees || []);
      } else {
        const err = r.error || '';
        showToast(
          err === 'invalid branch name'
            ? t.gitWorktreeInvalidBranch
            : err === 'invalid worktree root'
              ? t.gitWorktreeInvalidRoot
              : t.gitWorktreeCreateFailed(err || 'unknown'),
          { variant: 'error' }
        );
      }
    } catch (e: any) {
      showToast(t.gitWorktreeCreateFailed(String(e?.message || e)), { variant: 'error' });
    } finally {
      setWorktreeBusy(null);
    }
  };

  const openWorktree = async (wtPath: string) => {
    if (worktreeBusy) return;
    if (!(await confirmStopRunning(t.stopRunningActionCwd))) return;
    setWorktreeBusy('open');
    try {
      await transitionSession(() => window.pi.setCwd(wtPath));
      setOpen(false);
      onBranchChanged?.();
    } catch (e: any) {
      showToast(String(e?.message || e), { variant: 'error' });
    } finally {
      setWorktreeBusy(null);
    }
  };

  const removeWorktree = async (wtPath: string) => {
    if (worktreeBusy) return;
    let ask = true;
    try {
      const cfg = await window.pi.worktree.getConfig();
      if (cfg && cfg.askBeforeDelete === false) ask = false;
    } catch {
      // 读配置失败保持默认（询问）
    }
    if (ask && !window.confirm(t.gitWorktreeRemoveConfirm(wtPath))) return;
    setWorktreeBusy('remove');
    try {
      let r = await window.pi.gitWorktreeRemove(wtPath, cwd, false);
      if (!r.ok && /modified|untracked|dirty/i.test(r.error || '')) {
        if (window.confirm(t.worktreeRemoveDirtyConfirm(wtPath))) {
          r = await window.pi.gitWorktreeRemove(wtPath, cwd, true);
        }
      }
      if (r.ok) {
        showToast(t.gitWorktreeRemoved, { variant: 'success' });
        const wt = await window.pi.gitWorktreeList(cwd);
        setWorktrees(wt.worktrees || []);
      } else if (r.error) {
        showToast(t.gitWorktreeRemoveFailed(r.error), { variant: 'error' });
      }
    } catch (e: any) {
      showToast(t.gitWorktreeRemoveFailed(String(e?.message || e)), { variant: 'error' });
    } finally {
      setWorktreeBusy(null);
    }
  };

  const label = !status
    ? ''
    : !status.installed
      ? t.gitNotInstalled
      : !status.isRepo
        ? t.gitNoRepo
        : status.currentBranch || t.gitNoBranch;

  const disabled = !status || !status.installed || !status.isRepo;
  // 只在「装了 git 但当前项目不是仓库」时露出新建按钮
  const canInit = !!status && status.installed && !status.isRepo && !isHomeDir;

  const initRepo = async () => {
    if (initing || !canInit) return;
    setIniting(true);
    try {
      const r = await window.pi.gitInit(cwd);
      if (r.ok) {
        showToast(t.gitInitSuccess, { variant: 'success' });
        // 通知其他实例（状态栏/聊天区另一处按钮）重新探测，本实例的 effect 也会刷新
        usePiStore.getState().bumpGitBranchVersion();
        await loadStatus();
        onBranchChanged?.();
      } else {
        showToast(
          r.error === 'git-not-installed'
            ? t.gitNotInstalled
            : t.gitInitFailed(r.error || 'unknown error'),
          { variant: 'error' }
        );
      }
    } catch (e: any) {
      showToast(t.gitInitFailed(String(e?.message || e)), { variant: 'error' });
    } finally {
      setIniting(false);
    }
  };

  return (
    <div ref={rootRef} className="relative flex items-center">
      <button
        onClick={openList}
        disabled={disabled}
        className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition-colors ${
          disabled
            ? 'cursor-default text-od-text-dim/60'
            : 'text-od-green hover:bg-od-bg-hover hover:text-od-text-bright'
        }`}
        title={
          !status
            ? ''
            : !status.installed
              ? t.gitNotInstalled
              : !status.isRepo
                ? t.gitNoRepo
                : t.gitSwitchHint
        }
      >
        <Icon name="branch" className="w-3" />
        <span className="max-w-[160px] truncate">{label}</span>
      </button>

      {/* 非 Git 仓库：右侧一键初始化仓库（文字按钮，不用 + 图标） */}
      {canInit && (
        <button
          onClick={initRepo}
          disabled={initing}
          className="ml-0.5 flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-xs text-od-text-dim transition-colors hover:bg-od-bg-hover hover:text-od-text-bright active:bg-od-border disabled:cursor-default disabled:opacity-60"
          title={t.gitInitHint}
          aria-label={t.gitInitRepo}
        >
          {initing && <Icon name="spinner" spin className="w-3" />}
          <span>{t.gitInitRepo}</span>
        </button>
      )}

      {/* 分支列表下拉 */}
      {open && (
        <div className="absolute bottom-full left-0 z-40 mb-1.5 max-h-64 w-56 overflow-y-auto rounded-lg border border-od-border-light bg-od-bg-alt py-1 shadow-xl">
          <div className="px-3 py-1 text-xs font-semibold uppercase tracking-wider text-od-text-dim">
            {t.gitBranchList}
          </div>
          {loadingList ? (
            <div className="flex items-center gap-1.5 px-3 py-2 text-xs text-od-text-dim">
              <Icon name="spinner" spin className="w-3" />
              {t.loading}
            </div>
          ) : (
            branches.map((b) => (
              <button
                key={b.name}
                onClick={() => switchBranch(b.name)}
                disabled={!!switching}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-od-bg-hover disabled:opacity-50 ${
                  b.current ? 'text-od-green' : 'text-od-text'
                }`}
              >
                <Icon name="branch" className="w-3 shrink-0 opacity-70" />
                <span className="min-w-0 flex-1 truncate font-mono">{b.name}</span>
                {b.current ? (
                  <Icon name="check" className="w-3 shrink-0" />
                ) : switching === b.name ? (
                  <Icon name="spinner" spin className="w-3 shrink-0" />
                ) : null}
              </button>
            ))
          )}
          {!loadingList && branches.length === 0 && (
            <div className="px-3 py-2 text-xs text-od-text-dim">{t.gitNoBranch}</div>
          )}
          {error && (
            <div className="border-t border-od-border px-3 py-1.5 text-xs text-od-red">{error}</div>
          )}
          <div className="mt-1 border-t border-od-border px-3 py-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-od-text-dim">
                {t.gitWorktreeSection}
              </span>
              <button
                type="button"
                onClick={() => setWorktreeInputOpen((v) => !v)}
                className="flex items-center gap-1 rounded px-1 py-0.5 text-xs text-od-text-dim transition-colors hover:bg-od-bg-hover hover:text-od-text-bright"
              >
                <Icon name="plus" className="w-3" />
                {t.gitWorktreeNew}
              </button>
            </div>
            {worktreeInputOpen && (
              <div className="mt-1.5 flex items-center gap-1">
                <input
                  value={worktreeBranch}
                  onChange={(e) => setWorktreeBranch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void createWorktree();
                    if (e.key === 'Escape') setWorktreeInputOpen(false);
                  }}
                  placeholder={t.gitWorktreeBranchPlaceholder}
                  className="min-w-0 flex-1 rounded border border-od-border bg-od-bg px-1.5 py-0.5 text-xs text-od-text placeholder:text-od-text-dim focus:border-od-accent focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void createWorktree()}
                  disabled={!worktreeBranch.trim() || !!worktreeBusy}
                  className="shrink-0 rounded bg-od-accent px-1.5 py-0.5 text-xs text-od-bg hover:bg-od-accent/80 disabled:opacity-50"
                >
                  {t.gitWorktreeCreate}
                </button>
              </div>
            )}
            <div className="mt-1.5 space-y-0.5">
              {worktrees.map((wt) => (
                <div
                  key={wt.path}
                  className="group flex items-center gap-1 rounded px-1 py-0.5 text-xs hover:bg-od-bg-hover"
                >
                  <Icon name="branch" className="w-3 shrink-0 text-od-text-dim" />
                  <span className="min-w-0 flex-1 truncate font-mono" title={wt.path}>
                    {wt.branch || wt.head.slice(0, 8) || '—'}
                    {wt.isMain && <span className="ml-1 text-od-text-dim">(main)</span>}
                  </span>
                  <button
                    type="button"
                    onClick={() => void openWorktree(wt.path)}
                    disabled={!!worktreeBusy}
                    title={t.gitWorktreeOpen}
                    className="shrink-0 rounded px-1 text-od-text-dim opacity-0 transition-colors hover:bg-od-bg-hover hover:text-od-accent group-hover:opacity-100 disabled:opacity-50"
                  >
                    <Icon name="folder" className="w-3" />
                  </button>
                  {!wt.isMain && (
                    <button
                      type="button"
                      onClick={() => void removeWorktree(wt.path)}
                      disabled={!!worktreeBusy}
                      title={t.gitWorktreeRemove}
                      className="shrink-0 rounded px-1 text-od-text-dim opacity-0 transition-colors hover:bg-od-bg-hover hover:text-od-red group-hover:opacity-100 disabled:opacity-50"
                    >
                      <Icon name="delete" className="w-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
