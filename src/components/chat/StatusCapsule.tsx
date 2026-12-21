import { usePiStore } from '../../store/pi-store';
import { useShallow } from 'zustand/react/shallow';
import {
  requestOpenWorkspaceBackgroundTasks,
  requestOpenWorkspaceSubagents
} from '../../lib/app-commands';
import Icon from '../common/Icon';
import { t } from '../../i18n/zh';

/**
 * 输入框上方的紧凑状态胶囊：把散布在各面板里的当前会话态（计划阶段 / 目标 / TODO /
 * 后台任务 / 子 agent）汇总成一行可点击的 pill，平时不占空间，有状态时才出现。
 */
export default function StatusCapsule() {
  const { planPhase, goalSnapshot, todoPhases, backgroundTaskSnapshot, subagentSnapshot } =
    usePiStore(
      useShallow((s) => ({
        planPhase: s.planPhase,
        goalSnapshot: s.goalSnapshot,
        todoPhases: s.todoPhases,
        backgroundTaskSnapshot: s.backgroundTaskSnapshot,
        subagentSnapshot: s.subagentSnapshot
      }))
    );
  const setTodoPanelOpen = usePiStore((s) => s.setTodoPanelOpen);
  const setRightPanelOpen = usePiStore((s) => s.setRightPanelOpen);
  const setSettingsOpen = usePiStore((s) => s.setSettingsOpen);

  const goal = goalSnapshot?.goal ?? null;
  const goalVisible =
    goal && (goal.status === 'active' || goal.status === 'paused' || goal.status === 'blocked');
  const todoAll = todoPhases.flatMap((p) => p.tasks);
  const todoVisible = todoAll.length > 0;
  const todoDone = todoAll.filter((task) => task.status === 'completed').length;
  const backgroundRunning = (backgroundTaskSnapshot?.tasks ?? []).filter(
    (task) => task.status === 'running'
  ).length;
  const subagentRunning = (subagentSnapshot?.runs ?? []).filter(
    (run) => run.status === 'running' || run.status === 'queued'
  ).length;
  const planVisible = planPhase === 'planning' || planPhase === 'executing';
  const visible =
    planVisible || goalVisible || todoVisible || backgroundRunning > 0 || subagentRunning > 0;
  if (!visible) return null;

  const pillClass =
    'flex items-center gap-1 rounded-full border border-od-border bg-od-bg-alt px-2 py-0.5 text-xs text-od-text-dim hover:bg-od-bg-hover hover:text-od-text-bright';

  const openGoalSettings = () => {
    usePiStore.getState().setSettingsTab('agent');
    setSettingsOpen(true);
  };

  return (
    <div
      className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1"
      aria-label={t.statusCapsule.label}
    >
      {planVisible && (
        <span className={`${pillClass} border-od-purple/40 text-od-purple`}>
          <Icon name="clipboardList" className="w-3" />
          {planPhase === 'planning' ? t.statusCapsule.planPlanning : t.statusCapsule.planExecuting}
        </span>
      )}
      {goalVisible && goal && (
        <button onClick={openGoalSettings} className={pillClass} title={t.statusCapsule.clickGoal}>
          <Icon
            name={
              goal.status === 'active' ? 'target' : goal.status === 'paused' ? 'pause' : 'warning'
            }
            className="w-3"
          />
          {goal.status === 'active'
            ? t.statusCapsule.goalActive
            : goal.status === 'paused'
              ? t.statusCapsule.goalPaused
              : t.statusCapsule.goalBlocked}
        </button>
      )}
      {todoVisible && (
        <button
          onClick={() => setTodoPanelOpen(true)}
          className={pillClass}
          title={t.statusCapsule.clickTodo}
        >
          <Icon name="todo" className="w-3" />
          {t.statusCapsule.todoProgress(todoDone, todoAll.length)}
        </button>
      )}
      {backgroundRunning > 0 && (
        <button
          onClick={() => {
            setRightPanelOpen(true);
            requestOpenWorkspaceBackgroundTasks();
          }}
          className={pillClass}
          title={t.statusCapsule.clickBackgroundTasks}
        >
          <Icon name="terminal" className="w-3" />
          {t.statusCapsule.backgroundRunning(backgroundRunning)}
        </button>
      )}
      {subagentRunning > 0 && (
        <button
          onClick={() => {
            setRightPanelOpen(true);
            requestOpenWorkspaceSubagents();
          }}
          className={pillClass}
          title={t.statusCapsule.clickSubagents}
        >
          <Icon name="agents" className="w-3" />
          {t.statusCapsule.subagentRunning(subagentRunning)}
        </button>
      )}
    </div>
  );
}
