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

export class EContractClient {
  constructor({ baseUrl, sessionFile, fetchImpl = globalThis.fetch }) {
    this.baseUrl = String(baseUrl || 'https://econtract.mr.mct.gov.cn').replace(/\/+$/, '');
    this.sessionFile = sessionFile;
    this.fetchImpl = fetchImpl;
  }

  loadCookie() {
    if (process.env.ECONTRACT_COOKIE) {
      return process.env.ECONTRACT_COOKIE.trim();
    }
    if (!this.sessionFile || !fs.existsSync(this.sessionFile)) {
      return '';
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.sessionFile, 'utf8'));
      return String(raw.cookie || '').trim();
    } catch {
      return '';
    }
  }

  saveCookie(cookie) {
    if (!this.sessionFile) return;
    fs.mkdirSync(path.dirname(this.sessionFile), { recursive: true });
    fs.writeFileSync(
      this.sessionFile,
      JSON.stringify(
        {
          cookie: String(cookie || '').trim(),
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    );
  }

  async request(endpoint, { method = 'GET', formBody = null, referer = '' } = {}) {
    const cookie = this.loadCookie();
    if (!cookie) {
      throw new SessionExpiredError(
        `未找到登录 Cookie。请在浏览器登录 econtract.mr.mct.gov.cn 后运行 login 脚本写入 ${this.sessionFile}，或设置环境变量 ECONTRACT_COOKIE。`,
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
