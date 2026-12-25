import fs from 'node:fs';
import path from 'node:path';
import { jqueryParam } from './serializer.js';

export class SessionExpiredError extends Error {
  constructor(message = '登录态已失效或未配置 Cookie，请重新登录并更新本地 session.json') {
    super(message);
    this.name = 'SessionExpiredError';
    this.code = 'SESSION_EXPIRED';
  }
}

export class PlatformApiError extends Error {
  constructor(message, errorCode, raw) {
    super(message);
    this.name = 'PlatformApiError';
    this.errorCode = errorCode;
    this.raw = raw;
  }
}

export function mergeCookieHeaderWithSetCookies(existingHeader, setCookieHeaders = []) {
  const map = new Map();
  for (const part of String(existingHeader || '').split(';')) {
    const t = part.trim();
    const eq = t.indexOf('=');
    if (eq > 0) {
      map.set(t.slice(0, eq).trim(), t.slice(eq + 1).trim());
    }
  }
  let changed = false;
  for (const sc of setCookieHeaders || []) {
    const firstPart = String(sc || '').split(';')[0].trim();
    const eq = firstPart.indexOf('=');
    if (eq <= 0) continue;
    const name = firstPart.slice(0, eq).trim();
    const val = firstPart.slice(eq + 1).trim();
    if (!name || !val) continue;
    if (map.get(name) !== val) {
      map.set(name, val);
      changed = true;
    }
  }
  if (!changed) return null;
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export class EContractClient {
  constructor({ baseUrl, sessionFile, fetchImpl = globalThis.fetch }) {
    this.baseUrl = String(baseUrl || 'https://econtract.mr.mct.gov.cn').replace(/\/+$/, '');
    this.sessionFile = sessionFile;
    this.fetchImpl = fetchImpl;
  }

  readSessionData() {
    if (!this.sessionFile || !fs.existsSync(this.sessionFile)) {
      return {};
    }
    try {
      return JSON.parse(fs.readFileSync(this.sessionFile, 'utf8')) || {};
    } catch {
      return {};
    }
  }

  loadCookie() {
    if (process.env.ECONTRACT_COOKIE) {
      return process.env.ECONTRACT_COOKIE.trim();
    }
    return String(this.readSessionData().cookie || '').trim();
  }

  loadCdpCookies() {
    const raw = this.readSessionData();
    return Array.isArray(raw.cdpCookies) ? raw.cdpCookies : [];
  }

  saveCookie(cookie, { cdpCookies } = {}) {
    if (!this.sessionFile) return;
    const prev = this.readSessionData();
    const next = {
      cookie: String(cookie || '').trim(),
      updatedAt: new Date().toISOString(),
    };
    const finalCdp = Array.isArray(cdpCookies)
      ? cdpCookies
      : Array.isArray(prev.cdpCookies)
        ? prev.cdpCookies
        : undefined;
    if (finalCdp && finalCdp.length > 0) {
      next.cdpCookies = finalCdp;
    }
    fs.mkdirSync(path.dirname(this.sessionFile), { recursive: true });
    fs.writeFileSync(this.sessionFile, JSON.stringify(next, null, 2), 'utf8');
  }

  persistResponseCookies(res, currentCookie) {
    if (!res?.headers || typeof res.headers.getSetCookie !== 'function') return;
    const setCookies = res.headers.getSetCookie();
    if (!Array.isArray(setCookies) || setCookies.length === 0) return;
    const merged = mergeCookieHeaderWithSetCookies(currentCookie, setCookies);
    if (!merged) return;

    const prevCdp = this.loadCdpCookies();
    const updatedMap = new Map();
    for (const part of merged.split(';')) {
      const t = part.trim();
      const eq = t.indexOf('=');
      if (eq > 0) updatedMap.set(t.slice(0, eq).trim(), t.slice(eq + 1).trim());
    }
    const nextCdp = prevCdp.map((c) => {
      if (c && updatedMap.has(c.name) && /econtract\.mr\.mct\.gov\.cn$/i.test(String(c.domain || ''))) {
        return { ...c, value: updatedMap.get(c.name) };
      }
      return c;
    });
    this.saveCookie(merged, { cdpCookies: nextCdp });
  }

  async request(endpoint, { method = 'GET', formBody = null, referer = '' } = {}) {
    const cookie = this.loadCookie();
    if (!cookie) {
      throw new SessionExpiredError(
        `未找到登录 Cookie。请在 DSH 共享浏览器登录 econtract.mr.mct.gov.cn 后写入 ${this.sessionFile}，或设置环境变量 ECONTRACT_COOKIE。`,
      );
    }

    const headers = {
      Cookie: cookie,
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      Origin: this.baseUrl,
      Referer: referer || `${this.baseUrl}/travel/index`,
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };

    let body;
    if (method === 'POST' && formBody !== null) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      body = jqueryParam(formBody);
    }

    const res = await this.fetchImpl(`${this.baseUrl}${endpoint}`, {
      method,
      headers,
      body,
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      throw new SessionExpiredError('平台返回登录重定向，Cookie 已过期，请重新登录更新。');
    }
    if (res.status === 405) {
      throw new PlatformApiError('请求被平台 WAF 拦截 (HTTP 405)，请检查行程文案是否含特殊符号', 405);
    }
    if (!res.ok) {
      throw new PlatformApiError(`平台 HTTP 请求失败 (status=${res.status})`, res.status);
    }

    // 若平台在响应头中续期/轮换了 Cookie，自动合并持久化
    this.persistResponseCookies(res, cookie);

    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      if (/login|登录/i.test(text)) {
        throw new SessionExpiredError('平台返回登录页 HTML，Cookie 已失效，请重新登录更新。');
      }
      throw new PlatformApiError('平台返回非 JSON 内容', -1, text.slice(0, 300));
    }

    if (json.errorCode == 4000) {
      throw new SessionExpiredError('登录超时或账号在其他位置登录 (errorCode=4000)，请重新登录更新 Cookie。');
    }
    if (json.errorCode !== 0 && json.errorCode !== '0') {
      throw new PlatformApiError(json.errorMessage || '平台接口返回错误', json.errorCode, json);
    }
    return json.data;
  }

  async getContractDetail(contractSpec) {
    const referer = `${this.baseUrl}/travel/electronicContract/create/contract/expId/${contractSpec.expId}/${contractSpec.businessType}/add?viewId=${contractSpec.viewId}`;
    return this.request('/econtract/contract/detail', {
      method: 'POST',
      formBody: {
        expId: contractSpec.expId,
        viewId: contractSpec.viewId,
      },
      referer,
    });
  }

  async searchProducts(viewId, productName = '') {
    const qs = new URLSearchParams({
      viewId: String(viewId),
      productName: String(productName || ''),
      _: String(Date.now()),
    }).toString();
    return this.request(`/travel_product/list?${qs}`, { method: 'GET' });
  }

  async getProductDetail(productId) {
    const qs = new URLSearchParams({
      product_id: String(productId),
      _: String(Date.now()),
    }).toString();
    return this.request(`/travel_product/detail?${qs}`, { method: 'GET' });
  }

  async saveContract(payload, contractSpec) {
    const referer = `${this.baseUrl}/travel/electronicContract/create/contract/expId/${contractSpec.expId}/${contractSpec.businessType}/add?viewId=${contractSpec.viewId}`;
    return this.request('/econtract/contract/save', {
      method: 'POST',
      formBody: payload,
      referer,
    });
  }

  buildPreviewUrl(ecNumber, viewId) {
    return `${this.baseUrl}/travel/electronicContract/create/predetail?ecNumber=${encodeURIComponent(ecNumber)}&viewId=${encodeURIComponent(viewId)}&type=0`;
  }
}
