import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import Icon from '../common/Icon';
import { t } from '../../i18n/zh';

interface ChatFindBarProps {
  /** 滚动容器（含消息文本） */
  containerRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
}

interface DomHighlight {
  ranges: Range[];
  active: Range | null;
}

function supportsHighlights(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';
}

function clearHighlights() {
  if (!supportsHighlights()) return;
  try {
    CSS.highlights.delete('chat-find');
    CSS.highlights.delete('chat-find-current');
  } catch {
    /* ignore */
  }
}

/** 收集消息区域中可匹配的文本节点，跳过查找栏/脚本/输入框等 UI 节点 */
function collectTextNodes(root: HTMLElement): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('[data-chat-find-ui],script,style,textarea,input,select')) {
        return NodeFilter.FILTER_REJECT;
      }
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

function buildMatches(root: HTMLElement, query: string): Range[] {
  const needle = query.trim();
  if (!needle) return [];
  const lowerNeedle = needle.toLowerCase();
  const ranges: Range[] = [];
  const maxMatches = 500;
  for (const text of collectTextNodes(root)) {
    const value = text.nodeValue ?? '';
    const lower = value.toLowerCase();
    let from = 0;
    while (ranges.length < maxMatches) {
      const index = lower.indexOf(lowerNeedle, from);
      if (index < 0) break;
      try {
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + needle.length);
        ranges.push(range);
      } catch {
        /* ignore malformed range */
      }
      from = index + Math.max(1, needle.length);
    }
    if (ranges.length >= maxMatches) break;
  }
  return ranges;
}

function applyHighlights(ranges: Range[], activeIndex: number) {
  if (!supportsHighlights()) return;
  try {
    CSS.highlights.set('chat-find', new Highlight(...ranges));
    const active = ranges[activeIndex];
    if (active) CSS.highlights.set('chat-find-current', new Highlight(active));
    else CSS.highlights.delete('chat-find-current');
  } catch {
    /* ignore */
  }
}

/**
 * 对话内查找栏：在 ChatStream 滚动容器内按纯文本节点匹配，用 CSS Custom Highlight API
 * 高亮全部命中并把当前命中滚动到视野中心；不修改消息 DOM，流式期间也可安全使用。
 */
export default function ChatFindBar({ containerRef, onClose }: ChatFindBarProps) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [count, setCount] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const rangesRef = useRef<Range[]>([]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const rebuild = useCallback(() => {
    const root = containerRef.current;
    if (!root) {
      rangesRef.current = [];
      setCount(0);
      clearHighlights();
      return;
    }
    const ranges = buildMatches(root, query);
    rangesRef.current = ranges;
    setCount(ranges.length);
    setIndex((current) => (ranges.length ? Math.min(current, ranges.length - 1) : 0));
  }, [containerRef, query]);

  // 查询变化或容器内容变化（消息更新/流式）时重建匹配
  useEffect(() => {
    rebuild();
    const root = containerRef.current;
    if (!root) return;
    let timer: number | null = null;
    const observer = new MutationObserver(() => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        rebuild();
      }, 180);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (timer !== null) window.clearTimeout(timer);
      clearHighlights();
    };
  }, [rebuild, containerRef]);

  const scrollToActive = useCallback(
    (nextIndex: number) => {
      const range = rangesRef.current[nextIndex];
      if (!range) return;
      const container = containerRef.current;
      const el = range.startContainer.parentElement;
      if (!container || !el) return;
      const rect = range.getBoundingClientRect();
      const box = container.getBoundingClientRect();
      if (rect.top < box.top + 24 || rect.bottom > box.bottom - 24) {
        const target =
          container.scrollTop +
          (rect.top - box.top) -
          box.height / 2 +
          Math.min(rect.height, 24) / 2;
        container.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
      }
    },
    [containerRef]
  );

  // 高亮 + 自动把当前命中滚进视野（查询/当前项变化时立即定位第一条）
  useEffect(() => {
    const ranges = rangesRef.current;
    applyHighlights(ranges, index);
    if (query.trim() && ranges.length > 0) scrollToActive(index);
  }, [index, count, query, scrollToActive]);

  const move = (delta: number) => {
    const total = rangesRef.current.length;
    if (!total) return;
    const next = (index + delta + total) % total;
    setIndex(next);
    scrollToActive(next);
  };

  return (
    <div
      data-chat-find-ui
      className="absolute right-4 top-3 z-40 flex items-center gap-1 rounded-xl border border-od-border-light bg-od-bg-alt px-2 py-1.5 shadow-lg"
    >
      <Icon name="search" className="w-3 shrink-0 text-od-text-dim" />
      <input
        ref={inputRef}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            move(event.shiftKey ? -1 : 1);
          }
        }}
        placeholder={t.chatFind.placeholder}
        aria-label={t.chatFind.placeholder}
        className="w-44 bg-transparent text-xs text-od-text-bright outline-none placeholder:text-od-text-dim focus:shadow-none"
      />
      <span className="min-w-[3rem] shrink-0 text-center text-xs tabular-nums text-od-text-dim">
        {query.trim()
          ? count > 0
            ? t.chatFind.count(Math.min(index, count - 1) + 1, count)
            : t.chatFind.noResults
          : ''}
      </span>
      <button
        type="button"
        onClick={() => move(-1)}
        disabled={count === 0}
        title={t.chatFind.prev}
        aria-label={t.chatFind.prev}
        className="flex h-6 w-6 items-center justify-center rounded text-od-text-dim hover:bg-od-bg-hover hover:text-od-text-bright disabled:opacity-40"
      >
        <Icon name="chevronUp" className="w-3" />
      </button>
      <button
        type="button"
        onClick={() => move(1)}
        disabled={count === 0}
        title={t.chatFind.next}
        aria-label={t.chatFind.next}
        className="flex h-6 w-6 items-center justify-center rounded text-od-text-dim hover:bg-od-bg-hover hover:text-od-text-bright disabled:opacity-40"
      >
        <Icon name="chevronDown" className="w-3" />
      </button>
      <button
        type="button"
        onClick={onClose}
        title={t.chatFind.close}
        aria-label={t.chatFind.close}
        className="flex h-6 w-6 items-center justify-center rounded text-od-text-dim hover:bg-od-bg-hover hover:text-od-text-bright"
      >
        <Icon name="close" className="w-3" />
      </button>
    </div>
  );
}

export type { DomHighlight };
