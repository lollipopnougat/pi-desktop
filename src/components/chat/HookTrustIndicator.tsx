import { useCallback, useEffect, useState } from 'react';
import Icon from '../common/Icon';
import { usePiStore } from '../../store/pi-store';
import { t } from '../../i18n/zh';
import type { WorkspaceHooksInfo } from '../../types/pi';

/**
 * 输入框左侧的「项目钩子信任」指示器：
 * - 当前工作区存在未信任/内容变更/不可信任的已启用项目钩子，或收到未信任钩子命中通知时显示
 * - 命中未信任钩子时由主进程推送 pi:hookUntrusted → 显示未读圆点（切会话/加载时也会从
 *   getWorkspaceHooks 的 unreadCount 恢复）
 * - 点击：清空未读并打开 设置 → 生命周期钩子（逐条信任入口）
 */
export default function HookTrustIndicator() {
  const cwd = usePiStore((s) => s.cwd);
  const setSettingsOpen = usePiStore((s) => s.setSettingsOpen);
  const setSettingsTab = usePiStore((s) => s.setSettingsTab);
  const [info, setInfo] = useState<WorkspaceHooksInfo | null>(null);
  const [unread, setUnread] = useState(0);

  const refresh = useCallback(async () => {
    if (!cwd) {
      setInfo(null);
      setUnread(0);
      return;
    }
    try {
      const res = await window.pi.getWorkspaceHooks(cwd);
      if (res && 'hooks' in res) {
        setInfo(res);
        setUnread(res.unreadCount || 0);
      }
    } catch {
      // 忽略：指示器不应影响输入框
    }
  }, [cwd]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const offNotice = window.pi.onHookUntrusted(() => {
      // 只有焦点会话的 cwd 匹配时主进程才会推送；直接刷新恢复准确计数
      refresh();
    });
    const onTrustChanged = () => refresh();
    window.addEventListener('pi:hook-trust-changed', onTrustChanged);
    window.addEventListener('focus', onTrustChanged);
    return () => {
      offNotice?.();
      window.removeEventListener('pi:hook-trust-changed', onTrustChanged);
      window.removeEventListener('focus', onTrustChanged);
    };
  }, [refresh]);

  if (!cwd || !info) return null;
  const untrustedCount = info.hooks.filter(
    (s) => s.hook.enabled && s.trustState !== 'trusted'
  ).length;
  if (untrustedCount === 0 && unread === 0 && !info.storeError) return null;

  const title =
    unread > 0
      ? `${t.hooks.hookBadgeUnread(unread)} · ${t.hooks.hookBadgeGoSettings}`
      : `${t.hooks.hookBadgeUntrusted(untrustedCount)} · ${t.hooks.hookBadgeGoSettings}`;

  return (
    <button
      onClick={async () => {
        if (cwd && unread > 0) {
          try {
            await window.pi.markHookNoticesRead(cwd);
          } catch {}
          setUnread(0);
        }
        setSettingsTab('hooks');
        setSettingsOpen(true);
      }}
      className="relative flex h-7 w-7 items-center justify-center rounded-lg text-od-text-dim transition-colors hover:bg-od-bg-hover hover:text-od-text-bright"
      title={title}
      aria-label={title}
    >
      <Icon name="hook" className={untrustedCount > 0 ? 'text-od-yellow' : undefined} />
      {unread > 0 && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-od-red" />}
    </button>
  );
}
