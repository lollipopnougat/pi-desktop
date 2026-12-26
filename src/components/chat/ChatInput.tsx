import { useRef, useState, useCallback, useEffect, useMemo } from 'react';
import { usePiStore, type AgentMode, type PermissionPolicy } from '../../store/pi-store';
import { useShallow } from 'zustand/react/shallow';
import ModelSelector from './ModelSelector';
import ContextIndicator from './ContextIndicator';
import HookTrustIndicator from './HookTrustIndicator';
import AskUserPanel from './AskUserPanel';
import PermissionApprovalPanel from './PermissionApprovalPanel';
import PlanReviewPanel from '../plan/PlanReviewPanel';
import MentionDropdown from './MentionDropdown';
import QueueChips from './QueueChips';
import ElementAnnotationCards from './ElementAnnotationCards';
import QuoteAnnotationCards from './QuoteAnnotationCards';
import CodeCommentCards from './CodeCommentCards';
import { annotationImages, withAnnotationPrompt } from '../../lib/element-annotations';
import { withQuotePrompt } from '../../lib/quote-annotations';
import { codeCommentsMissingText, withCodeCommentsPrompt } from '../../lib/code-comments';
import Icon from '../common/Icon';
import GitBranchButton from '../GitBranchButton';
import GoalBar from '../goal/GoalBar';
import { useMention } from '../../hooks/useMention';
import { transitionSession } from '../../hooks/loadSession';
import { confirmStopRunning } from '../../lib/stopRunningConfirm';
import { CHAT_INPUT_DOM_ID } from '../../lib/app-commands';
import { t } from '../../i18n/zh';

const MAX_INPUT_HISTORY = 50;
const LONG_TEXT_THRESHOLD = 500;
const inputHistoryBySession = new Map<string, string[]>();

function getInputHistory(sessionId: string | null): string[] {
  const key = sessionId ?? '__default__';
  let list = inputHistoryBySession.get(key);
  if (!list) {
    list = [];
    inputHistoryBySession.set(key, list);
  }
  return list;
}

function recordInputHistory(sessionId: string | null, value: string) {
  const trimmed = value.trim();
  if (!trimmed) return;
  const list = getInputHistory(sessionId);
  if (list[list.length - 1] === trimmed) return;
  list.push(trimmed);
  if (list.length > MAX_INPUT_HISTORY) list.shift();
  void window.pi
    .setComposerState(sessionId ?? '__default__', { history: [...list] })
    .catch(() => {});
}

function isSessionReady(): boolean {
  const state = usePiStore.getState();
  return !state.isSessionLoading && state.sessionRevision !== null;
}

/** 项目路径比较：忽略结尾斜杠；Windows 下路径大小写不敏感 */
function sameProject(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const strip = (p: string) => p.replace(/[/\\]+$/, '');
  const left = strip(a);
  const right = strip(b);
  const platform = typeof window !== 'undefined' ? window.pi?.platform : undefined;
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export default function ChatInput() {
  const [text, setText] = useState('');
  const sessionId = usePiStore((s) => s.sessionId);
  const warnSameProjectBusy = usePiStore((s) => s.sameProjectBusyWarn);
  // 同一项目里已经有别的会话在跑时的“提醒-放行”状态：
  // busyKey 标识当前这一批在跑的其他会话；放行只对「本次会话访问」有效——
  // 切走再切回来（sessionId 变化）要重新提醒，见下面的渲染期重置。
  const busyKey = usePiStore((s) =>
    s.sessionSlots
      .filter(
        (slot) => slot.running && slot.sessionId !== s.sessionId && sameProject(slot.cwd, s.cwd)
      )
      .map((slot) => slot.key)
      .sort()
      .join(',')
  );
  const [acknowledgedBusyKey, setAcknowledgedBusyKey] = useState<string | null>(null);
  const [seenSessionId, setSeenSessionId] = useState(sessionId);
  // 渲染期同步重置（React 官方的「props/state 变化时调整 state」写法）：避免用 effect 多跑一轮
  if (seenSessionId !== sessionId) {
    setSeenSessionId(sessionId);
    setAcknowledgedBusyKey(null);
  }
  // useShallow：逐字段比较。过去全量订阅 store，流式期间每个 token 都会重渲染输入框，
  // 打字明显发涩（见 ChatInput 的 send 逻辑依赖的多个字段都是低频变化）。
  const {
    isStreaming,
    isSessionLoading,
    sessionRevision,
    queue,
    streamingSendMode,
    mode,
    setMode,
    askQuestions,
    goalSnapshot,
    availableModels,
    setRightPanelOpen,
    setPendingFile,
    pendingChatInput,
    setPendingChatInput,
    pendingEditUserMessage,
    planPendingProposal,
    quickReplies
  } = usePiStore(
    useShallow((s) => ({
      isStreaming: s.isStreaming,
      isSessionLoading: s.isSessionLoading,
      sessionRevision: s.sessionRevision,
      queue: s.queue,
      streamingSendMode: s.streamingSendMode,
      mode: s.mode,
      setMode: s.setMode,
      askQuestions: s.askQuestions,
      goalSnapshot: s.goalSnapshot,
      availableModels: s.availableModels,
      setRightPanelOpen: s.setRightPanelOpen,
      setPendingFile: s.setPendingFile,
      pendingChatInput: s.pendingChatInput,
      setPendingChatInput: s.setPendingChatInput,
      pendingEditUserMessage: s.pendingEditUserMessage,
      planPendingProposal: s.planPendingProposal,
      quickReplies: s.quickReplies
    }))
  );
  const hasMessages = usePiStore((s) => s.messages.length > 0);
  const commands = usePiStore((s) => s.commands);
  // 本会话空闲、但同项目已有其他会话在跑：先拦一道，用户点“仍然继续”才放行。
  // 本会话自己正在跑时不拦（那时输入框是用来引导/排队的，拦了反而妨碍）。
  const busyBlocked =
    warnSameProjectBusy && busyKey !== '' && !isStreaming && acknowledgedBusyKey !== busyKey;
  // 只标注、不写字也能发送：批注本身就是要发给模型的内容
  const hasAnnotations = usePiStore(
    (s) => s.elementAnnotations.length > 0 || s.quoteAnnotations.length > 0
  );
  // 批注必须写完才能发：只标了个元素/引用却没说想干什么，模型只能猜
  const codeComments = usePiStore((s) => s.codeComments);
  const blankAnnotationCount = usePiStore(
    (s) =>
      s.elementAnnotations.filter((item) => !item.comment.trim()).length +
      s.quoteAnnotations.filter((item) => !item.comment.trim()).length
  );
  const hasBlankCodeComment = useMemo(() => codeCommentsMissingText(codeComments), [codeComments]);
  const hasContent = hasAnnotations || codeComments.length > 0;
  const blankContentCount = blankAnnotationCount + (hasBlankCodeComment ? 1 : 0);
  const [modeOpen, setModeOpen] = useState(false);
  const [permOpen, setPermOpen] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [longTextAttachment, setLongTextAttachment] = useState<{ text: string } | null>(null);
  const [dragImageIndex, setDragImageIndex] = useState<number | null>(null);
  const [composerLoadedKey, setComposerLoadedKey] = useState<string | null>(null);
  const isComposingRef = useRef(false);
  const userEditedComposerRef = useRef(false);
  const historyIndexRef = useRef(-1);
  const historyDraftRef = useRef('');

  // 模式映射辅助（避免散落的 mode === 'plan' ? ... : ... 三元）
  const modeIcon = (m: AgentMode): 'bolt' | 'clipboardList' | 'target' =>
    m === 'plan' ? 'clipboardList' : m === 'goal' ? 'target' : 'bolt';
  const modeLabel = (m: AgentMode): string =>
    m === 'plan' ? t.modePlan : m === 'goal' ? t.modeGoal : t.modeStandard;
  const modeDesc = (m: AgentMode): string =>
    m === 'plan' ? t.modePlanDesc : m === 'goal' ? t.modeGoalDesc : t.modeStandardDesc;
  const modeColor = (m: AgentMode): string =>
    m === 'plan' ? 'text-od-purple' : m === 'goal' ? 'text-od-orange' : 'text-od-yellow';

  // 权限策略映射（与 mode 下拉同构）
  const permissionPolicy = usePiStore((s) => s.permissionPolicy);
  const setPermissionPolicy = usePiStore((s) => s.setPermissionPolicy);
  const permIcon = (
    p: PermissionPolicy
  ): 'hand' | 'shield' | 'unlock' | 'classifier' | 'reviewer' =>
    p === 'ask-all'
      ? 'hand'
      : p === 'auto-safe'
        ? 'shield'
        : p === 'classifier-auto'
          ? 'classifier'
          : p === 'reviewer-auto'
            ? 'reviewer'
            : 'unlock';
  const permLabel = (p: PermissionPolicy): string =>
    p === 'ask-all'
      ? t.permissionAskAll
      : p === 'auto-safe'
        ? t.permissionAutoSafe
        : p === 'classifier-auto'
          ? t.permissionClassifierAuto
          : p === 'reviewer-auto'
            ? t.permissionReviewerAuto
            : t.permissionAllowAll;
  const permDesc = (p: PermissionPolicy): string =>
    p === 'ask-all'
      ? t.permissionAskAllDesc
      : p === 'auto-safe'
        ? t.permissionAutoSafeDesc
        : p === 'classifier-auto'
          ? t.permissionClassifierAutoDesc
          : p === 'reviewer-auto'
            ? t.permissionReviewerAutoDesc
            : t.permissionAllowAllDesc;
  const permColor = (p: PermissionPolicy): string =>
    p === 'ask-all'
      ? 'text-od-orange'
      : p === 'auto-safe'
        ? 'text-od-accent'
        : p === 'classifier-auto'
          ? 'text-od-purple'
          : p === 'reviewer-auto'
            ? 'text-od-cyan'
            : // allow-all：全部放行等于没有防护，用危险色提示
              'text-od-red';

  // 统一处理模式切换（setMode 内部已处理 plan 工具裁剪）
  const applyMode = (m: AgentMode) => {
    setMode(m);
    if (m === 'plan') {
      // 进入 plan：与 goal 互斥，暂停当前 goal（不 clear，保留状态）
      if (goalSnapshot?.goal && goalSnapshot.goal.status === 'active') {
        window.pi.goal.pause();
      }
    } else if (m === 'goal') {
      // 进入 goal：不弹窗，输入框发送即创建目标
      // 若已有 active goal，恢复；否则等用户输入目标文本后发送创建
      if (goalSnapshot?.goal && goalSnapshot.goal.status !== 'complete') {
        window.pi.goal.resume();
      }
    }
    // standard：setMode 内部已恢复工具集，goal 不自动 clear，后台保留
  };
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // 面板宽度不足时进入紧凑模式（隐藏 token 用量文字）
  const [compact, setCompact] = useState(false);
  const [pendingImages, setPendingImages] = useState<
    Array<{ data: string; mediaType: string; name: string }>
  >([]);
  const [cwd, setCwd] = useState('');
  const storeCwd = usePiStore((s) => s.cwd);
  type EditStash = {
    text: string;
    images: Array<{ data: string; mediaType: string; name: string }>;
    longText: { text: string } | null;
  };
  const editingUserRef = useRef<{ timestamp: number; stash: EditStash } | null>(null);

  const endEditUserMessage = useCallback((restoreDraft: boolean) => {
    const editing = editingUserRef.current;
    editingUserRef.current = null;
    usePiStore.getState().setPendingEditUserMessage(null);
    if (!editing || !restoreDraft) return;
    setText(editing.stash.text);
    setPendingImages(editing.stash.images);
    setLongTextAttachment(editing.stash.longText);
  }, []);

  // Load cwd on mount + 同步 store cwd 变化（切换会话/项目目录时）
  useEffect(() => {
    window.pi.getCwd().then(setCwd);
  }, []);
  // 消费设置页注入的待输入文本（如“创建技能”按钮注入 $skill:skill-creator）
  useEffect(() => {
    if (pendingChatInput) {
      userEditedComposerRef.current = true;
      setText(pendingChatInput);
      setPendingChatInput(null);
      // 聚焦输入框并光标置末
      setTimeout(() => {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus();
          const pos = ta.value.length;
          ta.setSelectionRange(pos, pos);
        }
      }, 0);
    }
  }, [pendingChatInput, setPendingChatInput]);
  useEffect(() => {
    if (storeCwd) setCwd(storeCwd);
  }, [storeCwd]);

  // 进入「编辑上一条用户消息」：暂存当前草稿并回填原文到输入框
  useEffect(() => {
    const editing = pendingEditUserMessage;
    if (!editing) return;
    if (editingUserRef.current?.timestamp === editing.timestamp) return;
    if (editingUserRef.current) {
      editingUserRef.current.timestamp = editing.timestamp;
    } else {
      editingUserRef.current = {
        timestamp: editing.timestamp,
        stash: { text, images: pendingImages, longText: longTextAttachment }
      };
    }
    userEditedComposerRef.current = true;
    setText(editing.text);
    setPendingImages([]);
    setLongTextAttachment(null);
    setSendError(null);
    historyIndexRef.current = -1;
    historyDraftRef.current = '';
    setTimeout(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      const pos = ta.value.length;
      ta.setSelectionRange(pos, pos);
    }, 0);
  }, [pendingEditUserMessage, text, pendingImages, longTextAttachment]);

  // 切换会话时放弃编辑态（草稿归旧会话，不跨会话回填）
  useEffect(() => {
    if (!editingUserRef.current) return;
    editingUserRef.current = null;
    usePiStore.getState().setPendingEditUserMessage(null);
  }, [sessionId]);

  // 按会话加载/保存草稿、长文本与输入历史（~/.pi-desktop/composer-state.json）
  const composerKey = sessionId ?? '__default__';
  useEffect(() => {
    let cancelled = false;
    userEditedComposerRef.current = false;
    historyIndexRef.current = -1;
    historyDraftRef.current = '';
    setComposerLoadedKey(null);
    void (async () => {
      let state: Awaited<ReturnType<typeof window.pi.getComposerState>> = null;
      try {
        state = await window.pi.getComposerState(composerKey);
      } catch {
        state = null;
      }
      if (cancelled) return;
      if (state?.history && state.history.length > 0) {
        inputHistoryBySession.set(composerKey, state.history.slice(-MAX_INPUT_HISTORY));
      }
      if (!userEditedComposerRef.current) {
        if (state?.draft !== undefined) setText(state.draft);
        if (state && state.longText !== undefined) {
          setLongTextAttachment(state.longText ? { text: state.longText } : null);
        }
      }
      setComposerLoadedKey(composerKey);
    })();
    return () => {
      cancelled = true;
    };
  }, [composerKey]);

  useEffect(() => {
    if (composerLoadedKey !== composerKey) return;
    const timer = window.setTimeout(() => {
      void window.pi
        .setComposerState(composerKey, {
          draft: text,
          longText: longTextAttachment?.text ?? null
        })
        .catch(() => {});
    }, 400);
    return () => window.clearTimeout(timer);
  }, [composerKey, composerLoadedKey, text, longTextAttachment]);

  // 切换会话/卸载时把待保存的草稿立即落盘，避免 400ms 防抖期间丢字
  const draftSnapshotRef = useRef({
    key: composerKey,
    text,
    longText: longTextAttachment?.text ?? null
  });
  useEffect(() => {
    draftSnapshotRef.current = {
      key: composerKey,
      text,
      longText: longTextAttachment?.text ?? null
    };
  }, [composerKey, text, longTextAttachment]);
  useEffect(() => {
    return () => {
      const snap = draftSnapshotRef.current;
      if (snap.key === composerKey && composerLoadedKey === composerKey) {
        void window.pi
          .setComposerState(snap.key, { draft: snap.text, longText: snap.longText })
          .catch(() => {});
      }
    };
  }, [composerKey, composerLoadedKey]);

  // textarea 随内容纵向自增长，超过最大高度后出现滚动条
  const MAX_TEXTAREA_HEIGHT = 240;
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`;
    ta.style.overflowY = ta.scrollHeight > MAX_TEXTAREA_HEIGHT ? 'auto' : 'hidden';
  }, [text]);

  // 监测输入区宽度，不足阈值时进入紧凑模式（隐藏 token 用量文字）
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setCompact(w < 380);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const handleSelectDir = async () => {
    const dir = await window.pi.selectDirectory();
    if (!dir) return;
    // 切换项目目录会重建 runtime（中止当前轮），运行中先确认
    if (!(await confirmStopRunning(t.stopRunningActionCwd))) return;
    await transitionSession(() => window.pi.setCwd(dir));
  };

  const appendLongTextAttachment = useCallback(
    (value: string) => {
      if (!longTextAttachment) return value;
      const prefix = `${t.composer.longTextPrefix}`;
      return value
        ? `${value}\n\n${prefix}\n${longTextAttachment.text}`
        : `${prefix}\n${longTextAttachment.text}`;
    },
    [longTextAttachment]
  );

  const handleConvertLongText = () => {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length < LONG_TEXT_THRESHOLD) {
      usePiStore.getState().showToast(t.composer.longTextTooShort, { variant: 'info' });
      return;
    }
    setLongTextAttachment({ text: trimmed });
    setText('');
    setPlusMenuOpen(false);
    textareaRef.current?.focus();
  };

  const navigateHistory = useCallback(
    (direction: -1 | 1) => {
      const history = getInputHistory(sessionId);
      if (history.length === 0) {
        if (direction === -1)
          usePiStore.getState().showToast(t.composer.historyEmpty, { variant: 'info' });
        return;
      }
      const current = historyIndexRef.current;
      if (direction === -1) {
        if (current === -1) historyDraftRef.current = text;
        const next = Math.min(history.length - 1, current + 1);
        historyIndexRef.current = next;
        const value = history[history.length - 1 - next] ?? '';
        setText(value);
        window.setTimeout(() => {
          const ta = textareaRef.current;
          if (ta) ta.setSelectionRange(value.length, value.length);
        }, 0);
      } else if (current >= 0) {
        const next = current - 1;
        historyIndexRef.current = next;
        const value =
          next === -1 ? historyDraftRef.current : (history[history.length - 1 - next] ?? '');
        setText(value);
        window.setTimeout(() => {
          const ta = textareaRef.current;
          if (ta) ta.setSelectionRange(value.length, value.length);
        }, 0);
      }
    },
    [sessionId, text]
  );

  // Mention 自动补全：state/effect/键盘导航/插入都在 hook 里
  const mention = useMention(text, setText, textareaRef);

  // 纯文本文件大小上限 2MB
  const MAX_TEXT_FILE_SIZE = 2 * 1024 * 1024;

  /**
   * 判断是否为可读入输入框的纯文本文件：
   * - 图片一律拒（另有图片上传通道）
   * - 明确的文本类 MIME 或常见文本扩展名直接放行
   * - 有明确非文本 MIME（如 application/pdf、video/*）则拒
   * - MIME 未知（type 为空，常见于 Makefile、Dockerfile 等）：读前 4KB 嗅探，含 NUL 字节视为二进制
   */
  const isTextFile = async (file: File): Promise<boolean> => {
    const TEXT_MIME_PREFIXES = [
      'text/',
      'application/json',
      'application/xml',
      'application/yaml',
      'application/x-yaml',
      'application/javascript',
      'application/typescript',
      'application/toml',
      'application/x-sh'
    ];
    const TEXT_EXTENSIONS = [
      '.txt',
      '.md',
      '.markdown',
      '.json',
      '.jsonc',
      '.json5',
      '.xml',
      '.yml',
      '.yaml',
      '.toml',
      '.ini',
      '.cfg',
      '.conf',
      '.env',
      '.properties',
      '.csv',
      '.tsv',
      '.js',
      '.jsx',
      '.mjs',
      '.cjs',
      '.ts',
      '.tsx',
      '.css',
      '.scss',
      '.sass',
      '.less',
      '.html',
      '.htm',
      '.vue',
      '.svelte',
      '.py',
      '.rb',
      '.go',
      '.rs',
      '.java',
      '.kt',
      '.kts',
      '.c',
      '.h',
      '.cpp',
      '.hpp',
      '.cc',
      '.hh',
      '.cs',
      '.swift',
      '.m',
      '.mm',
      '.php',
      '.pl',
      '.lua',
      '.r',
      '.jl',
      '.dart',
      '.sql',
      '.sh',
      '.bash',
      '.zsh',
      '.fish',
      '.ps1',
      '.bat',
      '.cmd',
      '.cmake',
      '.gradle',
      '.editorconfig',
      '.gitignore',
      '.gitattributes',
      '.npmrc',
      '.nvmrc',
      '.log',
      '.diff',
      '.patch'
    ];

    const mime = (file.type || '').toLowerCase();
    if (mime.startsWith('image/')) return false;
    if (TEXT_MIME_PREFIXES.some((p) => mime.startsWith(p))) return true;
    const lowerName = (file.name || '').toLowerCase();
    if (
      lowerName === 'makefile' ||
      lowerName === 'dockerfile' ||
      lowerName === 'rakefile' ||
      lowerName === 'gemfile'
    )
      return true;
    if (TEXT_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) return true;
    if (mime) return false; // 有明确非文本 MIME，拒

    // MIME 未知（type 为空）：嗅探内容，含 NUL 字节 → 二进制
    return new Promise((resolve) => {
      const blob = file.slice(0, 4096);
      const reader = new FileReader();
      reader.onload = () => {
        const bytes = new Uint8Array(reader.result as ArrayBuffer);
        resolve(!bytes.includes(0));
      };
      reader.onerror = () => resolve(false);
      reader.readAsArrayBuffer(blob);
    });
  };

  // Handle file upload button (images or text files)
  const handleFileUpload = () => {
    fileInputRef.current?.click();
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    for (const file of Array.from(files)) {
      if (file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = () => {
          const result = reader.result as string;
          const base64 = result.split(',')[1];
          setPendingImages((prev) => [
            ...prev,
            { data: base64, mediaType: file.type, name: file.name }
          ]);
        };
        reader.readAsDataURL(file);
      } else {
        // Text file: read content and append as context to the message
        const appendFile = async () => {
          try {
            if (file.size > MAX_TEXT_FILE_SIZE) {
              usePiStore
                .getState()
                .showToast(t.textFileTooLarge(file.name), { variant: 'warning' });
              return;
            }
            if (!(await isTextFile(file))) {
              usePiStore.getState().showToast(t.textFileNotText(file.name), { variant: 'warning' });
              return;
            }
            setSendError(null);
            const content = await file.text();
            const fileRef = `\n\n--- ${file.name} ---\n${content}\n--- end ${file.name} ---`;
            setText((prev) => prev + (prev ? '\n' : '') + fileRef);
          } catch {
            usePiStore.getState().showToast(t.textFileReadFail(file.name), { variant: 'error' });
          }
        };
        void appendFile();
      }
    }
    // Reset input so the same file can be selected again
    e.target.value = '';
  };

  // 模型回复期间的默认投递方式（设置页「待发送消息」）：Enter / 发送按钮走默认，Alt+Enter 走另一种
  const primarySendLabel = streamingSendMode === 'steer' ? t.steerSend : t.followUpSend;
  const secondarySendLabel = streamingSendMode === 'steer' ? t.followUpSend : t.steerSend;
  /** 把输入框里待发送的附件转成 IPC 载荷（不改输入框；无附件时返回 undefined） */
  const pendingImagePayload = () =>
    pendingImages.length === 0
      ? undefined
      : pendingImages.map((img) => ({
          type: 'image' as const,
          data: img.data,
          mimeType: img.mediaType
        }));
  // 模型回复期间的发送：附件跟文本一起入队（主进程按模型视觉能力决定是否降级为落盘路径）
  // alternate=true 表示用「另一种」投递方式（Alt+Enter）
  const dispatchWhileStreaming = (value: string, alternate = false) => {
    // 批注与输入框草稿同源：取执行时的最新值，不用闭包里的旧快照
    const annotations = usePiStore.getState().elementAnnotations;
    const quotes = usePiStore.getState().quoteAnnotations;
    const comments = usePiStore.getState().codeComments;
    // 批注截图放最前：提示词里写的是「最前面的 N 张图」
    const images = [...annotationImages(annotations), ...(pendingImagePayload() ?? [])];
    const restored = pendingImages;
    const restoredLongText = longTextAttachment;
    setPendingImages([]);
    setLongTextAttachment(null);
    const useSteer = alternate ? streamingSendMode !== 'steer' : streamingSendMode === 'steer';
    const send = useSteer ? window.pi.steer : window.pi.followUp;
    const promptText = withCodeCommentsPrompt(
      withAnnotationPrompt(withQuotePrompt(appendLongTextAttachment(value), quotes), annotations),
      comments
    );
    recordInputHistory(sessionId, value);
    historyIndexRef.current = -1;
    void send(promptText, images.length > 0 ? { images } : undefined)
      .then(() => {
        // 发出去才清批注：失败时用户写的东西还在
        if (annotations.length > 0) usePiStore.getState().clearElementAnnotations();
        if (quotes.length > 0) usePiStore.getState().clearQuoteAnnotations();
        if (comments.length > 0) usePiStore.getState().clearCodeComments();
      })
      .catch((e: any) => {
        // 失败时把附件还回输入区（文本已由调用方清空），并提示错误，不静默吞掉
        if (restored.length > 0) setPendingImages((prev) => [...restored, ...prev]);
        if (restoredLongText) setLongTextAttachment(restoredLongText);
        setSendError(e?.message || t.sendFailed);
      });
  };
  const sendWhileStreaming = (value: string) => dispatchWhileStreaming(value);
  const sendOtherWhileStreaming = (value: string) => dispatchWhileStreaming(value, true);

  const handleSend = useCallback(async () => {
    const raw = text.trim();
    const stateComments = usePiStore.getState().codeComments;
    const pendingAnnotationCount =
      usePiStore.getState().elementAnnotations.length +
      usePiStore.getState().quoteAnnotations.length +
      stateComments.length +
      (longTextAttachment ? 1 : 0);
    // 只有批注/代码评论/长文本附件没有正文也算有效发送
    if (
      (!raw && pendingAnnotationCount === 0) ||
      usePiStore.getState().isStreaming ||
      !isSessionReady()
    )
      return;
    // 批注/代码评论没写说明就不发（与发送按钮的 disabled 对应，Enter 也走同一条路）
    const blankAnnotations =
      usePiStore.getState().elementAnnotations.filter((item) => !item.comment.trim()).length +
      usePiStore.getState().quoteAnnotations.filter((item) => !item.comment.trim()).length;
    const missingComments = codeCommentsMissingText(stateComments);
    if (blankAnnotations > 0 || missingComments) {
      setSendError(blankAnnotations > 0 ? t.annotationCommentRequired : t.codeComment.missingText);
      return;
    }
    // 同项目其他会话在跑时的提醒蒙层未放行：不允许发送
    if (busyBlocked) return;
    // 自动补全插入的 $skill:<name> 归一化为 SDK 识别的 /skill:<name>，
    // 否则 SDK 的 _expandSkillCommand 不会展开（只认 /skill: 开头）。
    const trimmed = raw.startsWith('$skill:') ? raw.replace(/^\$skill:/, '/skill:') : raw;

    // 无可用模型时不允许发送
    if (availableModels.length === 0) {
      setSendError(t.noModelsConfigured);
      return;
    }
    setSendError(null);

    // /mcp 命令：打开 MCP 状态弹窗
    if (trimmed === '/mcp' || trimmed === '/mcp ') {
      if (editingUserRef.current) endEditUserMessage(true);
      else setText('');
      usePiStore.getState().setMcpStatusOpen(true);
      return;
    }

    // 编辑上一条用户消息：先把会话树回退到该消息之前，再以新内容重新发送
    const editingInfo = editingUserRef.current;
    if (editingInfo) {
      if (usePiStore.getState().isStreaming) return;
      try {
        const entryId = await window.pi.findUserMessageEntry(editingInfo.timestamp);
        if (!entryId) {
          setSendError(t.editUserMessageNotFound);
          return;
        }
        const ok = await transitionSession(
          () => window.pi.navigateTree(entryId),
          t.editUserMessageRewinding,
          { recordNav: false }
        );
        if (!ok) return;
      } catch (e: any) {
        setSendError(e?.message || t.editUserMessageNotFound);
        return;
      }
    }

    setText('');
    historyIndexRef.current = -1;
    historyDraftRef.current = '';
    // 回退成功：先结束编辑态，暂存草稿留到待发附件清空后再回填
    const editStash = editingInfo?.stash;
    if (editingInfo) endEditUserMessage(false);
    // 批注：引用块 + 页面元素块 + 代码评论先后拼在正文后面，元素截图作为图片附件（放最前，与编号对应）
    const annotations = usePiStore.getState().elementAnnotations;
    const quotes = usePiStore.getState().quoteAnnotations;
    const comments = stateComments;
    const sentLongText = longTextAttachment;
    const baseText = appendLongTextAttachment(trimmed);
    const promptText = withCodeCommentsPrompt(
      withAnnotationPrompt(withQuotePrompt(baseText, quotes), annotations),
      comments
    );
    recordInputHistory(sessionId, trimmed);
    setLongTextAttachment(null);
    const clearAnnotations = () => {
      if (annotations.length > 0) usePiStore.getState().clearElementAnnotations();
      if (quotes.length > 0) usePiStore.getState().clearQuoteAnnotations();
      if (comments.length > 0) usePiStore.getState().clearCodeComments();
    };

    // goal 模式：若当前无 active goal，发送内容即作为目标创建并启动自治循环
    // 但 / 开头的命令优先走 prompt(让 SDK 处理 /goal 等命令)
    const curMode = usePiStore.getState().mode;
    const curGoal = usePiStore.getState().goalSnapshot?.goal;
    if (
      curMode === 'goal' &&
      (!curGoal || curGoal.status === 'complete') &&
      !trimmed.startsWith('/')
    ) {
      // goal.create 只收文本：带了截图就直接说清楚，别默默丢掉
      if (annotationImages(annotations).length > 0) {
        usePiStore.getState().showToast(t.annotationGoalNoImage, { variant: 'info' });
      }
      const created = await window.pi.goal.create(promptText);
      clearAnnotations();
      if (editStash) {
        setText(editStash.text);
        setPendingImages(editStash.images);
        setLongTextAttachment(editStash.longText);
      }
      if (created?.queued) {
        usePiStore.getState().showToast(t.promptQueued, { variant: 'info' });
      }
      return;
    }

    // 附件与批注在**发出去的那一刻**就从输入区消失：`window.pi.prompt` 的 resolve 在整轮
    // 结束后（SDK `_startRun` 里 await agent.prompt(...) + continue 循环），放在 await 之后
    // 清理会让缩略图一直挂到模型回复完，还会顺手清掉回复期间新贴的图片。
    // 失败时把附件/批注原样还回去（与 dispatchWhileStreaming 同一套语义）。
    const sentImages = pendingImages;
    setPendingImages([]);
    // 编辑上一条消息：此时待发附件已清空，回填进入编辑前的草稿（不被后续清理覆盖）
    if (editStash) {
      setText(editStash.text);
      setPendingImages(editStash.images);
      setLongTextAttachment(editStash.longText);
    }
    clearAnnotations();
    let result: { queued: boolean } | undefined;
    try {
      // 批注截图在前，手动贴的图片在后
      const images = [
        ...annotationImages(annotations),
        ...sentImages.map((img) => ({
          type: 'image' as const,
          data: img.data,
          mimeType: img.mediaType
        }))
      ];
      result =
        images.length > 0
          ? await window.pi.prompt(promptText, { images })
          : await window.pi.prompt(promptText);
      // 并发上限（同时 3 个会话）：主进程已把这一轮排队，给用户一个明确提示
      if (result?.queued) {
        usePiStore.getState().showToast(t.promptQueued, { variant: 'info' });
      }
    } catch (e: any) {
      // 发送失败：把附件与批注还回输入区（期间新加的内容排在它们前面）
      if (sentImages.length > 0) setPendingImages((prev) => [...sentImages, ...prev]);
      if (sentLongText) setLongTextAttachment(sentLongText);
      annotations.forEach((item) => usePiStore.getState().addElementAnnotation(item));
      quotes.forEach((item) => usePiStore.getState().addQuoteAnnotation(item));
      if (comments.length > 0) usePiStore.getState().setCodeComments(comments);
      setSendError(e?.message || t.sendFailed);
    }
  }, [
    text,
    pendingImages,
    availableModels,
    busyBlocked,
    longTextAttachment,
    appendLongTextAttachment,
    sessionId,
    endEditUserMessage
  ]);

  /** 快捷回复按钮：把按钮文案直接作为用户消息发送（不读写输入框草稿） */
  const handleQuickReply = useCallback(
    async (value: string) => {
      const trimmed = value.trim();
      if (!trimmed || busyBlocked || !isSessionReady()) return;
      const state = usePiStore.getState();
      if (state.availableModels.length === 0) {
        setSendError(t.noModelsConfigured);
        return;
      }
      setSendError(null);
      recordInputHistory(sessionId, trimmed);
      try {
        if (state.isStreaming) {
          const send = state.streamingSendMode === 'steer' ? window.pi.steer : window.pi.followUp;
          await send(trimmed);
          return;
        }
        const curGoal = state.goalSnapshot?.goal;
        if (
          state.mode === 'goal' &&
          (!curGoal || curGoal.status === 'complete') &&
          !trimmed.startsWith('/')
        ) {
          const created = await window.pi.goal.create(trimmed);
          if (created?.queued) usePiStore.getState().showToast(t.promptQueued, { variant: 'info' });
          return;
        }
        const result = await window.pi.prompt(trimmed);
        if (result?.queued) usePiStore.getState().showToast(t.promptQueued, { variant: 'info' });
      } catch (e: any) {
        setSendError(e?.message || t.quickReplySendFail);
      }
    },
    [busyBlocked, sessionId]
  );

  // Handle image paste
  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData.items;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const file = item.getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = () => {
          const result = reader.result as string;
          const base64 = result.split(',')[1];
          setPendingImages((prev) => [
            ...prev,
            { data: base64, mediaType: file.type, name: file.name || `image-${Date.now()}.png` }
          ]);
        };
        reader.readAsDataURL(file);
      }
    }
  };

  // Handle image drag-drop
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const files = e.dataTransfer.files;
    for (const file of Array.from(files)) {
      if (file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = () => {
          const result = reader.result as string;
          const base64 = result.split(',')[1];
          setPendingImages((prev) => [
            ...prev,
            { data: base64, mediaType: file.type, name: file.name }
          ]);
        };
        reader.readAsDataURL(file);
      }
    }
  };

  /**
   * 从输入框文本中解析出所有 $skill:<name> 引用，用于在输入框上方展示为可点击 chip。
   * 匹配 $skill:name（name 为小写字母/数字/连字符），并校验该名称确实是当前可用技能
   * （否则编辑名称时删掉几个字符，残留的前缀也会被当成技能显示 chip）。
   */
  const referencedSkills = useMemo(() => {
    const skillNames = new Set(
      commands.filter((c) => c.source === 'skill').map((c) => c.name.replace(/^skill:/, ''))
    );
    const matches = text.match(/\$skill:([a-z0-9][a-z0-9-]*)/g) || [];
    const seen = new Set<string>();
    const names: string[] = [];
    for (const m of matches) {
      const name = m.slice(7); // strip '$skill:'
      if (skillNames.has(name) && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
    return names;
  }, [text, commands]);

  /** 点击技能 chip：在右侧代码边栏打开对应 SKILL.md */
  const handleOpenSkill = useCallback(
    async (skillName: string) => {
      try {
        const res = await window.pi.readSkillFile(skillName);
        setRightPanelOpen(true);
        setPendingFile({ path: res.path, mode: 'file' });
      } catch (e: any) {
        setSendError(e?.message || t.skillOpenFail);
      }
    },
    [setRightPanelOpen, setPendingFile]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // IME（中文/日文输入法）组合输入期间的按键不参与快捷键 / 发送 / 历史导航
    if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Mention 导航：交给 hook，若已消费则不再走后续逻辑
    if (mention.onKeyDown(e)) return;

    // 输入历史：↑ 在光标位于开头（或正在浏览历史）时回退，↓ 前进/恢复草稿
    if (
      (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !mention.mentionActive
    ) {
      const el = e.currentTarget;
      const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
      const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
      if (e.key === 'ArrowUp' && (atStart || historyIndexRef.current >= 0)) {
        e.preventDefault();
        navigateHistory(-1);
        return;
      }
      if (e.key === 'ArrowDown' && historyIndexRef.current >= 0 && atEnd) {
        e.preventDefault();
        navigateHistory(1);
        return;
      }
    }

    // Shift+Tab: cycle thinking level
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      if (!isSessionReady()) return;
      window.pi.cycleThinkingLevel();
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (!isSessionReady()) return;
      if (usePiStore.getState().isStreaming) {
        const raw = text.trim();
        const trimmed = raw.startsWith('$skill:') ? raw.replace(/^\$skill:/, '/skill:') : raw;
        if (hasContent && blankContentCount > 0) {
          setSendError(
            blankAnnotationCount > 0 ? t.annotationCommentRequired : t.codeComment.missingText
          );
        } else if (trimmed || hasContent) {
          // /goal 命令在 streaming 时直接走 IPC(扩展命令不能 steer)
          if (trimmed.toLowerCase() === '/goal pause') {
            window.pi.goal.pause();
            setText('');
          } else if (trimmed.toLowerCase() === '/goal resume') {
            window.pi.goal.resume();
            setText('');
          } else if (trimmed.toLowerCase() === '/goal clear') {
            window.pi.goal.clear();
            setText('');
          } else {
            sendWhileStreaming(trimmed);
            setText('');
          }
        }
      } else {
        handleSend();
      }
    }
    if (e.key === 'Enter' && e.altKey) {
      e.preventDefault();
      if (!isSessionReady()) return;
      // 空闲时等同普通发送，避免消息只入队却没人触发下一轮
      if (!usePiStore.getState().isStreaming) {
        handleSend();
        return;
      }
      const raw = text.trim();
      const trimmed = raw.startsWith('$skill:') ? raw.replace(/^\$skill:/, '/skill:') : raw;
      if (hasContent && blankContentCount > 0) {
        setSendError(
          blankAnnotationCount > 0 ? t.annotationCommentRequired : t.codeComment.missingText
        );
      } else if (trimmed || hasContent) {
        sendOtherWhileStreaming(trimmed);
        setText('');
      }
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newText = e.target.value;
    userEditedComposerRef.current = true;
    historyIndexRef.current = -1;
    historyDraftRef.current = '';
    setText(newText);
    // 中文输入法组合期间不触发 @/$/ 下拉，组合结束后再检测
    if (!isComposingRef.current && !(e.nativeEvent as InputEvent).isComposing) {
      mention.detect(newText, e.target.selectionStart);
    }
  };

  const handleCompositionStart = () => {
    isComposingRef.current = true;
  };

  const handleCompositionEnd = (e: React.CompositionEvent<HTMLTextAreaElement>) => {
    isComposingRef.current = false;
    const el = e.currentTarget;
    mention.detect(el.value, el.selectionStart);
  };

  return (
    <div
      ref={rootRef}
      className="px-4 pb-4 pt-2"
      onDrop={handleDrop}
      onDragOver={(e) => e.preventDefault()}
    >
      {/* Ask 用户提问面板（展示时隐藏目录切换按钮） */}
      {askQuestions && <AskUserPanel />}

      {/* 权限审批面板（与 ask 面板同位点，优先级仅次于 ask） */}
      {!askQuestions && <PermissionApprovalPanel />}

      {/* Plan 方案审批面板（展示时同样隐藏目录切换按钮） */}
      {planPendingProposal && !askQuestions && <PlanReviewPanel />}

      {/* Project directory selector + Git 分支（与目录并列，不占满整行） */}
      {!askQuestions && !planPendingProposal && (
        <div className="mb-2 flex items-center gap-1">
          <button
            onClick={hasMessages ? undefined : handleSelectDir}
            disabled={hasMessages}
            className={`flex min-w-0 items-center gap-2 rounded px-1 py-0.5 text-xs transition-colors ${
              hasMessages
                ? 'cursor-not-allowed text-od-text-dim/50'
                : 'text-od-text-dim hover:bg-od-bg-hover hover:text-od-text-bright'
            }`}
            title={
              hasMessages
                ? cwd
                  ? `${cwd}（已有对话，不可切换目录）`
                  : t.selectDir
                : cwd
                  ? `${cwd}（点击切换目录）`
                  : t.selectDir
            }
          >
            <Icon name="folder" className="w-3 shrink-0" />
            <span className="max-w-[420px] truncate text-left">{cwd || t.noProject}</span>
          </button>
          {/* Git 分支：与目录并列（跟随会话 cwd） */}
          <GitBranchButton cwd={cwd} />
        </div>
      )}

      {/* 对话引用批注（选中回复里的文字 → 添加到对话） */}
      <QuoteAnnotationCards />

      {/* 页面元素批注（在浏览器里标记的元素，发送时并入提示词） */}
      <ElementAnnotationCards />

      {/* 代码评论卡片（来自编辑器选区或回复代码块，发送时并入提示词） */}
      <CodeCommentCards />

      {/* 长文本附件（由输入内容折叠而来，发送时完整保留） */}
      {longTextAttachment && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-od-border-light bg-od-bg-alt px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2 text-od-text-dim">
            <Icon name="file" className="w-3 shrink-0" />
            <span className="truncate font-medium text-od-text-bright">
              {t.composer.longTextTitle}
            </span>
            <span className="shrink-0">
              {t.composer.longTextChars(longTextAttachment.text.length)}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => {
                userEditedComposerRef.current = true;
                setText(longTextAttachment.text);
                setLongTextAttachment(null);
                setPlusMenuOpen(false);
                setTimeout(() => {
                  const ta = textareaRef.current;
                  if (!ta) return;
                  ta.focus();
                  ta.setSelectionRange(ta.value.length, ta.value.length);
                }, 0);
              }}
              title={t.composer.longTextEdit}
              aria-label={t.composer.longTextEdit}
              className="flex h-5 items-center gap-1 rounded px-1.5 text-od-text-dim hover:bg-od-bg-hover hover:text-od-text-bright"
            >
              <Icon name="edit" className="w-3" />
              {t.composer.longTextEdit}
            </button>
            <button
              type="button"
              onClick={() => setLongTextAttachment(null)}
              title={t.composer.longTextRemove}
              aria-label={t.composer.longTextRemove}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-od-text-dim hover:bg-od-bg-hover hover:text-od-text-bright"
            >
              <Icon name="close" className="w-3" />
            </button>
          </div>
        </div>
      )}

      {/* Pending images */}
      {pendingImages.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {pendingImages.map((img, i) => (
            <div
              key={`img-${i}`}
              draggable
              onDragStart={(e) => {
                setDragImageIndex(i);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/pi-image-index', String(i));
              }}
              onDragEnd={() => setDragImageIndex(null)}
              onDragOver={(e) => {
                if (dragImageIndex === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (dragImageIndex === null || dragImageIndex === i) return;
                setPendingImages((prev) => {
                  const next = [...prev];
                  const [moved] = next.splice(dragImageIndex, 1);
                  if (!moved) return prev;
                  next.splice(i, 0, moved);
                  return next;
                });
                setDragImageIndex(null);
              }}
              title={t.composer.imageDragHint}
              className={`relative cursor-grab active:cursor-grabbing ${
                dragImageIndex === i ? 'opacity-50' : ''
              }`}
            >
              <img
                src={`data:${img.mediaType};base64,${img.data}`}
                alt={img.name}
                className="h-16 w-16 rounded border border-od-border-light object-contain"
              />
              <button
                onClick={() => setPendingImages((prev) => prev.filter((_, idx) => idx !== i))}
                className="absolute -right-1 -top-1 rounded-full bg-od-red w-4 h-4 flex items-center justify-center text-white"
              >
                <Icon name="close" size="xs" />
              </button>
            </div>
          ))}
        </div>
      )}
      {/* 待发送消息：引导 / 排队两个独立分区，可拖拽排序（详见 QueueChips） */}
      <QueueChips
        steering={queue.steering}
        followUp={queue.followUp}
        onRevokeText={(text, images) => {
          setText(text);
          // 撤回时把那条消息的图片一起还回附件区（否则图片会随着重新编辑丢掉）
          if (images?.length) {
            setPendingImages((prev) => [
              ...prev,
              ...images.map((img) => ({ data: img.data, mediaType: img.mimeType, name: '' }))
            ]);
          }
          textareaRef.current?.focus();
        }}
      />

      {/* 已引用的技能 chip（点击在代码边栏预览 SKILL.md） */}
      {referencedSkills.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-1">
          {referencedSkills.map((name) => (
            <button
              key={name}
              onClick={() => handleOpenSkill(name)}
              className="flex items-center gap-1 rounded bg-od-accent/15 px-2 py-0.5 text-xs text-od-accent transition-colors hover:bg-od-accent/25"
              title={t.skillOpenInPanel(name)}
            >
              <Icon name="cube" className="w-3" />
              <span>{name}</span>
            </button>
          ))}
        </div>
      )}

      {/* 编辑上一条用户消息：顶部状态条（提交后回退会话树并重发，取消恢复原草稿） */}
      {pendingEditUserMessage && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-od-accent/40 bg-od-accent/10 px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <Icon name="edit" className="w-3 shrink-0 text-od-accent" />
            <span className="shrink-0 font-medium text-od-accent">{t.editingUserMessageTitle}</span>
            <span className="truncate text-od-text-dim">{t.editingUserMessageHint}</span>
          </div>
          <button
            type="button"
            onClick={() => endEditUserMessage(true)}
            title={t.editUserMessageCancel}
            className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-od-text-dim transition-colors hover:bg-od-bg-hover hover:text-od-text-bright"
          >
            <Icon name="close" className="w-3" />
            {t.editUserMessageCancel}
          </button>
        </div>
      )}

      {/* Goal 状态条（流式时隐藏） */}
      <GoalBar />

      {/* 快捷回复按钮区（按钮文案即发送的用户消息） */}
      {hasMessages &&
        !askQuestions &&
        !planPendingProposal &&
        quickReplies.some((reply) => reply.trim().length > 0) && (
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {quickReplies
              .filter((reply) => reply.trim().length > 0)
              .map((reply, index) => {
                const label = reply.trim();
                return (
                  <button
                    key={`${index}-${label}`}
                    type="button"
                    onClick={() => void handleQuickReply(label)}
                    disabled={
                      isSessionLoading ||
                      sessionRevision === null ||
                      busyBlocked ||
                      availableModels.length === 0
                    }
                    title={label}
                    className="max-w-full truncate rounded-full border border-od-border-light bg-od-bg-alt px-3 py-1 text-xs text-od-text-bright transition-colors hover:border-od-accent/60 hover:bg-od-bg-hover active:bg-od-border disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {label}
                  </button>
                );
              })}
          </div>
        )}

      {/* Input area - unified rounded container */}
      <div
        className={`relative rounded-2xl border border-od-border-light bg-od-bg-alt transition-colors ${
          mode === 'plan'
            ? 'focus-within:border-od-purple/90'
            : mode === 'goal'
              ? 'focus-within:border-od-orange/90'
              : 'focus-within:border-od-accent/90'
        }`}
      >
        <div className="relative">
          <textarea
            ref={textareaRef}
            id={CHAT_INPUT_DOM_ID}
            value={text}
            onChange={handleChange}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            readOnly={busyBlocked}
            placeholder={
              isStreaming
                ? t.streamingHint(primarySendLabel, secondarySendLabel)
                : mode === 'goal' && !goalSnapshot?.goal
                  ? t.goal.createPlaceholder
                  : t.inputPlaceholder
            }
            rows={2}
            className="chat-textarea w-full resize-none rounded-t-2xl bg-transparent px-4 pt-3 pb-1 text-sm text-od-text-bright placeholder:text-od-text-dim focus:outline-none focus:shadow-none"
            style={{ maxHeight: MAX_TEXTAREA_HEIGHT }}
          />
          {/* 发送错误提示 */}
          {sendError && (
            <div className="mx-4 mb-1 rounded border border-od-red/30 bg-od-red/10 px-3 py-1.5 text-xs text-od-red">
              {sendError}
            </div>
          )}
          {/* Mention 下拉列表 */}
          <MentionDropdown
            active={mention.mentionActive}
            items={mention.mentionItems}
            index={mention.mentionIndex}
            type={mention.mentionType}
            query={mention.mentionQuery}
            listRef={mention.listRef}
            onSelect={mention.insert}
          />
        </div>

        {/* Bottom toolbar: mode/upload (left) + model/send (right) */}
        <div className="flex items-center justify-between gap-2 px-2 pb-2 pt-1">
          <div className="flex shrink-0 items-center gap-1">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.txt,.md,.json,.js,.ts,.tsx,.jsx,.py,.go,.rs,.java,.c,.cpp,.sh,.yml,.yaml,.xml,.sql,.css,.scss,.html,.toml,.ini,.csv,.log"
              onChange={handleFileInputChange}
              className="hidden"
            />
            <div className="relative">
              <button
                onClick={() => setPlusMenuOpen((open) => !open)}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-od-text-dim transition-colors hover:bg-od-bg-hover hover:text-od-text-bright"
                title={t.composer.plusMenu}
                aria-label={t.composer.plusMenu}
              >
                <Icon name="plus" />
              </button>
              {plusMenuOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setPlusMenuOpen(false)} />
                  <div className="absolute bottom-full left-0 z-20 mb-1 w-56 rounded-lg border border-od-border-light bg-od-bg-alt py-1 shadow-xl">
                    <button
                      type="button"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        handleFileUpload();
                      }}
                      disabled={isStreaming}
                      className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs text-od-text-bright transition-colors hover:bg-od-bg-hover disabled:opacity-40"
                    >
                      <Icon name="upload" className="mt-0.5 w-3 shrink-0" />
                      <span>{t.composer.attach}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleConvertLongText}
                      disabled={isStreaming}
                      title={t.composer.longTextDesc}
                      className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs text-od-text-bright transition-colors hover:bg-od-bg-hover disabled:opacity-40"
                    >
                      <Icon name="file" className="mt-0.5 w-3 shrink-0" />
                      <span className="flex flex-col gap-0.5">
                        <span>{t.composer.longText}</span>
                        <span className="text-od-text-dim">{t.composer.longTextDesc}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setText('');
                        setLongTextAttachment(null);
                        setPendingImages([]);
                        setPlusMenuOpen(false);
                        textareaRef.current?.focus();
                      }}
                      className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs text-od-text-bright transition-colors hover:bg-od-bg-hover"
                    >
                      <Icon name="close" className="mt-0.5 w-3 shrink-0" />
                      <span>{t.composer.clear}</span>
                    </button>
                  </div>
                </>
              )}
            </div>
            {/* Mode selector */}
            <div className="relative">
              <button
                onClick={() => {
                  setModeOpen(!modeOpen);
                  setPermOpen(false);
                }}
                className="flex items-center gap-1 rounded-lg px-1.5 h-7 text-od-text-dim transition-colors hover:bg-od-bg-hover hover:text-od-text-bright"
                title={`${t.modeLabel}: ${modeLabel(mode)}`}
              >
                <Icon name={modeIcon(mode)} className={modeColor(mode)} />
                <Icon name="chevronDown" size="xs" />
                {/* <span className="text-od-text-dim">▾</span> */}
              </button>
              {modeOpen && (
                <>
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => {
                      setModeOpen(false);
                      setPermOpen(false);
                    }}
                  />
                  <div className="absolute bottom-full left-0 mb-1 w-48 rounded-lg border border-od-border-light bg-od-bg-alt shadow-xl z-20 py-1">
                    {(['standard', 'plan', 'goal'] as AgentMode[]).map((m) => (
                      <button
                        key={m}
                        onClick={() => {
                          applyMode(m);
                          setModeOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-od-bg-hover ${
                          mode === m ? 'text-od-accent' : 'text-od-text-bright'
                        }`}
                      >
                        <Icon name={modeIcon(m)} className={`w-3 ${modeColor(m)}`} />
                        <div className="flex flex-col">
                          <span className="text-xs">{modeLabel(m)}</span>
                          <span className="text-xs text-od-text-dim">{modeDesc(m)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Permission policy selector（模式切换右侧） */}
            <div className="relative">
              <button
                onClick={() => {
                  setPermOpen(!permOpen);
                  setModeOpen(false);
                }}
                className="flex items-center gap-1 rounded-lg px-1.5 h-7 text-od-text-dim transition-colors hover:bg-od-bg-hover hover:text-od-text-bright"
                title={`${t.permissionLabel}: ${permLabel(permissionPolicy)}`}
              >
                <Icon name={permIcon(permissionPolicy)} className={permColor(permissionPolicy)} />
                <Icon name="chevronDown" size="xs" />
              </button>
              {permOpen && (
                <>
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => {
                      setPermOpen(false);
                      setModeOpen(false);
                    }}
                  />
                  <div className="absolute bottom-full left-0 mb-1 w-56 rounded-lg border border-od-border-light bg-od-bg-alt shadow-xl z-20 py-1">
                    {(
                      [
                        'ask-all',
                        'auto-safe',
                        'classifier-auto',
                        'reviewer-auto',
                        'allow-all'
                      ] as PermissionPolicy[]
                    ).map((p) => (
                      <button
                        key={p}
                        onClick={() => {
                          setPermissionPolicy(p);
                          setPermOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-od-bg-hover ${
                          permissionPolicy === p ? 'text-od-accent' : 'text-od-text-bright'
                        }`}
                      >
                        <Icon name={permIcon(p)} className={`w-3 ${permColor(p)}`} />
                        <div className="flex flex-col">
                          <span className="text-xs">{permLabel(p)}</span>
                          <span className="text-xs text-od-text-dim">{permDesc(p)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
            <HookTrustIndicator />
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
            {!compact && <ContextIndicator />}
            <div className="min-w-0 flex-shrink">
              <ModelSelector />
            </div>
            {/* 发送/停止合一按钮：
                - idle：发送
                - streaming + 输入框有内容：同一位置变为发送样式（点击入队 steer，不再并排渲染停止按钮）
                - streaming + 无内容：停止按钮 */}
            {!isStreaming ? (
              <button
                onClick={handleSend}
                disabled={
                  isSessionLoading ||
                  sessionRevision === null ||
                  (!text.trim() && !hasContent) ||
                  blankContentCount > 0 ||
                  availableModels.length === 0
                }
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white transition-colors hover:opacity-80 active:opacity-70 disabled:opacity-30 ${
                  mode === 'plan'
                    ? 'bg-od-purple'
                    : mode === 'goal'
                      ? 'bg-od-orange'
                      : 'bg-od-accent'
                }`}
                title={
                  blankContentCount > 0
                    ? blankAnnotationCount > 0
                      ? t.annotationCommentRequired
                      : t.codeComment.missingText
                    : availableModels.length === 0
                      ? t.noModelsConfigured
                      : t.send
                }
              >
                <Icon name="send" className="w-3" />
              </button>
            ) : text.trim() || hasContent || longTextAttachment ? (
              <button
                onClick={() => {
                  if (!isSessionReady()) return;
                  if (hasContent && blankContentCount > 0) {
                    setSendError(
                      blankAnnotationCount > 0
                        ? t.annotationCommentRequired
                        : t.codeComment.missingText
                    );
                    return;
                  }
                  const raw = text.trim();
                  const trimmed = raw.startsWith('$skill:')
                    ? raw.replace(/^\$skill:/, '/skill:')
                    : raw;
                  sendWhileStreaming(trimmed);
                  setText('');
                }}
                disabled={isSessionLoading || sessionRevision === null || blankContentCount > 0}
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white transition-colors hover:opacity-80 active:opacity-70 disabled:opacity-30 ${
                  mode === 'plan'
                    ? 'bg-od-purple'
                    : mode === 'goal'
                      ? 'bg-od-orange'
                      : 'bg-od-accent'
                }`}
                title={primarySendLabel}
              >
                <Icon name="send" className="w-3" />
              </button>
            ) : (
              <button
                onClick={() => {
                  if (!isSessionReady()) return;
                  // goal 模式运行中:停止按钮改为暂停目标
                  if (mode === 'goal' && goalSnapshot?.goal?.status === 'active') {
                    window.pi.goal.pause();
                  } else {
                    window.pi.abort();
                  }
                }}
                disabled={isSessionLoading || sessionRevision === null}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-od-red text-white transition-colors hover:bg-od-red/80 active:bg-od-red/65 disabled:opacity-30"
                title={t.abort}
              >
                <Icon name="abort" className="w-3" />
              </button>
            )}
          </div>
        </div>

        {/* 同项目已有其他会话在跑：输入框上盖一层模糊蒙层，点“仍然继续”才放行 */}
        {busyBlocked && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border border-od-border-light bg-od-bg-alt/70 px-4 text-center backdrop-blur-sm">
            <div className="max-w-[420px] text-xs leading-relaxed text-od-text">
              {t.sameProjectBusyNotice}
            </div>
            <button
              type="button"
              onClick={() => {
                setAcknowledgedBusyKey(busyKey);
                textareaRef.current?.focus();
              }}
              className="rounded-md border border-od-border-light bg-od-bg px-3 py-1 text-xs text-od-text-bright transition-colors hover:bg-od-bg-hover"
            >
              {t.sameProjectBusyContinue}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
