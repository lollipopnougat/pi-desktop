import { describe, expect, it } from 'vitest';
import {
  COMMAND_KIND_ORDER,
  rankCommandItems,
  scoreCommandMatch,
  type CommandSearchItem
} from '../../src/lib/command-center';

const items: CommandSearchItem[] = [
  { id: 'session', kind: 'session', title: '修复会话切换', subtitle: 'pi-desktop' },
  { id: 'settings', kind: 'settings', title: '打开模型配置', subtitle: '设置' },
  {
    id: 'file',
    kind: 'file',
    title: 'CommandCenter.tsx',
    subtitle: 'src/components/command/CommandCenter.tsx'
  },
  {
    id: 'action',
    kind: 'action',
    title: '新建会话',
    subtitle: '创建新会话',
    keywords: 'session.new'
  }
];

describe('command-center 匹配与排序', () => {
  it('空查询返回全部条目，按原始顺序', () => {
    expect(rankCommandItems('', items).map((item) => item.id)).toEqual([
      'session',
      'settings',
      'file',
      'action'
    ]);
  });

  it('多词查询要求每个词都命中，标题开头命中优先', () => {
    expect(rankCommandItems('新建 session', items).map((item) => item.id)).toEqual(['action']);
    expect(rankCommandItems('切换', items).map((item) => item.id)).toEqual(['session']);
    expect(scoreCommandMatch('', items[0])).toBe(0);
    expect(scoreCommandMatch('不存在的词', items[0])).toBeNull();
  });

  it('大小写不敏感并可命中副标题/关键词', () => {
    expect(rankCommandItems('commandcenter', items).map((item) => item.id)).toEqual(['file']);
    expect(rankCommandItems('SESSION.NEW', items).map((item) => item.id)).toEqual(['action']);
    expect(rankCommandItems('pi-desktop', items).map((item) => item.id)).toEqual(['session']);
  });

  it('limit 截断且分组顺序覆盖五类', () => {
    expect(rankCommandItems('', items, 2)).toHaveLength(2);
    expect(COMMAND_KIND_ORDER).toEqual(['action', 'settings', 'command', 'file', 'session']);
  });
});
