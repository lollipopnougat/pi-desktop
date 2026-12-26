/**
 * 工作树配置读写单测（~/.pi-desktop/worktree.json）。
 *
 * 约定：缺失/损坏/类型不对一律回退默认值（不抛错）；写入为白名单增量 patch，
 * 落盘后重新读出（设置页据此回填）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  DEFAULT_WORKTREE_CONFIG,
  getWorktreeConfigPath,
  normalizeWorktreeConfig,
  readWorktreeConfig,
  writeWorktreeConfig
} from '../../electron/worktree/config';

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-config-'));
  file = path.join(dir, 'nested', 'worktree.json');
  process.env.PI_WORKTREE_CONFIG = file;
});

afterEach(() => {
  delete process.env.PI_WORKTREE_CONFIG;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('normalizeWorktreeConfig', () => {
  it('非法输入回退默认值', () => {
    expect(normalizeWorktreeConfig(null)).toEqual(DEFAULT_WORKTREE_CONFIG);
    expect(normalizeWorktreeConfig('nope')).toEqual(DEFAULT_WORKTREE_CONFIG);
    expect(normalizeWorktreeConfig({})).toEqual(DEFAULT_WORKTREE_CONFIG);
    expect(
      normalizeWorktreeConfig({ root: 42, fetchBeforeCreate: 'yes', askBeforeDelete: 1 })
    ).toEqual(DEFAULT_WORKTREE_CONFIG);
  });

  it('root 去空白；布尔字段保留', () => {
    const cfg = normalizeWorktreeConfig({
      root: '  ~/wt-root  ',
      fetchBeforeCreate: true,
      askBeforeDelete: false
    });
    expect(cfg).toEqual({ root: '~/wt-root', fetchBeforeCreate: true, askBeforeDelete: false });
  });
});

describe('readWorktreeConfig', () => {
  it('文件不存在时返回默认值', () => {
    expect(readWorktreeConfig()).toEqual(DEFAULT_WORKTREE_CONFIG);
  });

  it('文件损坏（非法 JSON）时返回默认值而不抛错', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ this is not json', 'utf-8');
    expect(readWorktreeConfig()).toEqual(DEFAULT_WORKTREE_CONFIG);
  });

  it('未知字段被丢弃，已知字段保留', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ askBeforeDelete: false, nope: 1 }), 'utf-8');
    expect(readWorktreeConfig()).toEqual({ ...DEFAULT_WORKTREE_CONFIG, askBeforeDelete: false });
  });
});

describe('writeWorktreeConfig', () => {
  it('增量写入：只改传入字段，其余保持', () => {
    writeWorktreeConfig({ root: '/opt/worktrees' });
    const next = writeWorktreeConfig({ fetchBeforeCreate: true });

    expect(next).toEqual({
      ...DEFAULT_WORKTREE_CONFIG,
      root: '/opt/worktrees',
      fetchBeforeCreate: true
    });
    expect(readWorktreeConfig()).toEqual(next);
  });

  it('自动创建父目录，并可清空 root / 关闭确认', () => {
    writeWorktreeConfig({ root: '/opt/worktrees' });
    expect(fs.existsSync(file)).toBe(true);
    expect(writeWorktreeConfig({ root: '', askBeforeDelete: false })).toMatchObject({
      root: '',
      askBeforeDelete: false
    });
  });

  it('忽略未知字段（不写进文件）', () => {
    writeWorktreeConfig({ nope: true } as never);
    expect(Object.keys(readWorktreeConfig()).sort()).toEqual(
      Object.keys(DEFAULT_WORKTREE_CONFIG).sort()
    );
  });

  it('配置文件路径可被 PI_WORKTREE_CONFIG 重定向（测试用）', () => {
    expect(getWorktreeConfigPath()).toBe(file);
  });
});
