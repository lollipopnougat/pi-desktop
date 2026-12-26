/**
 * 受管工作树注册表单测（~/.pi-desktop/worktrees.json）。
 *
 * 只登记 pi-desktop 创建的 worktree；缺失/损坏回退空列表；同路径去重；
 * 列表查询过滤已不存在目录并顺手清理失效记录。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  addManagedWorktree,
  getWorktreeRegistryPath,
  listExistingManagedWorktrees,
  normalizeManagedWorktree,
  readManagedWorktrees,
  removeManagedWorktree
} from '../../electron/worktree/registry';

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-registry-'));
  file = path.join(dir, 'nested', 'worktrees.json');
  process.env.PI_WORKTREE_REGISTRY = file;
});

afterEach(() => {
  delete process.env.PI_WORKTREE_REGISTRY;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('normalizeManagedWorktree', () => {
  it('缺 path/repoRoot 返回 null', () => {
    expect(normalizeManagedWorktree(null)).toBeNull();
    expect(normalizeManagedWorktree({ repoRoot: '/repo' })).toBeNull();
    expect(normalizeManagedWorktree({ path: '/wt' })).toBeNull();
    expect(normalizeManagedWorktree({ path: '  ', repoRoot: '/repo' })).toBeNull();
  });

  it('归一化路径，非法 createdAt 归零', () => {
    const entry = normalizeManagedWorktree({
      path: path.join(dir, 'wt'),
      repoRoot: path.join(dir, 'repo'),
      branch: ' feature/x ',
      createdAt: 'nope'
    });
    expect(entry).toEqual({
      path: path.resolve(dir, 'wt'),
      repoRoot: path.resolve(dir, 'repo'),
      branch: 'feature/x',
      createdAt: 0
    });
  });
});

describe('readManagedWorktrees', () => {
  it('文件不存在/损坏时返回空数组', () => {
    expect(readManagedWorktrees()).toEqual([]);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ broken', 'utf-8');
    expect(readManagedWorktrees()).toEqual([]);
  });

  it('兼容裸数组形态，按路径去重', () => {
    const wt = path.join(dir, 'wt');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify([
        { path: wt, repoRoot: path.join(dir, 'repo'), branch: 'a' },
        { path: wt, repoRoot: path.join(dir, 'repo'), branch: 'b' }
      ]),
      'utf-8'
    );
    const list = readManagedWorktrees();
    expect(list).toHaveLength(1);
    expect(list[0].branch).toBe('a');
  });
});

describe('addManagedWorktree / removeManagedWorktree', () => {
  it('登记、落盘、同路径覆盖', () => {
    const wt = path.join(dir, 'wt');
    const repo = path.join(dir, 'repo');
    addManagedWorktree({ path: wt, repoRoot: repo, branch: 'main', createdAt: 100 });
    const list = addManagedWorktree({ path: wt, repoRoot: repo, branch: 'dev', createdAt: 200 });
    expect(list).toHaveLength(1);
    expect(list[0].branch).toBe('dev');
    expect(list[0].createdAt).toBe(200);
    expect(readManagedWorktrees()).toEqual(list);
  });

  it('删除存在的记录；删除不存在的路径不改动文件', () => {
    const wt = path.join(dir, 'wt');
    addManagedWorktree({ path: wt, repoRoot: path.join(dir, 'repo'), branch: 'main' });
    removeManagedWorktree(path.join(dir, 'other'));
    expect(readManagedWorktrees()).toHaveLength(1);
    expect(removeManagedWorktree(wt)).toEqual([]);
    expect(readManagedWorktrees()).toEqual([]);
  });

  it('注册表路径可被 PI_WORKTREE_REGISTRY 重定向', () => {
    expect(getWorktreeRegistryPath()).toBe(file);
  });
});

describe('listExistingManagedWorktrees', () => {
  it('过滤并清理目录已不存在的记录', () => {
    const keep = path.join(dir, 'keep');
    const gone = path.join(dir, 'gone');
    fs.mkdirSync(keep, { recursive: true });
    const repo = path.join(dir, 'repo');
    addManagedWorktree({ path: keep, repoRoot: repo, branch: 'keep' });
    addManagedWorktree({ path: gone, repoRoot: repo, branch: 'gone' });

    const list = listExistingManagedWorktrees();
    expect(list.map((item) => item.path)).toEqual([path.resolve(keep)]);
    expect(readManagedWorktrees().map((item) => item.path)).toEqual([path.resolve(keep)]);
  });
});
