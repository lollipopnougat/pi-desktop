import { useEffect, useRef } from 'react';
import { usePiStore } from '../store/pi-store';
import { useShallow } from 'zustand/react/shallow';
import { TokenRateTracker } from '../utils/token-rate';
import { t } from '../i18n/zh';
// 流式消息走独立订阅通道：写 store 会让所有订阅者跟着逐 token 重渲染
import { setStreamingMessage } from '../lib/streaming-message';

import { messageKey, mergeSessionMessages } from '../utils/session-messages';
import { isCurrentSession } from './loadSession';

/**
 * Subscribes to pi SDK events via IPC and dispatches them to the Zustand store.
 * Mount this once at the app root.
 */
export function usePiEventSubscription() {
  // 只读 action（引用稳定），useShallow 让这个根级订阅永不因子状态变化而重渲染
  const {
    setStreaming,
    setCompacting,
    setRetry,
    setQueue,
    setMessages,
    setThinkingLevel,
    updateToolExecution,
    setGoalSnapshot
  } = usePiStore(
    useShallow((s) => ({
      setStreaming: s.setStreaming,
      setCompacting: s.setCompacting,
      setRetry: s.setRetry,
      setQueue: s.setQueue,
      setMessages: s.setMessages,
      setThinkingLevel: s.setThinkingLevel,
      updateToolExecution: s.updateToolExecution,
      setGoalSnapshot: s.setGoalSnapshot
    }))
  );

  // 流式输出速率追踪：message_start 重置，message_update 喂入，结束时清零。
  // 放 ref 而非 store：tracker 是可变类实例，且只服务事件层。
  const rateTrackerRef = useRef<TokenRateTracker>(new TokenRateTracker());
  // 限频（500ms）写 store：delta 事件高频，数值本身已 EMA 平滑，
  // 没必要每事件重渲染；间隔 fast 可感知已足够。
  const lastRatePushRef = useRef(0);
  const pushRate = (v: number) => {
    const now = Date.now();
    if (now - lastRatePushRef.current >= 500) {
      lastRatePushRef.current = now;
      usePiStore.getState().setStreamRate(v);
    }
  };

  useEffect(() => {
    const unsubscribe = window.pi.onEvent(async (event: any) => {
      if (!isCurrentSession(event)) return;
      switch (event.type) {
        // === Agent lifecycle ===
        case 'session_title_updated':
          usePiStore.getState().bumpSessionVersion();
          if (usePiStore.getState().sessionId === event.sessionId) {
            usePiStore.setState({ sessionName: event.title });
          }
          break;

        case 'agent_start':
          setStreaming(true);
          // 打点本轮回复开始时间（从用户点击发送 → 回答结束）
          usePiStore.getState().setReplyStartedAt(Date.now());
          break;

        case 'agent_settled': {
          setStreaming(false);
          rateTrackerRef.current.reset();
          lastRatePushRef.current = 0;
          usePiStore.getState().setStreamRate(0);
          usePiStore.getState().setReplyStartedAt(null);
          // 对话轮次完成通知（是否弹出由主进程按通知设置 + 窗口聚焦裁决）
          const label = usePiStore.getState().sessionLabel;
          window.pi
            .notify('turnEnd', t.notifyTurnEndTitle, label ? label : undefined)
            .catch(() => {});
          // 兜底清理 streamingMessage：message_end 正常会清，但若 message_end
          // 因任何原因未到达（IPC 抖动、异常终止等），残留的 streamingMessage
          // 会在历史消息下方悬留一条幽灵流式消息。
          setStreamingMessage(null);
          setRetry(null);
          usePiStore.getState().refreshStats();
          break;
        }

        // 同模型元数据热更新（设置页改了 contextWindow 等，模型 id 未变、没有 model 切换事件）：
        // 立即重拉 stats，让上下文占用百分比/窗口大小跟上新容量。
        case 'model_metadata_changed':
          usePiStore.getState().refreshStats();
          break;

        // === Messages ===
        case 'message_start':
          if (event.message?.role === 'assistant') {
            setStreamingMessage(event.message);
            // 新一轮 assistant 输出：重置滑动窗口并清零速率（本轮 usage 从 0 累计，
            // 若不清零会短暂沿用上一轮速率，窗口重叠导致 dt≈0 出现虚高峰值）。
            rateTrackerRef.current.reset();
            lastRatePushRef.current = 0;
            usePiStore.getState().setStreamRate(0);
          }
          break;

        case 'message_update':
          if (event.assistantMessageEvent) {
            const ame = event.assistantMessageEvent;
            // 喂速率追踪器：ame.partial 是完整 AssistantMessage，含累计 usage/content。
            // event.message 与 partial 通常是同一对象，partial 更可靠（SDK 契约保证存在）。
            rateTrackerRef.current.record(ame.partial ?? event.message);
            // UI 显示 EMA 平滑后的速率，避免原始窗口速率跳变闪烁；限频写 store
            pushRate(rateTrackerRef.current.smoothedRate());
            // Update streaming message partial
            if (event.message) {
              setStreamingMessage(event.message);
            }
          }
          break;

        case 'message_end':
          // /goal 无参数:主进程发 custom 消息通知切模式
          if (
            event.message?.role === 'custom' &&
            (event.message as any).customType === 'goal-mode-activate'
          ) {
            usePiStore.getState().setMode('goal');
            break;
          }
          if (event.message?.role === 'assistant') {
            setStreamingMessage(null);
            lastRatePushRef.current = 0;
            usePiStore.getState().setStreamRate(0);
            // 立即将完成的 assistant 消息追加到列表，避免多 turn 场景下
            // （思考块 → 工具调用 → 继续回复）中间 turn 的内容被刷掉。
            // agent_end 时会增量合并，不会重复。
            const assistantMsg = event.message;
            const cur = usePiStore.getState().messages;
            // 去重：用复合键（见 messageKey），避免仅按 timestamp 误杀同毫秒消息
            if (!cur.some((m: any) => messageKey(m) === messageKey(assistantMsg))) {
              setMessages([...cur, assistantMsg]);
            }
          } else if (event.message?.role === 'user') {
            // 用户消息立即追加到列表，避免发送后看不到自己的输入。
            // agent_end 时会增量合并，不会重复。
            // 但 goal 自动续跑消息（含 <!-- goal-continuation --> marker）不显示
            const userMsg = event.message;
            const text =
              typeof userMsg.content === 'string'
                ? userMsg.content
                : Array.isArray(userMsg.content)
                  ? userMsg.content.map((c: any) => c?.text || '').join('')
                  : '';
            if (/<!-- goal-continuation: [\w:-]+ -->/.test(text)) {
              return; // 隐藏续跑消息
            }
            const cur = usePiStore.getState().messages;
            const wasEmpty = cur.length === 0;
            // 去重：用复合键（见 messageKey）
            if (!cur.some((m: any) => messageKey(m) === messageKey(userMsg))) {
              setMessages([...cur, userMsg]);
            }
            // 本会话第一条消息：立刻刷新会话列表。
            // SDK 的落盘时机是「每条 message_end 各写一行」，首条 user 消息就会创建
            // 会话文件（实测：SessionManager.create 后文件不存在，appendMessage(user)
            // 后立刻出现 header+消息共 2 行）；而会话列表只在扫盘/agent_end 时更新，
            // 所以不在这里刷一次的话，首轮跑完之前侧栏看不到这一行。
            if (wasEmpty) usePiStore.getState().bumpSessionVersion();
            // 新会话首条消息：用它的文本前缀立即设置 sessionLabel，聊天区标题即时回显
            // （侧栏那一行则由上面的列表刷新补上，标题取扫描到的 firstMessage）。
            const store = usePiStore.getState();
            if (!store.sessionLabel) {
              // 纯图片消息（text 为空但有 image block）用占位标题
              const hasImage =
                Array.isArray(userMsg.content) &&
                userMsg.content.some((c: any) => c?.type === 'image');
              const label = text ? text.substring(0, 40) : hasImage ? '[图片]' : '';
              if (label) store.setSessionLabel(label);
            }
          }
          break;

        case 'agent_end':
          // agent_end.messages 只包含本轮新增消息（prompts + assistant 回复）。
          // 增量合并到现有 messages，避免调 getMessages() 全量拉取导致 contextBridge 崩溃。
          // 防重：用消息内容复合键（见 messageKey）。
          // 同时隐藏 goal 自动续跑消息（含 marker）。
          setStreamingMessage(null);
          setMessages(mergeSessionMessages(usePiStore.getState().messages, event.messages || []));
          // 会话内容更新（首条消息等），刷新会话列表
          usePiStore.getState().bumpSessionVersion();
          // 自动沉淀可能在本轮结束时产出候选：刷新记忆按钮角标
          void usePiStore.getState().refreshMemoryPendingReviews();
          break;

        // === Tool execution ===
        case 'tool_execution_start':
          updateToolExecution(event.toolCallId, {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            args: event.args,
            status: 'running'
          });
          break;

        case 'tool_execution_update':
          updateToolExecution(event.toolCallId, {
            result: event.partialResult
          });
          break;

        case 'tool_execution_end':
          updateToolExecution(event.toolCallId, {
            status: event.isError ? 'error' : 'success',
            result: event.result,
            isError: event.isError
          });
          // update_plan 工具返回的任务清单同步到 TodoPanel
          if (event.toolName === 'update_plan' && !event.isError && event.result?.details?.phases) {
            usePiStore.getState().setTodoPhases(event.result.details.phases);
          }
          break;

        // === Queue ===
        case 'queue_update':
          setQueue({
            steering: event.steering || [],
            followUp: event.followUp || []
          });
          break;

        // === Compaction ===
        case 'compaction_start':
          setCompacting(true);
          break;

        case 'compaction_end':
          setCompacting(false);
          break;

        // === Thinking level ===
        case 'thinking_level_changed':
          setThinkingLevel(event.level ?? 'off');
          break;

        // === Retry ===
        case 'auto_retry_start':
          setRetry({
            attempt: event.attempt,
            maxAttempts: event.maxAttempts,
            errorMessage: event.errorMessage
          });
          break;

        case 'auto_retry_end':
          if (event.success) {
            setRetry(null);
          } else {
            setRetry({
              attempt: event.attempt,
              maxAttempts: event.maxAttempts,
              errorMessage: event.finalError || 'Retry failed'
            });
          }
          break;
      }
    });

    // Goal 状态更新订阅
    const unsubGoal = window.pi.onGoalUpdate((snapshot, identity) => {
      if (!isCurrentSession(identity)) return;
      setGoalSnapshot(snapshot);
    });

    // Plan 状态更新订阅(阶段切换 / pending 变化)
    const unsubPlan = window.pi.onPlanUpdate((snapshot, identity) => {
      if (!isCurrentSession(identity)) return;
      usePiStore.getState().setPlanSnapshot(snapshot);
      // 方案批准后主进程退出 plan 回 idle:同步把渲染端收藏的 mode 切回 standard,
      // 避免停留在「规划模式」UI 标志(误显) — setMode 内部调 setPlanMode(false) 幂等
      if (snapshot.phase === 'idle') {
        const cur = usePiStore.getState().mode;
        if (cur === 'plan') {
          usePiStore.getState().setMode('standard');
        }
      }
    });

    // Subagent 状态更新订阅(run 进度/状态变化)
    const unsubSubagent = window.pi.onSubagentUpdate((snapshot, identity) => {
      if (!isCurrentSession(identity)) return;
      usePiStore.getState().setSubagentSnapshot(snapshot);
    });

    // 后台任务状态以主进程持久快照为真相；推送仅用于实时刷新。
    const unsubBackgroundTasks = window.pi.onBackgroundTaskUpdate((snapshot) => {
      usePiStore.getState().setBackgroundTaskSnapshot(snapshot);
    });
    void window.pi.backgroundTasks
      .getSnapshot()
      .then((snapshot) => usePiStore.getState().setBackgroundTaskSnapshot(snapshot))
      .catch(() => {});

    // 会话槽状态（多会话后台运行）：侧栏徽标「在跑/未读/等待审批」。
    // 与聊天内容无关，所以不过 isCurrentSession 过滤（列表里所有会话都要看得到）。
    const unsubSlots = window.pi.onSessionSlots((payload) => {
      usePiStore.getState().setSessionSlots(payload.slots);
    });
    void window.pi
      .getSessionSlots()
      .then((payload) => usePiStore.getState().setSessionSlots(payload.slots))
      .catch(() => {});

    return () => {
      unsubscribe();
      unsubGoal();
      unsubPlan();
      unsubSubagent();
      unsubBackgroundTasks();
      unsubSlots();
    };
  }, []);
}
