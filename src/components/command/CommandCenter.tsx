import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { SessionInfo } from '@earendil-works/pi-coding-agent';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { usePiStore } from '../../store/pi-store';
import {
  buildSessionSearchIndex,
  searchSessionIndex,
  sessionSearchSnippet,
  type SearchSession
} from '../../utils/session-search';
import { SETTINGS_TABS, type SettingsTabKey } from '../settings/settings-nav';
import {
  COMMAND_KIND_ORDER,
  rankCommandItems,
  type CommandSearchItem
} from '../../lib/command-center';
import { runShortcutAction } from '../../lib/shortcut-commands';
import Icon from '../common/Icon';
import type { IconName } from '../common/icons';
import Kbd from '../common/Kbd';
import { t } from '../../i18n/zh';

interface CommandCenterProps {
  onClose: () => void;
  onSelectSession: (session: SessionInfo) => void;
}

interface ActionDef extends CommandSearchItem {
  kind: 'action' | 'settings' | 'command';
  icon: IconName;
  shortcut?: string;
  run: () => void;
}

interface FileItem extends CommandSearchItem {
  kind: 'file';
  path: string;
}

interface SessionItem extends CommandSearchItem {
  kind: 'session';
  entry: SearchSession;
  snippet: string;
}

type ResultItem =
  | (ActionDef & { group: 'actions' | 'settings' | 'commands' })
  | (SessionItem & { group: 'sessions' })
  | (FileItem & { group: 'files' });

const FILE_IGNORE = new Set(['node_modules', '.git', 'dist', 'dist-electron', 'build', '.next']);

const GROUP_LABEL: Record<'actions' | 'settings' | 'commands' | 'sessions' | 'files', string> = {
  actions: t.commandCenter.groupActions,
  settings: t.commandCenter.groupSettings,
  commands: t.commandCenter.groupCommands,
  sessions: t.commandCenter.groupSessions,
  files: t.commandCenter.groupFiles
};

function iconForKind(kind: CommandSearchItem['kind']): IconName {
  switch (kind) {
    case 'settings':
      return 'settings';
    case 'command':
      return 'terminal';
    case 'file':
      return 'file';
    case 'session':
      return 'comment';
    default:
      return 'bolt';
  }
}

export default function CommandCenter({ onClose, onSelectSession }: CommandCenterProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [files, setFiles] = useState<FileItem[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  const shortcuts = usePiStore((s) => s.shortcuts);
  const commands = usePiStore((s) => s.commands);
  const showToast = usePiStore((s) => s.showToast);

  // 打开时加载会话与项目文件索引（会话只扫描一次）
  useEffect(() => {
    let alive = true;
    window.pi.listSessions().then(
      (result) => {
        if (alive) setSessions(result.all || []);
      },
      () => {}
    );
    const cwd = usePiStore.getState().cwd;
    if (cwd) {
      const listFiles = window.pi.listFiles;
      const collected: FileItem[] = [];
      const walk = async (dir: string | undefined, depth: number) => {
        if (!alive || depth > 3 || collected.length >= 400) return;
        let entries: Array<{ name: string; path: string; isDirectory: boolean }> = [];
        try {
          entries = await listFiles(dir);
        } catch {
          return;
        }
        for (const entry of entries) {
          if (!alive || collected.length >= 400) return;
          if (entry.isDirectory) {
            if (FILE_IGNORE.has(entry.name)) continue;
            continue; // 只展示文件名搜索，不深挖目录避免 IPC 爆炸
          }
          collected.push({
            id: `file:${entry.path}`,
            kind: 'file',
            title: entry.name,
            subtitle: entry.path,
            path: entry.path
          });
        }
        // 浅层展开一级子目录，帮助找到 src/** 等常用文件
        if (depth < 2) {
          for (const entry of entries) {
            if (!entry.isDirectory || FILE_IGNORE.has(entry.name)) continue;
            await walk(entry.path, depth + 1);
            if (!alive) return;
          }
        }
      };
      walk(undefined, 0)
        .catch(() => {})
        .finally(() => {
          if (alive) setFiles([...collected]);
        });
    }
    return () => {
      alive = false;
    };
  }, []);

  const actionDefs = useMemo<ActionDef[]>(() => {
    const store = usePiStore.getState();
    const makeShortcut = (id: string) => {
      const binding = shortcuts[id];
      return binding
        ? binding.replace('Mod', window.pi?.platform === 'darwin' ? '⌘' : 'Ctrl')
        : undefined;
    };
    const shortcutAction = (
      id: Parameters<typeof runShortcutAction>[0],
      title: string,
      desc: string,
      icon: IconName
    ): ActionDef => ({
      id: `action:${id}`,
      kind: 'action',
      title,
      subtitle: desc,
      keywords: `${id} shortcut 快捷键`,
      icon,
      shortcut: makeShortcut(id),
      run: () => runShortcutAction(id)
    });
    const actions: ActionDef[] = [
      shortcutAction(
        'session.new',
        t.commandCenter.newSession,
        t.commandCenter.newSessionDesc,
        'plus'
      ),
      shortcutAction(
        'session.tree',
        t.commandCenter.sessionTree,
        t.commandCenter.sessionTreeDesc,
        'tree'
      ),
      shortcutAction(
        'view.sidebar',
        t.commandCenter.toggleSidebar,
        t.commandCenter.toggleSidebarDesc,
        'foldingPanel'
      ),
      shortcutAction(
        'view.workspace',
        t.commandCenter.toggleWorkspace,
        t.commandCenter.toggleWorkspaceDesc,
        'code'
      ),
      shortcutAction(
        'view.workspaceMax',
        t.commandCenter.maximizeWorkspace,
        t.commandCenter.maximizeWorkspaceDesc,
        'expand'
      ),
      shortcutAction(
        'view.terminal',
        t.commandCenter.toggleTerminal,
        t.commandCenter.toggleTerminalDesc,
        'terminal'
      ),
      shortcutAction(
        'view.todo',
        t.commandCenter.toggleTodo,
        t.commandCenter.toggleTodoDesc,
        'todo'
      ),
      shortcutAction(
        'view.theme',
        t.commandCenter.toggleTheme,
        t.commandCenter.toggleThemeDesc,
        'sun'
      ),
      shortcutAction(
        'chat.find',
        t.commandCenter.findInChat,
        t.commandCenter.findInChatDesc,
        'search'
      ),
      shortcutAction(
        'chat.focusInput',
        t.commandCenter.focusInput,
        t.commandCenter.focusInputDesc,
        'edit'
      ),
      shortcutAction(
        'view.settings',
        t.commandCenter.openSettings,
        t.commandCenter.openSettingsDesc,
        'settings'
      )
    ];
    const settings: ActionDef[] = SETTINGS_TABS.map((tab) => ({
      id: `settings:${tab.key}`,
      kind: 'settings',
      title: t.commandCenter.openSettingsTab(tab.label),
      subtitle: t.commandCenter.settingsTabSubtitle,
      keywords: `${tab.label} 设置`,
      icon: tab.icon,
      run: () => {
        store.setSettingsTab(tab.key as SettingsTabKey);
        store.setSettingsOpen(true);
      }
    }));
    const cmds: ActionDef[] = commands.map((cmd) => ({
      id: `command:${cmd.name}`,
      kind: 'command',
      title: `/${cmd.name}`,
      subtitle: cmd.description || cmd.source,
      keywords: `sku 命令 command ${cmd.source}`,
      icon: 'terminal',
      run: () => {
        store.setPendingChatInput(`/${cmd.name} `);
        setTimeout(() => document.getElementById('pi-chat-input')?.focus(), 0);
      }
    }));
    return [...actions, ...settings, ...cmds];
  }, [shortcuts, commands]);

  const sessionIndex = useMemo(() => buildSessionSearchIndex(sessions), [sessions]);

  const results = useMemo<ResultItem[]>(() => {
    const actionMatches = rankCommandItems(query, actionDefs, 30).map((item): ResultItem => {
      const group =
        item.kind === 'settings' ? 'settings' : item.kind === 'command' ? 'commands' : 'actions';
      return { ...(item as ActionDef), group };
    });
    const sessionMatches = searchSessionIndex(sessionIndex, query);
    const sessionLimit = query.trim() ? 12 : 6;
    const sessionItems: ResultItem[] = sessionMatches.sessions
      .slice(0, sessionLimit)
      .map((entry) => ({
        id: `session:${entry.session.path}`,
        kind: 'session',
        title: entry.title,
        subtitle: entry.projectName,
        group: 'sessions',
        entry,
        snippet: sessionSearchSnippet(entry, query)
      }));
    const fileMatches = rankCommandItems(query, files, query.trim() ? 12 : 0).map(
      (item): ResultItem => ({ ...(item as FileItem), group: 'files' })
    );

    // 空查询：按分组顺序展示常用动作 + 最近会话；有查询时按分组汇总排序
    const buckets: Record<
      'actions' | 'settings' | 'commands' | 'files' | 'sessions',
      ResultItem[]
    > = {
      actions: [],
      settings: [],
      commands: [],
      files: [],
      sessions: []
    };
    for (const item of actionMatches) {
      if (item.kind === 'settings') buckets.settings.push(item);
      else if (item.kind === 'command') buckets.commands.push(item);
      else buckets.actions.push(item);
    }
    buckets.files = fileMatches;
    buckets.sessions = sessionItems;
    // 空查询：常用动作 + 最近会话，再补设置与斜杠命令（避免固定前 24 项被动作/设置占满看不到会话）
    if (!query.trim()) {
      return [
        ...buckets.actions.slice(0, 8),
        ...buckets.sessions.slice(0, 6),
        ...buckets.settings.slice(0, 6),
        ...buckets.commands.slice(0, 6)
      ];
    }
    const ordered: ResultItem[] = [];
    for (const kind of COMMAND_KIND_ORDER) {
      if (kind === 'action') ordered.push(...buckets.actions);
      else if (kind === 'settings') ordered.push(...buckets.settings);
      else if (kind === 'command') ordered.push(...buckets.commands);
      else if (kind === 'file') ordered.push(...buckets.files);
      else ordered.push(...buckets.sessions);
    }
    return ordered;
  }, [query, actionDefs, sessionIndex, files]);

  const selectedIndex = Math.min(activeIndex, Math.max(0, results.length - 1));

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, results.length]);

  const execute = (item: ResultItem) => {
    onClose();
    if (item.group === 'sessions') {
      onSelectSession(item.entry.session);
      return;
    }
    if (item.group === 'files') {
      const store = usePiStore.getState();
      store.setPendingFile({ path: item.path, mode: 'file' });
      store.setRightPanelOpen(true);
      return;
    }
    try {
      item.run();
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), { variant: 'error' });
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!results.length) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((current) => {
        const base = Math.min(current, results.length - 1);
        return (base + delta + results.length) % results.length;
      });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (results[selectedIndex]) execute(results[selectedIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  let lastGroup: ResultItem['group'] | null = null;
  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className="fixed inset-0 z-[100] flex flex-col items-center bg-black/45 px-6 pb-6"
      style={{ paddingTop: 'max(54px, 10vh)', WebkitAppRegion: 'no-drag' } as CSSProperties}
    >
      <Modal className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-od-border-light bg-od-bg-alt shadow-2xl">
        <Dialog
          aria-label={t.commandCenter.title}
          className="flex max-h-[40rem] min-h-0 flex-col outline-none"
        >
          <div className="flex shrink-0 items-center gap-3 border-b border-od-border px-5 py-4">
            <Icon name="bolt" className="w-4 shrink-0 text-od-accent" />
            <input
              ref={inputRef}
              autoFocus
              role="combobox"
              aria-label={t.commandCenter.title}
              aria-autocomplete="list"
              aria-expanded="true"
              aria-controls="command-center-list"
              aria-activedescendant={
                results[selectedIndex] ? `command-center-${selectedIndex}` : undefined
              }
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder={t.commandCenter.placeholder}
              className="min-w-0 flex-1 bg-transparent text-base text-od-text-bright outline-none placeholder:text-od-text-dim focus:shadow-none"
            />
            <button
              type="button"
              onClick={onClose}
              aria-label={t.sessionSearch.close}
              title={t.sessionSearch.close}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-od-text-dim hover:bg-od-bg-hover hover:text-od-text-bright"
            >
              <Icon name="close" className="w-3" />
            </button>
          </div>
          <div
            id="command-center-list"
            role="listbox"
            aria-label={t.commandCenter.results}
            className="min-h-0 overflow-y-auto overscroll-contain p-2"
          >
            {results.length === 0 && (
              <div className="px-4 py-12 text-center text-sm text-od-text-dim">
                {t.commandCenter.noResults}
              </div>
            )}
            {results.map((item, index) => {
              const showGroup = item.group !== lastGroup;
              lastGroup = item.group;
              const active = index === selectedIndex;
              return (
                <div key={item.id}>
                  {showGroup && (
                    <div className="px-3 pb-1 pt-3 text-xs text-od-text-dim">
                      {GROUP_LABEL[item.group]}
                    </div>
                  )}
                  <button
                    id={`command-center-${index}`}
                    ref={active ? activeRef : undefined}
                    type="button"
                    role="option"
                    aria-selected={active}
                    tabIndex={-1}
                    onMouseEnter={() => setActiveIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => execute(item)}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors ${
                      active
                        ? 'bg-od-bg-hover text-od-text-bright'
                        : 'text-od-text hover:bg-od-bg-hover'
                    }`}
                  >
                    <span className="flex w-4 shrink-0 items-center justify-center">
                      <Icon
                        name={'icon' in item ? item.icon : iconForKind(item.kind)}
                        className="w-3 text-od-text-dim"
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">{item.title}</span>
                        {'shortcut' in item && item.shortcut && (
                          <Kbd aria-hidden="true">{item.shortcut}</Kbd>
                        )}
                      </span>
                      {'subtitle' in item && item.subtitle && (
                        <span className="mt-0.5 block truncate text-xs text-od-text-dim">
                          {item.subtitle}
                        </span>
                      )}
                      {'snippet' in item && item.snippet && (
                        <span className="mt-0.5 block truncate text-xs text-od-text-dim">
                          {item.snippet}
                        </span>
                      )}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center justify-between gap-4 border-t border-od-border px-5 py-2.5 text-xs text-od-text-dim">
            <span>{t.commandCenter.keyboardHint}</span>
            <span>{t.commandCenter.closeHint}</span>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
