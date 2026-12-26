import { useCallback, useEffect, useState } from 'react';
import Icon from '../common/Icon';
import Switch from '../common/Switch';
import { t } from '../../i18n/zh';
import { usePiStore } from '../../store/pi-store';
import type { ManagedWorktree, WorktreeConfig } from '../../types/pi';

/**
 * 设置页「工作树」tab：工作树根目录 / 创建前 fetch / 删除前确认 + 受管工作树列表。
 * 配置落 `~/.pi-desktop/worktree.json`，主进程在创建/删除时每次现读 → 改动即时生效。
 */
export default function WorktreeTab() {
  const showToast = usePiStore((state) => state.showToast);
  const [config, setConfig] = useState<WorktreeConfig | null>(null);
  const [rootInput, setRootInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [managed, setManaged] = useState<ManagedWorktree[] | null>(null);
  const [loadingManaged, setLoadingManaged] = useState(false);
  const [removingPath, setRemovingPath] = useState<string | null>(null);

  const loadManaged = useCallback(async () => {
    setLoadingManaged(true);
    try {
      const list = await window.pi?.worktree.listManaged();
      setManaged(Array.isArray(list) ? list : []);
    } catch (e: any) {
      setManaged([]);
      showToast(t.worktreeManagedLoadFailed(String(e?.message || e)), { variant: 'error' });
    } finally {
      setLoadingManaged(false);
    }
  }, [showToast]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const cfg = await window.pi?.worktree.getConfig();
        if (cancelled || !cfg) return;
        setConfig(cfg);
        setRootInput(cfg.root);
      } catch {
        // 读配置失败：保持加载态
      }
    })();
    void loadManaged();
    return () => {
      cancelled = true;
    };
  }, [loadManaged]);

  const save = async (patch: Partial<WorktreeConfig>): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    try {
      const res = await window.pi?.worktree.setConfig(patch);
      if (!res || !res.ok) throw new Error(res?.error || t.worktreeSaveFailed);
      if (res.config) {
        setConfig(res.config);
        if ('root' in patch) setRootInput(res.config.root);
      }
      showToast(t.worktreeSaved, { variant: 'success' });
      return true;
    } catch (e: any) {
      showToast(e?.message || t.worktreeSaveFailed, { variant: 'error' });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const commitRoot = async () => {
    if (!config) return;
    const next = rootInput.trim();
    if (next === config.root) return;
    await save({ root: next });
  };

  const removeManaged = async (entry: ManagedWorktree) => {
    if (removingPath) return;
    if (config?.askBeforeDelete !== false) {
      if (!window.confirm(t.gitWorktreeRemoveConfirm(entry.path))) return;
    }
    setRemovingPath(entry.path);
    try {
      let r = await window.pi.gitWorktreeRemove(entry.path, entry.repoRoot, false);
      if (!r.ok && /modified|untracked|dirty/i.test(r.error || '')) {
        if (!window.confirm(t.worktreeRemoveDirtyConfirm(entry.path))) {
          if (r.error) showToast(r.error, { variant: 'error' });
          return;
        }
        r = await window.pi.gitWorktreeRemove(entry.path, entry.repoRoot, true);
      }
      if (r.ok) {
        showToast(t.gitWorktreeRemoved, { variant: 'success' });
        await loadManaged();
      } else {
        showToast(t.gitWorktreeRemoveFailed(r.error || ''), { variant: 'error' });
      }
    } catch (e: any) {
      showToast(t.gitWorktreeRemoveFailed(String(e?.message || e)), { variant: 'error' });
    } finally {
      setRemovingPath(null);
    }
  };

  return (
    <div className="space-y-5" data-worktree-tab>
      <div>
        <h2 className="text-xl font-semibold text-od-text-bright">{t.tabWorktree}</h2>
        <p className="mt-1.5 text-xs text-od-text-dim">{t.worktreeDesc}</p>
      </div>

      <div>
        <div className="mb-2">
          <h3 className="text-xs font-semibold text-od-text">{t.worktreeCreationSection}</h3>
        </div>
        {!config ? (
          <div className="flex items-center gap-1 rounded border border-od-border bg-od-bg-alt px-3 py-2 text-xs text-od-text-dim">
            <Icon name="spinner" spin className="h-3 w-3" />
            {t.loadingDots}
          </div>
        ) : (
          <div className="space-y-2 rounded border border-od-border bg-od-bg-alt px-3 py-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm text-od-text-bright">{t.worktreeRootLabel}</div>
                <div className="text-xs text-od-text-dim">{t.worktreeRootDesc}</div>
              </div>
              <input
                type="text"
                spellCheck={false}
                value={rootInput}
                placeholder={t.worktreeRootPlaceholder}
                onChange={(e) => setRootInput(e.target.value)}
                onBlur={() => void commitRoot()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
                aria-label={t.worktreeRootLabel}
                disabled={saving}
                className="w-72 max-w-[55%] shrink-0 rounded border border-od-border-light bg-od-bg-alt px-2 py-1 text-xs text-od-text-bright placeholder:text-od-text-dim"
              />
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-od-border pt-2">
              <div className="min-w-0">
                <div className="text-sm text-od-text-bright">{t.worktreeFetchLabel}</div>
                <div className="text-xs text-od-text-dim">{t.worktreeFetchDesc}</div>
              </div>
              <Switch
                checked={config.fetchBeforeCreate}
                onChange={(v) => void save({ fetchBeforeCreate: v })}
                ariaLabel={t.worktreeFetchLabel}
                disabled={saving}
              />
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-od-border pt-2">
              <div className="min-w-0">
                <div className="text-sm text-od-text-bright">{t.worktreeAskDeleteLabel}</div>
                <div className="text-xs text-od-text-dim">{t.worktreeAskDeleteDesc}</div>
              </div>
              <Switch
                checked={config.askBeforeDelete}
                onChange={(v) => void save({ askBeforeDelete: v })}
                ariaLabel={t.worktreeAskDeleteLabel}
                disabled={saving}
              />
            </div>
          </div>
        )}
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-od-text">{t.worktreeManagedSection}</h3>
            <div className="text-xs text-od-text-dim">{t.worktreeManagedDesc}</div>
          </div>
          <button
            type="button"
            onClick={() => void loadManaged()}
            disabled={loadingManaged}
            title={t.worktreeRefresh}
            aria-label={t.worktreeRefresh}
            className="shrink-0 rounded p-1.5 text-od-text-dim transition-colors hover:bg-od-bg-hover hover:text-od-text-bright disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon name="refresh" spin={loadingManaged} className="h-3 w-3" />
          </button>
        </div>
        <div className="rounded border border-od-border bg-od-bg-alt px-3 py-2.5">
          {managed === null ? (
            <div className="flex items-center gap-1 text-xs text-od-text-dim">
              <Icon name="spinner" spin className="h-3 w-3" />
              {t.worktreeManagedLoading}
            </div>
          ) : managed.length === 0 ? (
            <div className="text-xs text-od-text-dim">{t.worktreeManagedEmpty}</div>
          ) : (
            <div className="space-y-2">
              {managed.map((entry) => (
                <div
                  key={entry.path}
                  className="flex items-center justify-between gap-3 border-t border-od-border pt-2 first:border-t-0 first:pt-0"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-sm text-od-text-bright">
                      <Icon name="branch" className="h-3 w-3 shrink-0 text-od-text-dim" />
                      <span className="truncate">{entry.branch || t.worktreeNoBranch}</span>
                    </div>
                    <div className="truncate text-xs text-od-text-dim" title={entry.path}>
                      {entry.path}
                    </div>
                    <div className="truncate text-xs text-od-text-dim" title={entry.repoRoot}>
                      {entry.createdAt > 0
                        ? t.worktreeManagedMeta(entry.repoRoot, new Date(entry.createdAt).toLocaleString('zh-CN'))
                        : entry.repoRoot}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void removeManaged(entry)}
                    disabled={!!removingPath}
                    className="flex shrink-0 items-center gap-1 rounded border border-od-border-light px-2 py-1 text-xs text-od-text-bright hover:bg-od-bg-hover active:bg-od-border disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {removingPath === entry.path ? <Icon name="spinner" spin className="h-3 w-3" /> : null}
                    {t.gitWorktreeRemove}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
