import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: any[]) => any>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: any[]) => any) => {
      handlers.set(channel, fn);
    }
  }
}));

vi.mock('../../electron/provider-config', () => ({
  getAgentDir: () => '/tmp/agent',
  readProviderConfig: vi.fn(() => ({})),
  saveProviderConfig: vi.fn(async () => {}),
  removeProviderConfig: vi.fn(async () => {})
}));

vi.mock('../../electron/classifier-config', () => ({
  readClassifierConfig: vi.fn(() => ({ models: [] }))
}));

import { registerModelIpc } from '../../electron/ipc/model-ipc';
import { saveProviderConfig, removeProviderConfig } from '../../electron/provider-config';

describe('模型元数据刷新 IPC', () => {
  const callOrder: string[] = [];
  let resync = vi.fn(() => 0);
  const modelRuntime = {
    refresh: vi.fn(async () => {
      callOrder.push('refresh');
    }),
    getProviders: vi.fn(() => []),
    getModels: vi.fn(() => [])
  };

  beforeEach(() => {
    handlers.clear();
    callOrder.length = 0;
    resync = vi.fn(() => {
      callOrder.push('resync');
      return 0;
    });
    modelRuntime.refresh.mockClear();
    registerModelIpc({
      modelRuntime,
      resyncSessionModelMetadata: resync
    } as any);
  });

  it('刷新供应商清单后热更新已有会话模型元数据', async () => {
    const res = await handlers.get('pi:refreshProviders')!({});
    expect(res.ok).toBe(true);
    expect(modelRuntime.refresh).toHaveBeenCalledWith({ allowNetwork: true });
    expect(callOrder).toEqual(['refresh', 'resync']);
  });

  it('保存自定义 provider 后先 refresh 再热更新会话', async () => {
    await handlers.get('pi:saveProvider')!({}, { name: 'custom', baseUrl: 'http://x', models: [] });
    expect(saveProviderConfig).toHaveBeenCalled();
    expect(modelRuntime.refresh).toHaveBeenCalledWith({ allowNetwork: false });
    expect(callOrder).toEqual(['refresh', 'resync']);
  });

  it('删除自定义 provider 后先 refresh 再热更新会话', async () => {
    await handlers.get('pi:removeProvider')!({}, 'custom');
    expect(removeProviderConfig).toHaveBeenCalledWith('custom');
    expect(modelRuntime.refresh).toHaveBeenCalledWith({ allowNetwork: false });
    expect(callOrder).toEqual(['refresh', 'resync']);
  });
});
