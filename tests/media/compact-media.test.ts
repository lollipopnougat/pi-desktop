import { describe, expect, it, vi } from 'vitest';
import { generateSummaryWithUsage, serializeConversation } from '@earendil-works/pi-coding-agent';

// 1x1 透明 PNG
const VALID_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const textOnlyModel = {
  id: 'text-only',
  name: 'Text Only',
  provider: 'test',
  api: 'openai-completions',
  baseUrl: 'http://localhost',
  contextWindow: 128_000,
  maxTokens: 4_096,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
} as any;

describe('compact 媒体能力投影', () => {
  it('serializeConversation 只保留文本，不携带图片 base64 数据', () => {
    const serialized = serializeConversation([
      {
        role: 'user',
        content: [
          { type: 'text', text: '看看这张截图' },
          { type: 'image', data: VALID_PNG, mimeType: 'image/png' }
        ],
        timestamp: 1
      },
      {
        role: 'toolResult',
        toolCallId: 't1',
        toolName: 'read',
        content: [
          { type: 'text', text: '图片读取结果' },
          { type: 'image', data: VALID_PNG, mimeType: 'image/png' }
        ],
        isError: false,
        timestamp: 2
      }
    ] as any);

    expect(serialized).toContain('看看这张截图');
    expect(serialized).toContain('图片读取结果');
    expect(serialized).not.toContain(VALID_PNG);
  });

  it('不支视觉的模型做 compact：摘要请求里只有文本，没有 image 块', async () => {
    let capturedContext: any;
    const streamFn = vi.fn(async (_model: any, context: any) => {
      capturedContext = context;
      return {
        result: async () => ({
          role: 'assistant',
          content: [{ type: 'text', text: '## Goal\n测试摘要' }],
          stopReason: 'stop',
          api: textOnlyModel.api,
          provider: textOnlyModel.provider,
          model: textOnlyModel.id,
          usage: {
            input: 10,
            output: 5,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 15,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
          },
          timestamp: Date.now()
        })
      };
    });

    const result = await generateSummaryWithUsage(
      [
        {
          role: 'user',
          content: [
            { type: 'text', text: '先看截图再继续' },
            { type: 'image', data: VALID_PNG, mimeType: 'image/png' }
          ],
          timestamp: 1
        }
      ] as any,
      textOnlyModel,
      0,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'off',
      streamFn as any
    );

    expect(result.text).toContain('## Goal');
    expect(streamFn).toHaveBeenCalledTimes(1);
    const requestText = JSON.stringify(capturedContext);
    expect(requestText).toContain('先看截图再继续');
    expect(requestText).not.toContain(VALID_PNG);
    expect(requestText).not.toContain('"type":"image"');
  });

  it('支持视觉的模型做 compact 时同样发送纯文本摘要请求（不浪费视觉 token）', async () => {
    const streamFn = vi.fn(async () => ({
      result: async () => ({
        role: 'assistant',
        content: [{ type: 'text', text: 'summary' }],
        stopReason: 'stop',
        api: textOnlyModel.api,
        provider: textOnlyModel.provider,
        model: textOnlyModel.id,
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        },
        timestamp: Date.now()
      })
    }));

    const visionModel = { ...textOnlyModel, id: 'vision', input: ['text', 'image'] };
    await generateSummaryWithUsage(
      [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'hello' },
            { type: 'image', data: VALID_PNG, mimeType: 'image/png' }
          ],
          timestamp: 1
        }
      ] as any,
      visionModel as any,
      0,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'off',
      streamFn as any
    );

    const context = (streamFn.mock.calls[0] as any[])[1];
    expect(JSON.stringify(context)).not.toContain(VALID_PNG);
  });
});
