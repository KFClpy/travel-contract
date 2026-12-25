import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const HIGHLIGHT_COLORS = {
  yellow: '#ffff00',
  green: '#00ff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  blue: '#0000ff',
  red: '#ff0000',
  darkBlue: '#000080',
  darkCyan: '#008080',
  darkGreen: '#008000',
  darkMagenta: '#800080',
  darkRed: '#800000',
  darkYellow: '#808000',
  darkGray: '#808080',
  lightGray: '#d3d3d3',
  black: '#000000',
};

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

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 零依赖读取 ZIP（.docx）中指定路径的条目 Buffer
 */
function readZipEntry(zipBuf, targetName) {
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
 * 平衡扫描直接子元素（支持嵌套表格与段落，不依赖外部 XML 解析器）
 */
function extractDirectChildren(xml, tagNames) {
  const results = [];
  const wanted = new Set(tagNames);
  let i = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) break;

    // 跳过注释 / PI / CDATA / 闭合标签
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml[lt + 1] === '?' || xml[lt + 1] === '!' || xml[lt + 1] === '/') {
      const gt = xml.indexOf('>', lt + 1);
      i = gt < 0 ? len : gt + 1;
      continue;
    }

    const gt = xml.indexOf('>', lt + 1);
    if (gt < 0) break;

    const header = xml.slice(lt + 1, gt);
    const selfClosing = header.endsWith('/');
    const tagMatch = header.match(/^([^\s/>]+)/);
    const tagName = tagMatch ? tagMatch[1] : '';

    if (!tagName) {
      i = gt + 1;
      continue;
    }

    if (selfClosing) {
      if (wanted.has(tagName)) {
        results.push({ tag: tagName, raw: xml.slice(lt, gt + 1), inner: '' });
      }
      i = gt + 1;
      continue;
    }

    // 找到匹配的闭合标签 </tagName>（处理同名嵌套）
    let depth = 1;
    let scan = gt + 1;
    const openRe = new RegExp(`<${tagName.replace(':', '\\:')}(?=[\\s/>])`, 'g');
    const closeStr = `</${tagName}>`;

    while (depth > 0 && scan < len) {
      const nextClose = xml.indexOf(closeStr, scan);
      if (nextClose < 0) {
        scan = len;
        break;
      }
      openRe.lastIndex = scan;
      const nextOpenMatch = openRe.exec(xml);
      if (nextOpenMatch && nextOpenMatch.index < nextClose) {
        const openGt = xml.indexOf('>', nextOpenMatch.index);
        if (openGt < 0) {
          scan = len;
          break;
        }
        const isSelf = xml[openGt - 1] === '/';
        if (!isSelf) depth++;
        scan = openGt + 1;
      } else {
        depth--;
        scan = nextClose + closeStr.length;
      }
    }

    const blockEnd = scan;
    if (wanted.has(tagName)) {
      const inner = xml.slice(gt + 1, Math.max(gt + 1, blockEnd - closeStr.length));
      results.push({ tag: tagName, raw: xml.slice(lt, blockEnd), inner });
      i = blockEnd;
    } else {
      // 如果不是目标标签，但可能内部包含目标（如 <w:sdtContent>），退一步继续扫描内部
      i = gt + 1;
    }
  }

  return results;
}

function getAttr(tagXml, attrName) {
  const re = new RegExp(`${attrName.replace(':', '\\:')}\\s*=\\s*"([^"]*)"`);
  const m = String(tagXml || '').match(re);
  return m ? m[1] : '';
}

function hasBoolProp(prXml, propTag) {
  const re = new RegExp(`<${propTag.replace(':', '\\:')}(?:\\s([^>]*))?\\/?>`);
  const m = String(prXml || '').match(re);
  if (!m) return false;
  const attrs = m[1] || '';
  const val = getAttr(attrs, 'w:val').toLowerCase();
  if (val === '0' || val === 'false' || val === 'none') return false;
  return true;
}

function normalizeHexColor(val) {
  const v = String(val || '').trim();
  if (!v || v.toLowerCase() === 'auto' || v.toLowerCase() === 'none') return '';
  if (/^[0-9a-fA-F]{6}$/.test(v)) return `#${v.toLowerCase()}`;
  return '';
}

function renderRun(runInner) {
  const rPrMatch = runInner.match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/);
  const rPr = rPrMatch ? rPrMatch[1] : '';

  // 按出现顺序提取文本 <w:t>、换行 <w:br/>、<w:cr/>、制表符 <w:tab/>
  let content = '';
  const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(?:br|cr)\b[^>]*\/>|<w:tab\b[^>]*\/>/g;
  let m;
  while ((m = tokenRe.exec(runInner)) !== null) {
    if (m[0].startsWith('<w:tab')) {
      content += '&nbsp;&nbsp;&nbsp;&nbsp;';
    } else if (m[0].startsWith('<w:br') || m[0].startsWith('<w:cr')) {
      content += '<br>';
    } else {
      const txt = decodeXmlEntities(m[1]).replace(/--+/g, '—');
      content += escapeHtml(txt);
    }
  }

  if (!content) return '';

  const styles = [];
  // 字体颜色
  const colorMatch = rPr.match(/<w:color\b[^>]*>/);
  const color = colorMatch ? normalizeHexColor(getAttr(colorMatch[0], 'w:val')) : '';
  if (color) styles.push(`color:${color}`);

  // 高亮或底纹背景色
  const hlMatch = rPr.match(/<w:highlight\b[^>]*>/);
  const hlKey = hlMatch ? getAttr(hlMatch[0], 'w:val') : '';
  const shdMatch = rPr.match(/<w:shd\b[^>]*>/);
  const shdColor = shdMatch ? normalizeHexColor(getAttr(shdMatch[0], 'w:fill')) : '';
  const bg = HIGHLIGHT_COLORS[hlKey] || (shdColor && shdColor !== '#ffffff' ? shdColor : '');
  if (bg) styles.push(`background-color:${bg}`);

  // 字号（Word 单位为半磅 half-point）
  const szMatch = rPr.match(/<w:sz\b[^>]*>/);
  const szHalf = szMatch ? Number(getAttr(szMatch[0], 'w:val')) : 0;
  if (szHalf > 0 && Number.isFinite(szHalf)) {
    const pt = Number((szHalf / 2).toFixed(1));
    styles.push(`font-size:${pt}pt`);
  }

  // 字体族
  const fontMatch = rPr.match(/<w:rFonts\b[^>]*>/);
  if (fontMatch) {
    const fontName = getAttr(fontMatch[0], 'w:eastAsia') || getAttr(fontMatch[0], 'w:ascii');
    if (fontName && /^[a-zA-Z0-9\u4e00-\u9fa5 _-]+$/.test(fontName)) {
      styles.push(`font-family:${fontName}`);
    }
  }

  let html = content;
  if (styles.length > 0) {
    html = `<span style="${styles.join(';')}">${html}</span>`;
  }
  if (hasBoolProp(rPr, 'w:u')) html = `<u>${html}</u>`;
  if (hasBoolProp(rPr, 'w:strike') || hasBoolProp(rPr, 'w:dstrike')) html = `<s>${html}</s>`;
  if (hasBoolProp(rPr, 'w:i')) html = `<em>${html}</em>`;
  if (hasBoolProp(rPr, 'w:b')) html = `<strong>${html}</strong>`;

  return html;
}

function renderParagraph(pInner, { inTableCell = false } = {}) {
  const pPrMatch = pInner.match(/<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/);
  const pPr = pPrMatch ? pPrMatch[1] : '';

  const runs = extractDirectChildren(pInner, ['w:r', 'w:hyperlink']);
  let innerHtml = '';
  for (const node of runs) {
    if (node.tag === 'w:r') {
      innerHtml += renderRun(node.inner);
    } else if (node.tag === 'w:hyperlink') {
      const subRuns = extractDirectChildren(node.inner, ['w:r']);
      for (const r of subRuns) innerHtml += renderRun(r.inner);
    }
  }

  if (!innerHtml) return '';

  const styles = [];
  if (inTableCell) {
    styles.push('margin:2px 0');
    styles.push('line-height:1.5');
  } else {
    styles.push('margin:4px 0');
    styles.push('line-height:1.6');
  }

  // 段落对齐
  const jcMatch = pPr.match(/<w:jc\b[^>]*>/);
  const jc = jcMatch ? getAttr(jcMatch[0], 'w:val') : '';
  if (jc === 'center') styles.push('text-align:center');
  else if (jc === 'right') styles.push('text-align:right');
  else if (jc === 'both' || jc === 'distribute') styles.push('text-align:justify');

  // 首行缩进
  const indMatch = pPr.match(/<w:ind\b[^>]*>/);
  if (indMatch) {
    const firstLineChars = Number(getAttr(indMatch[0], 'w:firstLineChars'));
    const firstLine = Number(getAttr(indMatch[0], 'w:firstLine'));
    if (firstLineChars > 0) {
      styles.push(`text-indent:${Number((firstLineChars / 100).toFixed(1))}em`);
    } else if (firstLine >= 240) {
      styles.push('text-indent:2em');
    }
  }

  // 段落底纹
  const pShdMatch = pPr.match(/<w:shd\b[^>]*>/);
  const pBg = pShdMatch ? normalizeHexColor(getAttr(pShdMatch[0], 'w:fill')) : '';
  if (pBg && pBg !== '#ffffff') {
    styles.push(`background-color:${pBg}`);
    styles.push('padding:2px 6px');
  }

  // 标题样式兜底加粗
  const pStyleMatch = pPr.match(/<w:pStyle\b[^>]*>/);
  const pStyle = pStyleMatch ? getAttr(pStyleMatch[0], 'w:val') : '';
  if (/^(Heading|标题|Title)/i.test(pStyle) && !innerHtml.includes('<strong>')) {
    innerHtml = `<strong>${innerHtml}</strong>`;
  }

  return `<p style="${styles.join(';')}">${innerHtml}</p>`;
}

function renderTable(tblInner) {
  const rowNodes = extractDirectChildren(tblInner, ['w:tr']);
  if (rowNodes.length === 0) return '';

  // 先解析出网格矩阵以准确计算 rowspan（vMerge）与 colspan（gridSpan）
  const gridRows = [];
  const activeVmerge = []; // 每列当前合并主单元格引用

  for (const rowNode of rowNodes) {
    const tcNodes = extractDirectChildren(rowNode.inner, ['w:tc']);
    const rowCells = [];
    let colIdx = 0;

    for (const tc of tcNodes) {
      const tcPrMatch = tc.inner.match(/<w:tcPr\b[^>]*>([\s\S]*?)<\/w:tcPr>/);
      const tcPr = tcPrMatch ? tcPrMatch[1] : '';

      const gridSpanMatch = tcPr.match(/<w:gridSpan\b[^>]*>/);
      const colspan = Math.max(1, Number(gridSpanMatch ? getAttr(gridSpanMatch[0], 'w:val') : 1) || 1);

      const vMergeMatch = tcPr.match(/<w:vMerge\b[^>]*>/);
      let vMergeType = '';
      if (vMergeMatch) {
        const val = getAttr(vMergeMatch[0], 'w:val');
        vMergeType = val === 'restart' ? 'restart' : 'continue';
      }

      if (vMergeType === 'continue' && activeVmerge[colIdx]) {
        activeVmerge[colIdx].rowspan += 1;
        colIdx += colspan;
        continue;
      }

      // 渲染单元格内段落与嵌套表格
      const cellChildren = extractDirectChildren(tc.inner, ['w:p', 'w:tbl']);
      const cellParts = [];
      for (const ch of cellChildren) {
        if (ch.tag === 'w:p') {
          const pHtml = renderParagraph(ch.inner, { inTableCell: true });
          if (pHtml) cellParts.push(pHtml);
        } else if (ch.tag === 'w:tbl') {
          const tHtml = renderTable(ch.inner);
          if (tHtml) cellParts.push(tHtml);
        }
      }

      const cellStyles = ['border:1px solid #666', 'padding:6px 8px'];
      const shdMatch = tcPr.match(/<w:shd\b[^>]*>/);
      const bg = shdMatch ? normalizeHexColor(getAttr(shdMatch[0], 'w:fill')) : '';
      if (bg && bg !== '#ffffff') cellStyles.push(`background-color:${bg}`);

      const vAlignMatch = tcPr.match(/<w:vAlign\b[^>]*>/);
      const vAlign = vAlignMatch ? getAttr(vAlignMatch[0], 'w:val') : '';
      if (vAlign === 'center') cellStyles.push('vertical-align:middle');
      else if (vAlign === 'bottom') cellStyles.push('vertical-align:bottom');
      else cellStyles.push('vertical-align:top');

      const cellObj = {
        colspan,
        rowspan: 1,
        style: cellStyles.join(';'),
        html: cellParts.join('') || '&nbsp;',
      };

      rowCells.push(cellObj);
      for (let c = 0; c < colspan; c++) {
        activeVmerge[colIdx + c] = vMergeType === 'restart' ? cellObj : null;
      }
      colIdx += colspan;
    }

    gridRows.push(rowCells);
  }

  const trs = gridRows
    .map((cells) => {
      const tds = cells
        .map((c) => {
          const attrs = [];
          if (c.colspan > 1) attrs.push(`colspan="${c.colspan}"`);
          if (c.rowspan > 1) attrs.push(`rowspan="${c.rowspan}"`);
          attrs.push(`style="${c.style}"`);
          return `<td ${attrs.join(' ')}>${c.html}</td>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');

  return `<table style="border-collapse:collapse;width:100%;margin:8px 0;border:1px solid #666;"><tbody>${trs}</tbody></table>`;
}

/**
 * 将 word/document.xml 转为保留文字样式与完整表格结构（含合并单元格、底色、加粗、字色、字号、对齐）的干净 HTML
 */
export function extractStyledHtmlFromDocumentXml(xml) {
  const bodyMatch = String(xml || '').match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/);
  const bodyXml = bodyMatch ? bodyMatch[1] : String(xml || '');
  const blocks = extractDirectChildren(bodyXml, ['w:p', 'w:tbl']);

  const parts = [];
  for (const b of blocks) {
    if (b.tag === 'w:p') {
      const html = renderParagraph(b.inner);
      if (html) parts.push(html);
    } else if (b.tag === 'w:tbl') {
      const html = renderTable(b.inner);
      if (html) parts.push(html);
    }
  }
  return parts.join('');
}

/**
 * 兼容旧接口：提取纯文本（用于诊断或回退）
 */
export function extractTextFromDocumentXml(xml) {
  const html = extractStyledHtmlFromDocumentXml(xml);
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|tr|div)>/gi, '\n')
    .replace(/<\/td>\s*<td[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * 原样读取本地行程文件（.docx 保留完整文字与表格样式转为干净 HTML；.html/.txt/.md 同样支持）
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
    const html = extractStyledHtmlFromDocumentXml(xmlBuf.toString('utf8'));
    if (!html) {
      throw new Error(`Word 文件中未提取到行程内容：${resolved}`);
    }
    return {
      html,
      isHtml: true,
      fileName: path.basename(resolved),
    };
  }
  if (ext === '.doc') {
    throw new Error(
      `暂不支持旧版二进制 .doc 格式（${path.basename(resolved)}），请另存为 .docx 后传入 itineraryFile，或将 Word 行程直接粘贴传入。`,
    );
  }
  const content = fs.readFileSync(resolved, 'utf8').trim();
  if (!content) {
    throw new Error(`行程文件内容为空：${resolved}`);
  }
  return {
    html: content,
    isHtml: ext === '.html' || ext === '.htm',
    fileName: path.basename(resolved),
  };
}
