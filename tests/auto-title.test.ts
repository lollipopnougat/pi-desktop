import { describe, it, expect } from 'vitest';
import { maybeGenerateSessionTitle, sanitizeGeneratedTitle } from '../electron/auto-title';

describe('auto-title', () => {
  it('清洗标题：去前缀、引号、换行与截断', () => {
    expect(sanitizeGeneratedTitle('标题： "修复登录 bug"\n补充说明')).toBe('修复登录 bug');
    expect(sanitizeGeneratedTitle('a'.repeat(50)).length).toBeLessThanOrEqual(24);
  });

  it('仅有自动生成标题时写入 sessionName，且每个会话只尝试一次', async () => {
    let name: string | undefined;
    const session: any = {
      sessionName: undefined,
      messages: [
        { role: 'user', content: '帮我修一下登录页面的 bug' },
        { role: 'assistant', content: '好的，我先看登录组件。' }
      ],
      model: { id: 'm' },
      setSessionName(value: string) {
        name = value;
      }
    };
    const title = await maybeGenerateSessionTitle({
      session,
      complete: async () => '修复登录页 bug'
    });
    expect(title).toBe('修复登录页 bug');
    expect(name).toBe('修复登录页 bug');
    expect(
      await maybeGenerateSessionTitle({ session, complete: async () => '再来一次' })
    ).toBeNull();
  });

  it('用户已命名会话不覆盖', async () => {
    let called = false;
    const session: any = {
      sessionName: '我的标题',
      messages: [{ role: 'user', content: 'hi' }],
      setSessionName: () => {
        called = true;
      }
    };
    expect(await maybeGenerateSessionTitle({ session, complete: async () => 'x' })).toBeNull();
    expect(called).toBe(false);
  });
});
