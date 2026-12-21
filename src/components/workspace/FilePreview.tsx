import { useMemo } from 'react';
import { t } from '../../i18n/zh';

interface FilePreviewProps {
  filePath: string;
  content: string;
}

interface CsvTable {
  headers: string[];
  rows: string[][];
}

/** 简单 CSV 解析：支持双引号包裹、逗号与换行；最多预览 200 行，避免大文件卡顿 */
function parseCsv(content: string): CsvTable {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && content[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      if (rows.length >= 201) break;
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const [headers = [], ...rest] = rows;
  return { headers, rows: rest.slice(0, 200) };
}

const MAX_PREVIEW_CHARS = 512 * 1024;

/**
 * 内嵌预览：Markdown 由调用方使用 Markdown 组件渲染，这里覆盖 JSON（格式化）/
 * CSV（表格）/ HTML（沙箱 iframe，无脚本权限）/ SVG（img 安全渲染）。
 * 超大文件只预览前 512KB；二进制文件不走这里。
 */
export default function FilePreview({ filePath, content }: FilePreviewProps) {
  const lower = filePath.toLowerCase();
  const isJson = lower.endsWith('.json');
  const isCsv = lower.endsWith('.csv') || lower.endsWith('.tsv');
  const isHtml = lower.endsWith('.html') || lower.endsWith('.htm');
  const isSvg = lower.endsWith('.svg');
  const truncated = content.length > MAX_PREVIEW_CHARS;
  const previewContent = truncated ? content.slice(0, MAX_PREVIEW_CHARS) : content;

  const jsonText = useMemo(() => {
    if (!isJson) return { ok: false, text: '' };
    try {
      return { ok: true, text: JSON.stringify(JSON.parse(previewContent), null, 2) };
    } catch {
      return { ok: false, text: '' };
    }
  }, [previewContent, isJson]);

  const csv = useMemo(() => (isCsv ? parseCsv(previewContent) : null), [previewContent, isCsv]);
  const truncatedNotice = truncated ? (
    <div className="shrink-0 border-b border-od-border bg-od-orange/10 px-3 py-1.5 text-xs text-od-orange">
      {t.preview.truncated}
    </div>
  ) : null;

  if (isHtml && !truncated) {
    return (
      <iframe
        title={t.preview.html}
        sandbox=""
        srcDoc={content}
        className="h-full w-full border-0 bg-white"
      />
    );
  }

  if (isSvg) {
    if (truncated) {
      return (
        <div className="flex h-full flex-col">
          {truncatedNotice}
          <div className="min-h-0 flex-1 overflow-auto bg-od-bg-dark p-4">
            <pre className="whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-od-text">
              {previewContent}
            </pre>
          </div>
        </div>
      );
    }
    const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`;
    return (
      <div className="flex h-full flex-col">
        {truncatedNotice}
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-white p-4">
          <img src={svgUrl} alt={filePath} className="max-h-full max-w-full object-contain" />
        </div>
      </div>
    );
  }

  if (isJson) {
    if (!jsonText.ok) {
      return (
        <div className="flex h-full flex-col">
          {truncatedNotice}
          <div className="min-h-0 flex-1 overflow-auto bg-od-bg-dark p-4 font-mono text-xs text-od-text">
            <div className="mb-2 text-od-orange">{t.preview.unsupported}</div>
            <pre className="whitespace-pre-wrap break-all">{previewContent}</pre>
          </div>
        </div>
      );
    }
    return (
      <div className="flex h-full flex-col">
        {truncatedNotice}
        <div className="min-h-0 flex-1 overflow-auto bg-od-bg-dark p-4">
          <pre className="whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-od-text">
            {jsonText.text}
          </pre>
        </div>
      </div>
    );
  }

  if (isCsv && csv) {
    return (
      <div className="flex h-full flex-col">
        {truncatedNotice}
        <div className="min-h-0 flex-1 overflow-auto bg-od-bg-dark p-3">
          <div className="mb-2 text-xs text-od-text-dim">
            {t.preview.lineCount(csv.rows.length)} · {t.preview.csv}
          </div>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                {csv.headers.map((header, index) => (
                  <th
                    key={index}
                    className="sticky top-0 border border-od-border bg-od-bg-alt px-2 py-1 text-left font-semibold text-od-text-bright"
                  >
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {csv.rows.map((row, r) => (
                <tr key={r} className="odd:bg-od-bg-alt/40">
                  {row.map((cell, c) => (
                    <td
                      key={c}
                      className="max-w-[280px] truncate border border-od-border px-2 py-1 text-od-text"
                      title={cell}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {truncatedNotice}
      <div className="min-h-0 flex-1 overflow-auto bg-od-bg-dark p-4">
        <pre className="whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-od-text">
          {previewContent}
        </pre>
      </div>
    </div>
  );
}
