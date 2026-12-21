/**
 * 会话模型元数据热更新。
 *
 * 设置页修改 models.json（例如把当前模型的 contextWindow 从 200k 改成 1M）后，
 * ModelRuntime.refresh() 只会重建 registry 里的模型对象，**不会**更新已经存在的
 * AgentSession 里持有的旧模型对象（agent.state.model）。结果是：
 * - session.model.contextWindow 仍是旧值 → getContextUsage 的百分比和窗口大小不刷新；
 * - 模型 input 能力（是否支持视觉）变化也不会触发 read_img 工具可见性重算。
 *
 * 这里按 SDK 自身的 `_refreshCurrentModelFromRegistry` 语义（只替换元数据对象、
 * 不改 provider/id、不写会话文件、不产生 model_select 标记）做热更新。
 * 拿不到可替换的模型对象（模型/供应商被删除、状态形状不符）时保持原模型不动，
 * 不打断正在运行中的会话——下一次显式切换模型时仍会从 registry 取新对象。
 */
export function refreshSessionModelFromRegistry(session: any, runtime: any): boolean {
  if (!session) return false;
  const before = session.model;
  if (!before || typeof before.provider !== 'string' || typeof before.id !== 'string') {
    return false;
  }
  if (!before.provider || !before.id) return false;

  // 首选 SDK 自带入口：使用会话绑定的 ModelRuntime（与宿主共用的同一实例）
  if (typeof session._refreshCurrentModelFromRegistry === 'function') {
    try {
      session._refreshCurrentModelFromRegistry();
      return session.model !== before;
    } catch {
      // 形状变化 / 测试替身缺少内部依赖时退回下面的显式刷新
    }
  }

  if (typeof runtime?.getModel !== 'function') return false;
  let fresh: any;
  try {
    fresh = runtime.getModel(before.provider, before.id);
  } catch {
    return false;
  }
  if (!fresh || fresh === before) return false;
  const state = session.agent?.state;
  if (!state || typeof state !== 'object') return false;
  state.model = fresh;
  return true;
}
