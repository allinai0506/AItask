/**
 * Safe client-side CSV and JSON export utilities.
 * Neutralizes spreadsheet formula injection (=, +, -, @, tab, CR) on CSV cells.
 */

function neutralizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildSafeCsv(headers: string[], rows: Array<Array<unknown>>, preambleLines?: string[]): string {
  const lines: string[] = [];
  if (preambleLines && preambleLines.length > 0) {
    for (const line of preambleLines) {
      lines.push(neutralizeCsvCell(line));
    }
  }
  lines.push(headers.map((h) => neutralizeCsvCell(h)).join(','));
  for (const row of rows) {
    lines.push(row.map((cell) => neutralizeCsvCell(cell)).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

export function triggerFileDownload(fileName: string, content: string, mimeType: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildExportWatermarkPreamble(meta: {
  actorName?: string;
  actorEmail?: string;
  classification?: string;
  scopeLabel?: string;
}): string[] {
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const who = [meta.actorName || '受控用户', meta.actorEmail || ''].filter(Boolean).join(' / ');
  const cls = meta.classification || '内部受控';
  const scope = meta.scopeLabel ? ` | 范围: ${meta.scopeLabel}` : '';
  return [
    `# HAFlow 防泄密追踪水印 | 导出人: ${who} | 时间: ${stamp} UTC | 密级: ${cls}${scope} | 严禁擅自外传`,
  ];
}

export function downloadCsvFile(
  fileName: string,
  headers: string[],
  rows: Array<Array<unknown>>,
  preambleLines?: string[]
): void {
  const csv = buildSafeCsv(headers, rows, preambleLines);
  triggerFileDownload(fileName, csv, 'text/csv;charset=utf-8;');
}

export function downloadJsonFile(
  fileName: string,
  payload: unknown,
  watermarkMeta?: { actorName?: string; actorEmail?: string; classification?: string; scopeLabel?: string }
): void {
  const wrapped = watermarkMeta
    ? {
        _watermark: {
          system: 'HAFlow Enterprise',
          exportedBy: watermarkMeta.actorName || '受控用户',
          exportedEmail: watermarkMeta.actorEmail || '',
          exportedAt: new Date().toISOString(),
          classification: watermarkMeta.classification || '内部受控',
          scope: watermarkMeta.scopeLabel || '',
          notice: '受控企业导出文件，含防泄密溯源标识，严禁未授权转发',
        },
        data: payload,
      }
    : payload;
  const json = JSON.stringify(wrapped, null, 2);
  triggerFileDownload(fileName, json, 'application/json;charset=utf-8;');
}
