/**
 * 工作树目标路径解析单测。
 *
 * 不变量：默认落在仓库同级 `<repo>-worktrees/<branch>`；配置 root 后落在
 * `<root>/<repo>-worktrees/<branch>`（按仓库名隔离）；root 必须是绝对路径（支持 ~）。
 */
import { describe, expect, it } from 'vitest';
import os from 'os';
import path from 'path';
import { expandHomePath, resolveWorktreeTarget } from '../../electron/worktree/paths';

describe('expandHomePath', () => {
  const home = path.join(os.tmpdir(), 'fake-home');

  it('展开 ~、~/ 与 ~\\', () => {
    expect(expandHomePath('~', home)).toBe(home);
    expect(expandHomePath('~/worktrees', home)).toBe(path.join(home, 'worktrees'));
    expect(expandHomePath('~\\worktrees', home)).toBe(path.join(home, 'worktrees'));
  });

  it('其余路径去空白后原样返回', () => {
    expect(expandHomePath('  /opt/wt  ', home)).toBe('/opt/wt');
    expect(expandHomePath('~/../x', home)).toBe(path.join(home, '..', 'x'));
  });
});

describe('resolveWorktreeTarget', () => {
  const repoRoot = path.join(os.tmpdir(), 'projects', 'my-app');

  it('默认：仓库同级的 <repo>-worktrees/<branch>', () => {
    const result = resolveWorktreeTarget(repoRoot, 'feature/login', '');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.baseDir).toBe(path.join(path.dirname(repoRoot), 'my-app-worktrees'));
    expect(result.path).toBe(path.join(result.baseDir, 'feature-login'));
  });

  it('自定义绝对 root：<root>/<repo>-worktrees/<branch>', () => {
    const root = path.join(os.tmpdir(), 'custom-wt');
    const result = resolveWorktreeTarget(repoRoot, 'main', root);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.baseDir).toBe(path.join(root, 'my-app-worktrees'));
    expect(result.path).toBe(path.join(result.baseDir, 'main'));
  });

  it('相对 root 拒绝', () => {
    const result = resolveWorktreeTarget(repoRoot, 'main', 'relative/root');
    expect(result).toEqual({ ok: false, error: 'invalid worktree root' });
  });

  it('反斜杠分支名也替换为 -', () => {
    const result = resolveWorktreeTarget(repoRoot, 'a\\b', '');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(path.basename(result.path)).toBe('a-b');
  });
});
