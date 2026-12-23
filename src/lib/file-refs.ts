/** `path/to/file.ts:12` 或 `path/to/file.ts:12-30` 形式的文件行号引用（仅用于对话里的行内代码）。 */

export interface FileRefMatch {
  path: string;
  lineStart: number;
  lineEnd: number;
}

const FILE_REF_EXTS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'md',
  'markdown',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'cs',
  'css',
  'scss',
  'less',
  'html',
  'htm',
  'vue',
  'svelte',
  'sh',
  'bash',
  'zsh',
  'yml',
  'yaml',
  'toml',
  'ini',
  'xml',
  'sql',
  'txt',
  'patch',
  'diff',
  'rb',
  'php',
  'swift'
]);

const FILE_REF_RE = /^([^\s:]+\.[A-Za-z][A-Za-z0-9]{0,9}):(\d+)(?:-(\d+))?$/;

export function parseFileRef(text: string): FileRefMatch | null {
  const match = FILE_REF_RE.exec(text.trim());
  if (!match) return null;
  const ext = match[1].split('.').pop()?.toLowerCase() ?? '';
  if (!FILE_REF_EXTS.has(ext)) return null;
  const lineStart = Number(match[2]);
  const lineEnd = Number(match[3] || match[2]);
  if (!Number.isFinite(lineStart) || !Number.isFinite(lineEnd)) return null;
  if (lineStart < 1 || lineEnd < lineStart) return null;
  return { path: match[1], lineStart, lineEnd };
}
