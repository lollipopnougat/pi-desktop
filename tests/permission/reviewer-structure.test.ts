import { describe, it, expect } from 'vitest';
import {
  buildReviewRequest,
  extractReplyAnnotations
} from '../../electron/permission/reviewer/context';

describe('reviewer 结构化证据', () => {
  it('提取用户消息中的回复批注', () => {
    const annotations = extractReplyAnnotations([
      {
        role: 'user',
        content: '请处理\n\n### 对话引用批注\n> 要删除 dist 目录吗？\n- 用户批注：可以删除'
      }
    ]);
    expect(annotations).toHaveLength(1);
    expect(annotations[0].quote).toContain('dist');
    expect(annotations[0].annotation).toContain('可以删除');
  });

  it('评审请求包含历史结果与 git 证据段', () => {
    const request = buildReviewRequest({
      action: {
        toolName: 'bash',
        input: { command: 'rm -rf dist' },
        cwd: '/tmp',
        danger: { category: 'disk-write' } as any
      },
      messages: [{ role: 'user', content: '清理构建产物' }],
      agentsMd: '',
      history: [
        {
          actor: 'user',
          outcome: 'denied',
          toolName: 'bash',
          preview: 'rm -rf src',
          rationale: '别动源码'
        }
      ],
      gitEvidence: '## main\n M src/a.ts'
    });
    expect(request.historyText).toContain('别动源码');
    expect(request.gitText).toContain('M src/a.ts');
    expect(request.userMessage).toContain('M src/a.ts');
  });
});
