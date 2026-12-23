import { describe, expect, it } from 'vitest';
import { parseFileRef } from '../../src/lib/file-refs';

describe('file:line 引用解析', () => {
  it('解析单行与行范围', () => {
    expect(parseFileRef('src/app.ts:12')).toEqual({
      path: 'src/app.ts',
      lineStart: 12,
      lineEnd: 12
    });
    expect(parseFileRef('electron/main.ts:3-9')).toEqual({
      path: 'electron/main.ts',
      lineStart: 3,
      lineEnd: 9
    });
  });

  it('不接受无行号、非白名单扩展名与非法行范围', () => {
    expect(parseFileRef('src/app.ts')).toBeNull();
    expect(parseFileRef('console.log:1')).toBeNull();
    expect(parseFileRef('foo.unknown:1')).toBeNull();
    expect(parseFileRef('src/app.ts:0')).toBeNull();
    expect(parseFileRef('src/app.ts:9-3')).toBeNull();
    expect(parseFileRef('a b.ts:1')).toBeNull();
  });
});
