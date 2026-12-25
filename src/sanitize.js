function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function sanitizeItineraryToHtml(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw.trim();
  if (!text) return '';

  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(/<(xml|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  if (!/<(p|div|br|table|ul|ol|li)\b/i.test(text)) {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.replace(/--+/g, '—').trim())
      .filter(Boolean);
    return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('');
  }

  text = text.replace(/<img\b[^>]*src\s*=\s*["'](?!https?:\/\/|data:image\/)[^"']*["'][^>]*>/gi, '');
  text = text.replace(/\s+class\s*=\s*("[^"]*"|'[^']*')/gi, '');
  text = text.replace(/style\s*=\s*"([^"]*)"/gi, (_, s) => {
    const kept = s
      .split(';')
      .map((d) => d.trim())
      .filter((d) => d && !/^mso-/i.test(d));
    return kept.length ? `style="${kept.join(';')}"` : '';
  });
  text = text.replace(/<\/?(?:o:p|font|meta|link)\b[^>]*>/gi, '');
  text = text.replace(/--+/g, '—');
  return text.trim();
}
