/**
 * Mention 下拉列表子组件：纯展示 + 点击选中。
 * 状态与键盘导航在 useMention hook 里。
 */
import Icon from '../common/Icon';
import { t } from '../../i18n/zh';
import type { MentionItem } from '../../types/shared';
import type { MentionType } from '../../hooks/useMention';

interface MentionDropdownProps {
  active: boolean;
  items: MentionItem[];
  index: number;
  type: MentionType | null;
  query?: string;
  listRef: React.RefObject<HTMLDivElement>;
  onSelect: (item: MentionItem) => void;
}

function groupLabel(type: MentionType | null): string | null {
  if (type === 'file') return t.mentionGroupFiles;
  if (type === 'skill') return t.mentionGroupSkills;
  if (type === 'command') return t.mentionGroupCommands;
  return null;
}

function highlightMatch(textValue: string, query: string | undefined) {
  if (!query) return textValue;
  const lowerText = textValue.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const idx = lowerText.indexOf(lowerQuery);
  if (idx < 0) return textValue;
  return (
    <>
      {textValue.slice(0, idx)}
      <mark className="rounded-sm bg-od-accent/30 px-0 text-od-text-bright">
        {textValue.slice(idx, idx + query.length)}
      </mark>
      {textValue.slice(idx + query.length)}
    </>
  );
}

export default function MentionDropdown({
  active,
  items,
  index,
  type,
  query,
  listRef,
  onSelect
}: MentionDropdownProps) {
  if (!active) return null;
  const group = groupLabel(type);
  return (
    <div
      ref={listRef}
      className="absolute bottom-full left-2 mb-1 w-128 max-w-[90vw] rounded-lg border border-od-border-light bg-od-bg-alt shadow-xl z-20 max-h-48 overflow-y-auto"
    >
      {group && (
        <div className="sticky top-0 z-10 border-b border-od-border-light bg-od-bg-alt px-3 py-1 text-[0.7rem] font-medium text-od-text-dim">
          {group}
        </div>
      )}
      {items.length === 0 ? (
        <div className="px-3 py-1.5 text-xs text-od-text-dim">{t.mentionNoItems}</div>
      ) : (
        items.map((item, i) => (
          <button
            key={item.value}
            data-mention-index={i}
            onClick={() => onSelect(item)}
            className={`flex w-full flex-col px-3 py-1.5 text-left text-xs ${
              i === index ? 'bg-od-accent/20' : 'hover:bg-od-bg-hover'
            }`}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Icon
                name={item.isDirectory ? 'folder' : 'file'}
                className="w-3 shrink-0 text-od-text-dim"
              />
              <span className="truncate text-od-text-bright">
                {highlightMatch(item.label, query)}
              </span>
              {i === index && (
                <Icon name="chevronRight" className="ml-auto w-2.5 shrink-0 text-od-accent" />
              )}
            </span>
            {item.detail && (
              <span className="truncate pl-[1.1rem] text-od-text-dim">
                {highlightMatch(item.detail, query)}
              </span>
            )}
          </button>
        ))
      )}
    </div>
  );
}
