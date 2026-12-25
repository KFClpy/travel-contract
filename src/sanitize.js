/**
 * 行程内容清洗（对应平台 cleanWordHtml 逻辑，保留完整文字与表格样式，
 * 仅移除 Word mso-* 样式、HTML 注释(--)、<xml>/<script>/<style> 与本地 file:// 图片，防 WAF 405）
 */

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cleanInlineStyle(styleStr) {
  return String(styleStr || '')
    .split(';')
    .map((d) => d.trim())
    .filter((d) => d && !/^mso-/i.test(d))
    .join(';');
}

/**
 * 保留安全富文本与表格样式（p/div/span/strong/em/u/s/br/table/thead/tbody/tr/td/th/ul/ol/li/h1-h6），
 * 纯文本则按换行包装为 <p>
 */
export function sanitizeItineraryToHtml(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw.trim();
  if (!text) return '';

  // 去掉 Word 条件注释 / HTML 注释（含 -- 易触发平台 WAF 405）
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  // 去掉 <xml>, <script>, <style> 整块
  text = text.replace(/<(xml|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  // 如果不含 HTML 块级/表格标签，按换行安全转为 <p>
  if (!/<(p|div|br|table|tr|td|th|ul|ol|li|h[1-6])\b/i.test(text)) {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.replace(/--+/g, '—').trim())
      .filter(Boolean);
    return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('');
  }

  // 仅删除本地非法图片（file:// 等），保留网络图片与 base64
  text = text.replace(/<img\b[^>]*src\s*=\s*["'](?!https?:\/\/|data:image\/)[^"']*["'][^>]*>/gi, '');
  // 去掉 Word 专有 class（如 MsoNormal），保留内联 style（剔除 mso-*）
  text = text.replace(/\s+class\s*=\s*("[^"]*"|'[^']*')/gi, '');
  text = text.replace(/\s+style\s*=\s*"([^"]*)"/gi, (_, s) => {
    const kept = cleanInlineStyle(s);
    return kept ? ` style="${kept}"` : '';
  });
  text = text.replace(/\s+style\s*=\s*'([^']*)'/gi, (_, s) => {
    const kept = cleanInlineStyle(s);
    return kept ? ` style="${kept}"` : '';
  });
  // 拆解 Word 专有标签（保留内部文字与合法样式标签）
  text = text.replace(/<\/?(?:o:p|w:[a-z0-9]+|meta|link)\b[^>]*>/gi, '');
  // 替换文本中连续 -- 防 WAF 405
  text = text.replace(/--+/g, '—');
  return text.trim();
}
