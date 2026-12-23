/**
 * 中断提醒内联扩展：上一轮被用户中止（aborted）后，下一条用户消息前注入一条隐藏的
 * custom message（display:false，模型可见、UI 不显示），提醒模型上一轮没有完成，
 * 先核对当前状态再继续，避免把未执行的步骤当成已完成。
 *
 * 只对 abort 生效；普通 API/网络错误不注入（失败状态由 TurnFailedCard 展示并由用户决定重试）。
 */
import type { InlineExtension } from '@earendil-works/pi-coding-agent';

export const INTERRUPTION_REMINDER_TYPE = 'interruption-reminder';

export const INTERRUPTION_REMINDER_TEXT = [
  '<system-reminder>',
  '上一轮对话被用户中断（aborted），上一轮的任务可能没有执行完，也可能只完成了一部分。',
  '继续之前请先检查当前工作区/文件与任务清单的实际状态：不要重复已经成功的步骤，',
  '也不要假设未确认的步骤已经完成；如有不确定，先说明并核实，再继续完成用户的目标。',
  '</system-reminder>'
].join('\n');

function isAbortedAssistantMessage(message: unknown): boolean {
  if (!message || typeof message !== 'object') return false;
  const record = message as Record<string, unknown>;
  if (record.role !== 'assistant') return false;
  if (record.stopReason === 'aborted') return true;
  return (
    typeof record.errorMessage === 'string' &&
    /\b(aborted|abort|cancelled|canceled)\b/i.test(record.errorMessage)
  );
}

export function interruptionExtensionFactory(): InlineExtension {
  return {
    name: 'interruption-reminder',
    hidden: true,
    factory: (pi) => {
      let pendingReminder = false;

      pi.on('agent_end', (event) => {
        try {
          const messages = Array.isArray(event.messages) ? event.messages : [];
          if (messages.some(isAbortedAssistantMessage)) {
            pendingReminder = true;
          }
        } catch {
          /* ignore */
        }
      });

      pi.on('before_agent_start', (event) => {
        if (!pendingReminder) return undefined;
        // 只在下一次真实用户输入时提醒；goal 自动续跑等 custom run 不消费提醒
        if (!('messageType' in event) || event.messageType !== 'user') return undefined;
        pendingReminder = false;
        return {
          message: {
            customType: INTERRUPTION_REMINDER_TYPE,
            content: INTERRUPTION_REMINDER_TEXT,
            display: false
          }
        };
      });
    }
  };
}
