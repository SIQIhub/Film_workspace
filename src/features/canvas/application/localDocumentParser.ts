import { inflateSync, unzipSync } from 'fflate';

export const LOCAL_DOCUMENT_ACCEPT = '.txt,.md,.markdown,.json,.csv,.srt,.vtt,.pdf,.docx';

const DOCUMENT_EXTENSION_RE = /\.(?:txt|md|markdown|json|csv|srt|vtt|pdf|docx)$/i;

export function isDocumentFile(file: File | null | undefined): file is File {
  if (!file) return false;
  if (file.name.toLowerCase().endsWith('.doc')) return false;
  if (
    file.type === 'application/pdf'
    || file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    || file.type.startsWith('text/')
    || file.type === 'application/json'
  ) {
    return true;
  }
  return DOCUMENT_EXTENSION_RE.test(file.name);
}

export function isDocumentFileName(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed.toLowerCase().endsWith('.doc')) return false;
  return DOCUMENT_EXTENSION_RE.test(trimmed);
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractDocxText(buffer: ArrayBuffer): string {
  try {
    const entries = unzipSync(new Uint8Array(buffer));
    const docEntry = entries['word/document.xml'];
    if (!docEntry) return '';
    const xml = new TextDecoder('utf-8').decode(docEntry);
    return decodeXmlEntities(
      xml
        .replace(/<w:tab\b[^>]*\/>/g, '\t')
        .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n')
        .replace(/<\/w:p>/g, '\n\n')
        .replace(/<[^>]+>/g, ''),
    )
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return '';
  }
}

function decodePdfLiteral(token: string): string {
  if (token.startsWith('<') && token.endsWith('>')) {
    const hex = token.slice(1, -1).replace(/\s+/g, '');
    const bytes = new Uint8Array(Math.floor(hex.length / 2));
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  if (token.startsWith('(') && token.endsWith(')')) {
    return token
      .slice(1, -1)
      .replace(/\\([0-7]{1,3})/g, (_m, oct) => String.fromCharCode(Number.parseInt(oct, 8)))
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\\(/g, '(')
      .replace(/\\\)/g, ')')
      .replace(/\\\\/g, '\\');
  }
  return '';
}

function parseToUnicodeCMap(streamText: string): Map<number, string> {
  const map = new Map<number, string>();
  const bfcharBlocks = streamText.match(/beginbfchar[\s\S]*?endbfchar/g) ?? [];
  for (const block of bfcharBlocks) {
    const pairs = block.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g) ?? [];
    for (const pair of pairs) {
      const m = pair.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
      if (!m) continue;
      const src = Number.parseInt(m[1], 16);
      const dstHex = m[2];
      let str = '';
      for (let i = 0; i + 4 <= dstHex.length; i += 4) {
        str += String.fromCharCode(Number.parseInt(dstHex.slice(i, i + 4), 16));
      }
      if (str) map.set(src, str);
    }
  }
  const bfrangeBlocks = streamText.match(/beginbfrange[\s\S]*?endbfrange/g) ?? [];
  for (const block of bfrangeBlocks) {
    const lines = block.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g) ?? [];
    for (const line of lines) {
      const m = line.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
      if (!m) continue;
      const start = Number.parseInt(m[1], 16);
      const end = Number.parseInt(m[2], 16);
      const dstStart = Number.parseInt(m[3], 16);
      for (let code = start; code <= end && code - start <= 2048; code += 1) {
        map.set(code, String.fromCodePoint(dstStart + (code - start)));
      }
    }
  }
  return map;
}

function decodeHexWithCMap(token: string, cmap: Map<number, string>): string {
  if (cmap.size === 0 || !token.startsWith('<') || !token.endsWith('>')) {
    return decodePdfLiteral(token);
  }
  const hex = token.slice(1, -1).replace(/\s+/g, '');
  if (hex.length % 4 === 0) {
    let mapped = '';
    let hit = 0;
    for (let i = 0; i < hex.length; i += 4) {
      const code = Number.parseInt(hex.slice(i, i + 4), 16);
      const ch = cmap.get(code);
      if (ch) {
        mapped += ch;
        hit += 1;
      }
    }
    if (hit > 0) return mapped;
  }
  return decodePdfLiteral(token);
}

function collectPdfTextOperators(content: string, cmap: Map<number, string>): string[] {
  const out: string[] = [];
  const blocks = content.match(/BT[\s\S]*?ET/g) ?? [content];
  for (const block of blocks) {
    const matches = block.match(/(?:\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>)\s*Tj|\[(?:\s*(?:\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>|-?\d+(?:\.\d+)?))+\s*\]\s*TJ/g);
    if (!matches) continue;
    const parts: string[] = [];
    for (const op of matches) {
      const literals = op.match(/\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>/g) ?? [];
      for (const lit of literals) {
        const decoded = lit.startsWith('<') ? decodeHexWithCMap(lit, cmap) : decodePdfLiteral(lit);
        if (decoded) parts.push(decoded);
      }
    }
    if (parts.length > 0) out.push(parts.join(''));
  }
  return out;
}

function extractPdfText(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const latin = new TextDecoder('latin1').decode(bytes);
  const decodedStreams: string[] = [];
  const globalCMap = new Map<number, string>();

  const streamRe = /<<([\s\S]*?)>>\s*stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(latin)) !== null) {
    const dict = match[1];
    const start = match.index + match[0].length;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    let streamEnd = end;
    if (latin[streamEnd - 1] === '\n') streamEnd -= 1;
    if (latin[streamEnd - 1] === '\r') streamEnd -= 1;
    const rawSlice = bytes.subarray(start, streamEnd);
    try {
      const decodedBytes = /\/FlateDecode\b/.test(dict) ? inflateSync(rawSlice) : rawSlice;
      const textStream = new TextDecoder('latin1').decode(decodedBytes);
      if (textStream.includes('beginbfchar') || textStream.includes('beginbfrange')) {
        for (const [k, v] of parseToUnicodeCMap(textStream)) globalCMap.set(k, v);
      } else {
        decodedStreams.push(textStream);
      }
    } catch {
      // Skip non-deflate image streams.
    }
  }

  const chunks: string[] = [];
  for (const textStream of decodedStreams) {
    chunks.push(...collectPdfTextOperators(textStream, globalCMap));
  }
  if (chunks.length === 0) {
    chunks.push(...collectPdfTextOperators(latin, globalCMap));
  }
  // shortcut: scanned image-only PDFs without an embedded text layer return empty text, upgrade to OCR when scanning is needed
  return chunks.join('\n').replace(/\u0000/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

export async function parseLocalDocumentFile(file: File): Promise<{ title: string; content: string }> {
  const title = file.name.replace(/\.[^.]+$/, '') || file.name || '本地文档';
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.doc')) {
    throw new Error('暂不支持旧版二进制 .doc 格式，请另存为 .docx 或 .txt 后导入');
  }

  if (lower.endsWith('.docx')) {
    const text = extractDocxText(await file.arrayBuffer());
    if (!text) throw new Error('无法从该 DOCX 文件中提取正文文本');
    return { title, content: text };
  }

  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    const text = extractPdfText(await file.arrayBuffer());
    if (!text) throw new Error('该 PDF 未包含可提取的文本层（可能为纯扫描件）');
    return { title, content: text };
  }

  const rawText = (await file.text()).replace(/^\uFEFF/, '');
  if (lower.endsWith('.json')) {
    try {
      const parsed = JSON.parse(rawText);
      return { title, content: '```json\n' + JSON.stringify(parsed, null, 2) + '\n```' };
    } catch {
      return { title, content: rawText };
    }
  }
  return { title, content: rawText };
}
