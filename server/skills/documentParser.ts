import mammoth from 'mammoth';
import { extractText } from 'unpdf';

export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024; // 8 MB raw file cap
export const MAX_EXTRACTED_CHARS = 120_000;

export type SupportedDocumentFormat = 'txt' | 'md' | 'csv' | 'log' | 'docx' | 'pdf';

const SUPPORTED_EXTENSIONS = new Set<SupportedDocumentFormat>(['txt', 'md', 'csv', 'log', 'docx', 'pdf']);

export class DocumentParseError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'DocumentParseError';
    this.statusCode = statusCode;
  }
}

export interface ParsedDocumentResult {
  fileName: string;
  format: SupportedDocumentFormat;
  fileSize: number;
  text: string;
  pageCount?: number;
  warnings: string[];
}

export function sanitizeDocumentFileName(rawName: string): string {
  const base = rawName.split(/[\\/]/).pop() || 'document.txt';
  const cleaned = base
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 160);
  if (!cleaned || cleaned === '.' || cleaned === '..' || /^_+$/.test(cleaned)) {
    return 'document.txt';
  }
  return cleaned;
}

export function detectDocumentExtension(fileName: string): SupportedDocumentFormat {
  const parts = fileName.toLowerCase().split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1] : '';
  if (!SUPPORTED_EXTENSIONS.has(ext as SupportedDocumentFormat)) {
    throw new DocumentParseError(
      `不支持的文件格式「.${ext || '未知'}」。仅支持 .docx（Word）、.pdf（PDF）及 .txt / .md / .csv / .log 文本文件。`
    );
  }
  return ext as SupportedDocumentFormat;
}

function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_CHARS);
}

function decodeBase64Payload(rawBase64: string): Buffer {
  const trimmed = rawBase64.trim();
  const commaIdx = trimmed.indexOf(',');
  const pureBase64 = trimmed.startsWith('data:') && commaIdx !== -1 ? trimmed.slice(commaIdx + 1) : trimmed;
  if (!pureBase64) {
    throw new DocumentParseError('上传的文件内容为空');
  }
  // Rough pre-check before allocating full Buffer (base64 expands ~4/3)
  if (pureBase64.length > Math.ceil((MAX_DOCUMENT_BYTES * 4) / 3) + 128) {
    throw new DocumentParseError('文件体积超过 8 MB 限制，请压缩或拆分后再上传', 413);
  }
  const buf = Buffer.from(pureBase64, 'base64');
  if (buf.length === 0) {
    throw new DocumentParseError('无法解码文件内容（无效的 Base64 数据）');
  }
  if (buf.length > MAX_DOCUMENT_BYTES) {
    throw new DocumentParseError('文件体积超过 8 MB 限制，请压缩或拆分后再上传', 413);
  }
  return buf;
}

export async function parseUploadedDocument(params: {
  fileName: string;
  fileBase64?: string;
  buffer?: Buffer;
}): Promise<ParsedDocumentResult> {
  const safeName = sanitizeDocumentFileName(params.fileName || 'document.txt');
  const format = detectDocumentExtension(safeName);
  const buffer = params.buffer ?? decodeBase64Payload(String(params.fileBase64 || ''));

  if (buffer.length > MAX_DOCUMENT_BYTES) {
    throw new DocumentParseError('文件体积超过 8 MB 限制，请压缩或拆分后再上传', 413);
  }

  const warnings: string[] = [];

  if (format === 'docx') {
    // ZIP/OOXML magic header check: PK\x03\x04
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new DocumentParseError('Word (.docx) 文件头校验失败：请上传标准 .docx 文档（不支持旧版 .doc 二进制或伪装文件）');
    }
    try {
      const result = await mammoth.extractRawText({ buffer });
      for (const m of result.messages || []) {
        if (m.message) warnings.push(m.message);
      }
      const text = normalizeExtractedText(result.value || '');
      if (!text) {
        throw new DocumentParseError('Word 文档中未提取到有效文本内容（可能仅包含图片）');
      }
      return {
        fileName: safeName,
        format,
        fileSize: buffer.length,
        text,
        warnings,
      };
    } catch (err) {
      if (err instanceof DocumentParseError) throw err;
      throw new DocumentParseError(`Word (.docx) 解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (format === 'pdf') {
    // PDF magic header check: %PDF-
    const header = buffer.subarray(0, 8).toString('ascii');
    if (!header.includes('%PDF-')) {
      throw new DocumentParseError('PDF 文件头校验失败：请上传合法的 PDF 文档');
    }
    try {
      const extracted = await extractText(new Uint8Array(buffer), { mergePages: true });
      const rawText = Array.isArray(extracted.text) ? extracted.text.join('\n\n') : String(extracted.text || '');
      const text = normalizeExtractedText(rawText);
      if (!text) {
        throw new DocumentParseError('PDF 文档中未提取到可选中文本（扫描件 PDF 暂需 OCR 转换后再上传）');
      }
      return {
        fileName: safeName,
        format,
        fileSize: buffer.length,
        text,
        pageCount: typeof extracted.totalPages === 'number' ? extracted.totalPages : undefined,
        warnings,
      };
    } catch (err) {
      if (err instanceof DocumentParseError) throw err;
      throw new DocumentParseError(`PDF 解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Plain text formats (.txt, .md, .csv, .log)
  const text = normalizeExtractedText(buffer.toString('utf8'));
  if (!text) {
    throw new DocumentParseError('文本文件内容为空');
  }
  return {
    fileName: safeName,
    format,
    fileSize: buffer.length,
    text,
    warnings,
  };
}
