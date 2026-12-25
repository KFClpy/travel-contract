import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&');
}

/**
 * 零依赖读取 ZIP（.docx）中指定路径的条目 Buffer
 */
function readZipEntry(zipBuf, targetName) {
  // 查找 End of Central Directory (EOCD, signature 0x06054b50)
  const minPos = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= minPos; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('无效的 .docx 文件（未找到 ZIP 目录尾）');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (zipBuf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(pos + 10);
    const compSize = zipBuf.readUInt32LE(pos + 20);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(pos + 42);
    const name = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');

    if (name === targetName) {
      if (zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        throw new Error('无效的 .docx 本地文件头');
      }
      const lNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
      const lExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
      const compressed = zipBuf.subarray(dataStart, dataStart + compSize);
      if (method === 0) return compressed;
      if (method === 8) return zlib.inflateRawSync(compressed);
      throw new Error(`不支持的 .docx 压缩方式 (method=${method})`);
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }

  throw new Error(`在 .docx 中未找到 ${targetName}`);
}

/**
 * 从 word/document.xml 原样提取段落和表格行文本（不做任何删减或二次提炼）
 */
export function extractTextFromDocumentXml(xml) {
  const lines = [];
  // 先处理段落 <w:p>...</w:p>（同时覆盖正文与表格单元格内段落）
  const paraMatches = String(xml || '').match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];
  for (const p of paraMatches) {
    // 保留段内换行 <w:br/> 与制表符 <w:tab/>
    const normalized = p
      .replace(/<w:tab\b[^>]*\/>/g, ' ')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');

    let text = '';
    const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|\n/g;
    let m;
    while ((m = tokenRe.exec(normalized)) !== null) {
      text += m[0] === '\n' ? '\n' : decodeXmlEntities(m[1]);
    }
    const cleaned = text.replace(/\r/g, '').trim();
    if (cleaned) {
      for (const sub of cleaned.split('\n')) {
        const s = sub.trim();
        if (s) lines.push(s);
      }
    }
  }
  return lines.join('\n');
}

/**
 * 原样读取本地行程文件（支持 .docx / .txt / .md / .html）
 */
export function readItineraryFile(filePath) {
  const resolved = path.resolve(String(filePath || '').trim());
  if (!fs.existsSync(resolved)) {
    throw new Error(`行程文件不存在：${resolved}`);
  }
  const ext = path.extname(resolved).toLowerCase();
  if (ext === '.docx') {
    const buf = fs.readFileSync(resolved);
    const xmlBuf = readZipEntry(buf, 'word/document.xml');
    const text = extractTextFromDocumentXml(xmlBuf.toString('utf8'));
    if (!text) {
      throw new Error(`Word 文件中未提取到行程文字：${resolved}`);
    }
    return {
      text,
      fileName: path.basename(resolved),
    };
  }
  if (ext === '.doc') {
    throw new Error(
      `暂不支持旧版二进制 .doc 格式（${path.basename(resolved)}），请另存为 .docx 或直接将 Word 文本原样粘贴到 itinerary 参数。`,
    );
  }
  const text = fs.readFileSync(resolved, 'utf8').trim();
  if (!text) {
    throw new Error(`行程文件内容为空：${resolved}`);
  }
  return {
    text,
    fileName: path.basename(resolved),
  };
}
