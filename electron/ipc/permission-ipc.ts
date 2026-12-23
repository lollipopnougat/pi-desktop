/**
 * 权限沙箱 IPC：
 * - pi:getPermissionPolicy / pi:setPermissionPolicy：查询/设置策略（立即生效）
 * - pi:getAutoSafeConfig / pi:setAutoSafeConfig：查询/设置 auto-safe 自定义白名单
 * - pi:getClassifierApprovalConfig / pi:setClassifierApprovalConfig：查询/设置决策模型自动审批配置
 * - pi:getReviewerApprovalConfig / pi:setReviewerApprovalConfig：查询/设置「帮我审批」评审员配置
 * - pi:getRecentPermissionReviews：拉最近的评审结论（切换会话/刷新后主动补一次）
 * - pi:permissionResponse：渲染进程回传审批决策（allow / deny / allow-session / allow-rule / deny-rule，可带拒绝原因）
 * - pi:getPermissionRules / pi:setPermissionRules：查询/设置持久化权限规则（~/.pi-desktop/permission-rules.json）
 * - pi:getSessionAllowedTools / pi:clearSessionAllowedTools：查询/清空「本次会话允许」工具列表
 * - pi:permissionRequest（事件）：主进程 → 渲染进程推送审批请求
 * - pi:permissionReview（事件）：主进程 → 渲染进程推送评审结论
 */
import { ipcMain } from 'electron';
import type { PiBridge } from '../pi-bridge';
import { isPermissionPolicy } from '../permission/policy';
import { readPermissionRules, writePermissionRules } from '../permission/rules';

export function registerPermissionIpc(ctx: PiBridge) {
  ipcMain.handle('pi:getPermissionPolicy', async () => {
    return ctx.permissionController.getPolicy();
  });

  ipcMain.handle('pi:setPermissionPolicy', async (_e, policy: unknown) => {
    if (!isPermissionPolicy(policy)) {
      return { ok: false, error: 'invalid policy' };
    }
    ctx.permissionController.setPolicy(policy);
    return { ok: true, policy };
  });

  ipcMain.handle('pi:getAutoSafeConfig', async () => {
    return ctx.permissionController.getAutoSafeConfig();
  });

  ipcMain.handle('pi:setAutoSafeConfig', async (_e, config: unknown) => {
    try {
      const saved = ctx.permissionController.setAutoSafeConfig(config);
      // 同步持久化到 ui-config.json（策略字段之外的白名单字段）
      const { readUiSettingsForMain, writeUiSettingsForMain } = await import('./settings-ipc');
      const current = readUiSettingsForMain();
      writeUiSettingsForMain({ ...current, permissionAutoSafeConfig: saved });
      return { ok: true, config: saved };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle('pi:getClassifierApprovalConfig', async () => {
    return ctx.permissionController.getClassifierConfig();
  });

  ipcMain.handle('pi:setClassifierApprovalConfig', async (_e, config: unknown) => {
    try {
      const saved = ctx.permissionController.setClassifierConfig(config);
      // 同步持久化到 ui-config.json（与 permissionAutoSafeConfig 同一条路径）
      const { readUiSettingsForMain, writeUiSettingsForMain } = await import('./settings-ipc');
      const current = readUiSettingsForMain();
      writeUiSettingsForMain({ ...current, permissionClassifierConfig: saved });
      return { ok: true, config: saved };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle('pi:getRecentPermissionReviews', async () => {
    return ctx.permissionController.getRecentReviews();
  });

  ipcMain.handle('pi:getReviewerApprovalConfig', async () => {
    return ctx.permissionController.getReviewerConfig();
  });

  ipcMain.handle('pi:setReviewerApprovalConfig', async (_e, config: unknown) => {
    try {
      const saved = ctx.permissionController.setReviewerConfig(config);
      // 同步持久化到 ui-config.json（与 permissionClassifierConfig 同一条路径）
      const { readUiSettingsForMain, writeUiSettingsForMain } = await import('./settings-ipc');
      const current = readUiSettingsForMain();
      writeUiSettingsForMain({ ...current, permissionReviewerConfig: saved });
      return { ok: true, config: saved };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    'pi:permissionResponse',
    async (_e, payload: { id?: string; decision?: string; denyReason?: string } | null) => {
      const id = payload?.id;
      const decision = payload?.decision;
      if (
        typeof id !== 'string' ||
        (decision !== 'allow' &&
          decision !== 'deny' &&
          decision !== 'allow-session' &&
          decision !== 'allow-rule' &&
          decision !== 'deny-rule')
      ) {
        return { ok: false, error: 'invalid payload' };
      }
      // 按请求 id 回到所属槽的控制器：后台会话的审批不能落到焦点槽上
      const ok = ctx.resolvePermissionRequest(id, decision, payload?.denyReason);
      return { ok };
    }
  );

  ipcMain.handle('pi:getPermissionRules', async () => {
    return readPermissionRules();
  });

  ipcMain.handle('pi:setPermissionRules', async (_e, rules: unknown) => {
    try {
      if (!Array.isArray(rules)) return { ok: false, error: 'invalid rules' };
      const saved = writePermissionRules(rules);
      return { ok: true, rules: saved };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // 本会话内已选择「本次会话允许」的工具名列表（切换会话后自动清空）
  ipcMain.handle('pi:getSessionAllowedTools', async () => {
    return ctx.permissionController.getSessionAllowedTools();
  });

  // 手动撤销「本次会话允许」状态（恢复逐次审批）
  ipcMain.handle('pi:clearSessionAllowedTools', async () => {
    ctx.permissionController.clearSessionAllowedTools();
    return { ok: true };
  });
}
