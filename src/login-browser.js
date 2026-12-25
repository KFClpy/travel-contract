import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { CONTRACT_TYPES } from './constants.js';

const LOGIN_URL = 'https://lxs.mr.mct.gov.cn/login';
const DEFAULT_PREFERRED_PORT = 9229;
const EXTRA_DISCOVERY_PORTS = [9222];

export function resolveSharedBrowserDir(customDir = '', baseDir = process.cwd()) {
  const raw = String(process.env.DSH_SHARED_BROWSER_DIR || customDir || '~/.dsh/shared-browser').trim();
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return path.resolve(baseDir, raw);
}

/**
 * 动态查找当前系统已安装的 Edge / Chrome（不使用写死盘符，兼容任意 Windows/macOS/Linux 机器）
 */
export function findBrowserExecutable(customPath = '') {
  const pf86 = process.env['ProgramFiles(x86)'] || '';
  const pf = process.env.ProgramFiles || '';
  const localApp = process.env.LOCALAPPDATA || '';

  const candidates = [
    customPath,
    process.env.ECONTRACT_BROWSER_PATH,
    pf86 ? path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
    pf ? path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
    pf ? path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    pf86 ? path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    localApp ? path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    localApp ? path.join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/microsoft-edge',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function checkPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => {
      server.close(() => resolve(true));
    });
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function pickDebugPort(preferredPort = DEFAULT_PREFERRED_PORT) {
  const pref = Number(preferredPort) || DEFAULT_PREFERRED_PORT;
  if (pref > 1024 && (await checkPortAvailable(pref))) {
    return pref;
  }
  return getFreePort();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function cdpCall(wsUrl, method, params = {}, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const reqId = 1;
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {}
        reject(new Error(`CDP ${method} timeout`));
      }
    }, timeoutMs);

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {}
      if (err) reject(err);
      else resolve(val);
    };

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id: reqId, method, params }));
    });
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id === reqId) {
          if (msg.error) finish(new Error(msg.error.message || JSON.stringify(msg.error)));
          else finish(null, msg.result);
        }
      } catch {}
    });
    ws.addEventListener('error', (err) => finish(new Error(err?.message || 'CDP WebSocket error')));
    ws.addEventListener('close', () => {
      if (!settled) finish(new Error('CDP WebSocket closed before response'));
    });
  });
}

function cookieMatchesHost(cookieDomain, targetHost) {
  const d = String(cookieDomain || '').toLowerCase().replace(/^\./, '');
  const h = String(targetHost || '').toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

export function buildCookieHeaderForHost(cookies, targetHost = 'econtract.mr.mct.gov.cn') {
  const seen = new Map();
  for (const c of cookies || []) {
    if (!c || !c.name) continue;
    if (!cookieMatchesHost(c.domain, targetHost)) continue;
    seen.set(c.name, c.value);
  }
  return Array.from(seen.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

/**
 * 仅保留 mr.mct.gov.cn 相关域名 Cookie（同时涵盖 lxs 主站和 econtract 电子合同子站）
 */
export function filterMctCdpCookies(cookies) {
  const list = [];
  for (const c of cookies || []) {
    if (!c || !c.name || !c.domain) continue;
    if (!cookieMatchesHost(c.domain, 'econtract.mr.mct.gov.cn') && !cookieMatchesHost(c.domain, 'lxs.mr.mct.gov.cn')) {
      continue;
    }
    const item = {
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || '/',
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly),
    };
    if (c.sameSite) item.sameSite = c.sameSite;
    if (typeof c.expires === 'number' && c.expires > 0) item.expires = c.expires;
    list.push(item);
  }
  return list;
}

/**
 * 将 Cookie 头字符串解析为 CDP Storage.setCookies 参数数组
 * 注意：不传 domain 而仅传 url，确保 Chromium 写入 host-only Cookie，避免产生 .host 重复冲突！
 */
export function parseCookieHeader(cookieHeader, targetOrigin = 'https://econtract.mr.mct.gov.cn') {
  const list = [];
  for (const part of String(cookieHeader || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!name) continue;
    list.push({
      name,
      value,
      url: targetOrigin,
      path: '/',
      secure: name === 'econtract' ? false : targetOrigin.startsWith('https://'),
      httpOnly: name === 'econtract',
    });
  }
  return list;
}

/**
 * 将持久化保存的 cdpCookies（或兜底 cookieHeader）转换为正确的 CDP Storage.setCookies 参数：
 * - 带前导点（.mr.mct.gov.cn）的域 Cookie 传 domain
 * - host-only Cookie（如 econtract.mr.mct.gov.cn）省略 domain 仅传 url，防止重复同名 Cookie 冲突
 */
export function toCdpCookieParams(cdpCookies, cookieHeader, targetOrigin = 'https://econtract.mr.mct.gov.cn') {
  if (Array.isArray(cdpCookies) && cdpCookies.length > 0) {
    return cdpCookies
      .filter((c) => c && c.name && c.domain)
      .map((c) => {
        const isDomainCookie = String(c.domain).startsWith('.');
        const cleanHost = String(c.domain).replace(/^\./, '');
        const p = c.path || '/';
        const param = {
          name: c.name,
          value: String(c.value ?? ''),
          path: p,
          secure: Boolean(c.secure),
          httpOnly: Boolean(c.httpOnly),
        };
        if (isDomainCookie) {
          param.domain = c.domain;
        } else {
          param.url = `https://${cleanHost}${p.startsWith('/') ? p : `/${p}`}`;
        }
        if (c.sameSite) param.sameSite = c.sameSite;
        if (typeof c.expires === 'number' && c.expires > 0) param.expires = c.expires;
        return param;
      });
  }
  return parseCookieHeader(cookieHeader, targetOrigin);
}

async function fetchJson(url, timeoutMs = 2000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function readCdpState(cdpStateFile) {
  if (!cdpStateFile || !fs.existsSync(cdpStateFile)) return null;
  try {
    return JSON.parse(fs.readFileSync(cdpStateFile, 'utf8'));
  } catch {
    return null;
  }
}

function writeCdpState(cdpStateFile, { port, profileDir }) {
  if (!cdpStateFile) return;
  try {
    fs.mkdirSync(path.dirname(cdpStateFile), { recursive: true });
    fs.writeFileSync(
      cdpStateFile,
      JSON.stringify(
        {
          port,
          profileDir,
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    );
  } catch {}
}

/**
 * 探测当前是否已有存活的 DSH 共享浏览器（按 cdp.json -> preferredPort 顺序）
 */
async function connectRunningSharedBrowser({ cdpStateFile, preferredPort = DEFAULT_PREFERRED_PORT }) {
  const state = readCdpState(cdpStateFile);
  const ports = [];
  if (state?.port && Number(state.port) > 0) ports.push(Number(state.port));
  if (preferredPort > 0 && !ports.includes(preferredPort)) ports.push(preferredPort);

  for (const port of ports) {
    const ver = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1000);
    if (ver?.webSocketDebuggerUrl) {
      return { port, browserWsUrl: ver.webSocketDebuggerUrl };
    }
  }
  return null;
}

/**
 * 启动或复用全局唯一的 DSH 共享浏览器（~/.dsh/shared-browser）：
 * - 登录、预览、以及其他所有 DSH 插件/Skill 共用同一个 Edge/Chrome Profile 与同一份 Cookie 罐
 * - 不使用 --app 模式，支持多标签页无缝复用；登录完成后常驻不杀死进程
 */
export async function ensureSharedBrowser({
  profileDir,
  cdpStateFile,
  preferredPort = DEFAULT_PREFERRED_PORT,
  browserPath = '',
  initialUrl = 'about:blank',
}) {
  const existing = await connectRunningSharedBrowser({ cdpStateFile, preferredPort });
  if (existing) {
    return { ...existing, reused: true };
  }

  const exe = findBrowserExecutable(browserPath);
  if (!exe) {
    throw new Error(
      '未在本机找到 Edge 或 Chrome 浏览器。请安装 Edge/Chrome，或在 cordis.patch.yml 中配置 browserPath。',
    );
  }

  fs.mkdirSync(profileDir, { recursive: true });
  const port = await pickDebugPort(preferredPort);

  const proc = spawn(
    exe,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1280,900',
      '--no-first-run',
      '--no-default-browser-check',
      initialUrl,
    ],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    },
  );
  proc.unref();

  let browserWsUrl = '';
  const bootDeadline = Date.now() + 15000;
  while (Date.now() < bootDeadline) {
    const ver = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1200);
    if (ver?.webSocketDebuggerUrl) {
      browserWsUrl = ver.webSocketDebuggerUrl;
      break;
    }
    await sleep(250);
  }

  if (!browserWsUrl) {
    throw new Error('DSH 共享浏览器启动超时（未能连接本地调试端口）。');
  }

  writeCdpState(cdpStateFile, { port, profileDir });
  return { port, browserWsUrl, reused: false };
}

async function tryValidateAndSaveCookies(client, cookies) {
  const hasEcontract = (cookies || []).some(
    (c) => c.name === 'econtract' && cookieMatchesHost(c.domain, 'econtract.mr.mct.gov.cn'),
  );
  if (!hasEcontract) return null;

  const cookieHeader = buildCookieHeaderForHost(cookies, 'econtract.mr.mct.gov.cn');
  const mctCookies = filterMctCdpCookies(cookies);
  const prevCookie = client.loadCookie();
  const prevCdp = client.loadCdpCookies();

  client.saveCookie(cookieHeader, { cdpCookies: mctCookies });
  try {
    const detail = await client.getContractDetail(CONTRACT_TYPES.domestic);
    return {
      ok: true,
      companyName: detail?.companyName || '',
      handlerName: detail?.companyHandlerName || '',
      sessionFile: client.sessionFile,
    };
  } catch {
    // 校验失败时恢复原会话文件，不覆盖已有数据
    if (prevCookie) client.saveCookie(prevCookie, { cdpCookies: prevCdp });
    return null;
  }
}

async function clickEcontractEntryOnDashboard(port) {
  const targets = (await fetchJson(`http://127.0.0.1:${port}/json/list`, 1500)) || [];
  const pageTargets = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  const dashboardTarget = pageTargets.find((t) => {
    const u = String(t.url || '');
    return (
      /^https:\/\/lxs\.mr\.mct\.gov\.cn\/?($|\?|#)/.test(u) &&
      !u.includes('/login') &&
      !u.includes('/register')
    );
  });
  if (!dashboardTarget) return false;

  await cdpCall(
    dashboardTarget.webSocketDebuggerUrl,
    'Runtime.evaluate',
    {
      expression: `(function(){
        var el = document.querySelector('.isEcontractStop');
        if (!el) {
          var links = Array.from(document.querySelectorAll('a'));
          el = links.find(function(a){ return (a.textContent || '').indexOf('电子合同') > -1; });
        }
        if (el) { el.click(); return 'clicked'; }
        return 'not_found';
      })()`,
      returnByValue: true,
    },
    3000,
  ).catch(() => {});
  return true;
}

/**
 * 静默从正在运行的 DSH 共享浏览器（以及可选的 9222 系统调试 Edge）同步最新有效 Cookie：
 * - 若用户在共享浏览器窗口里已经登录过，0 秒免弹窗静默同步，绝不重复要求登录！
 * - 若主站 lxs.mr.mct.gov.cn 已登录但电子合同子站未激活，自动点击「电子合同」静默续期。
 */
export async function syncCookieFromRunningBrowser({
  client,
  cdpStateFile,
  preferredPort = DEFAULT_PREFERRED_PORT,
  extraPorts = EXTRA_DISCOVERY_PORTS,
}) {
  const state = readCdpState(cdpStateFile);
  const candidatePorts = [];
  if (state?.port && Number(state.port) > 0) candidatePorts.push(Number(state.port));
  if (preferredPort > 0 && !candidatePorts.includes(preferredPort)) candidatePorts.push(preferredPort);
  for (const p of extraPorts || []) {
    if (p > 0 && !candidatePorts.includes(p)) candidatePorts.push(p);
  }

  for (const port of candidatePorts) {
    const ver = await fetchJson(`http://127.0.0.1:${port}/json/version`, 800);
    if (!ver?.webSocketDebuggerUrl) continue;

    const cookieRes = await cdpCall(ver.webSocketDebuggerUrl, 'Storage.getCookies', {}, 2500).catch(
      () => null,
    );
    const verified = await tryValidateAndSaveCookies(client, cookieRes?.cookies || []);
    if (verified) {
      return { synced: true, port, ...verified };
    }

    // 如果共享浏览器主站还在线，尝试静默点一次「电子合同」换取新 econtract Cookie
    const clicked = await clickEcontractEntryOnDashboard(port);
    if (clicked) {
      await sleep(2200);
      const retryRes = await cdpCall(ver.webSocketDebuggerUrl, 'Storage.getCookies', {}, 2500).catch(
        () => null,
      );
      const verifiedAfterSso = await tryValidateAndSaveCookies(client, retryRes?.cookies || []);
      if (verifiedAfterSso) {
        return { synced: true, port, viaSso: true, ...verifiedAfterSso };
      }
    }
  }

  return { synced: false };
}

async function openOrFocusUrlInSharedBrowser(port, browserWsUrl, url) {
  const targets = (await fetchJson(`http://127.0.0.1:${port}/json/list`, 1500)) || [];
  const pageTargets = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);

  // 若已有空白页，直接复用，不制造多余空标签
  const blankTab = pageTargets.find((t) => !t.url || t.url === 'about:blank' || t.url.startsWith('edge://newtab') || t.url.startsWith('chrome://newtab'));
  if (blankTab) {
    await cdpCall(blankTab.webSocketDebuggerUrl, 'Page.navigate', { url }, 5000);
    await cdpCall(blankTab.webSocketDebuggerUrl, 'Page.bringToFront', {}, 2000).catch(() => {});
    return blankTab.id;
  }

  const created = await cdpCall(browserWsUrl, 'Target.createTarget', { url }, 5000);
  const newId = created?.targetId;
  if (newId) {
    const freshTargets = (await fetchJson(`http://127.0.0.1:${port}/json/list`, 1500)) || [];
    const tab = freshTargets.find((t) => t.id === newId && t.webSocketDebuggerUrl);
    if (tab) {
      await cdpCall(tab.webSocketDebuggerUrl, 'Page.bringToFront', {}, 2000).catch(() => {});
    }
  }
  return newId || '';
}

/**
 * 在 DSH 共享浏览器中完成登录：
 * 1. 先静默检查运行中的共享浏览器是否已有有效 Cookie（有则直接返回，0 弹窗）；
 * 2. 拉起/复用唯一的 DSH 共享浏览器（~/.dsh/shared-browser），先检持久化 Cookie 是否仍有效；
 * 3. 若需登录，在共享浏览器中打开登录标签页并置顶，登录后自动进入电子合同抓取全量 Cookie；
 * 4. 登录成功后保持该共享浏览器常驻，后续预览与 DSH 其他插件直接共用同一份 Cookie！
 */
export async function launchInteractiveLogin({
  client,
  profileDir,
  cdpStateFile,
  preferredPort = DEFAULT_PREFERRED_PORT,
  browserPath = '',
  timeoutSec = 180,
  onStatus = () => {},
}) {
  // 1) 先尝试从已运行的 DSH 共享浏览器 / 9222 静默同步
  const synced = await syncCookieFromRunningBrowser({ client, cdpStateFile, preferredPort });
  if (synced.synced) {
    return {
      ok: true,
      reusedSession: true,
      companyName: synced.companyName,
      handlerName: synced.handlerName,
      sessionFile: synced.sessionFile,
    };
  }

  // 2) 拉起或复用唯一共享浏览器
  const { port, browserWsUrl, reused } = await ensureSharedBrowser({
    profileDir,
    cdpStateFile,
    preferredPort,
    browserPath,
    initialUrl: 'about:blank',
  });

  // 刚拉起共享浏览器时，检查持久化 Profile 里是否本身就存着未过期的 Cookie
  if (!reused) {
    const persisted = await cdpCall(browserWsUrl, 'Storage.getCookies', {}, 3000).catch(() => null);
    const verified = await tryValidateAndSaveCookies(client, persisted?.cookies || []);
    if (verified) {
      return {
        ok: true,
        reusedSession: true,
        companyName: verified.companyName,
        handlerName: verified.handlerName,
        sessionFile: verified.sessionFile,
      };
    }
  }

  // 3) 确实需要用户登录：在同一个共享浏览器窗口打开登录页并置顶
  await openOrFocusUrlInSharedBrowser(port, browserWsUrl, LOGIN_URL);
  onStatus('已在 DSH 共享浏览器打开登录页，请扫码或输入账号密码登录...');

  const deadline = Date.now() + Math.max(30, Number(timeoutSec) || 180) * 1000;
  let lastClickDashboardAt = 0;

  while (Date.now() < deadline) {
    const ver = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1200);
    if (!ver?.webSocketDebuggerUrl) {
      throw new Error('DSH 共享浏览器窗口已被手动关闭，未获取到电子合同 Cookie。');
    }

    if (Date.now() - lastClickDashboardAt > 4000) {
      const clicked = await clickEcontractEntryOnDashboard(port);
      if (clicked) {
        lastClickDashboardAt = Date.now();
        onStatus('检测到主站已登录，正在自动进入电子合同模块...');
      }
    }

    const cookieRes = await cdpCall(ver.webSocketDebuggerUrl, 'Storage.getCookies', {}, 3000).catch(
      () => null,
    );
    const verified = await tryValidateAndSaveCookies(client, cookieRes?.cookies || []);
    if (verified) {
      return {
        ok: true,
        reusedSession: false,
        companyName: verified.companyName,
        handlerName: verified.handlerName,
        sessionFile: verified.sessionFile,
      };
    }

    await sleep(1200);
  }

  throw new Error(`等待登录超时（${timeoutSec}秒），请重试。`);
}

/**
 * 在同一个 DSH 共享浏览器中直接免登打开电子合同预览/发签页：
 * - 与登录完全共用同一个 Profile 与常驻浏览器进程；
 * - 若浏览器内 Cookie 缺失或与 session.json 不一致，以精确的 host-only/domain 属性注入同步；
 * - 自动在新标签页打开并置顶，彻底告别二次登录。
 */
export async function openPreviewWithCookie({
  url,
  cookieHeader,
  cdpCookies = [],
  profileDir,
  cdpStateFile,
  preferredPort = DEFAULT_PREFERRED_PORT,
  browserPath = '',
}) {
  let shared;
  try {
    shared = await ensureSharedBrowser({
      profileDir,
      cdpStateFile,
      preferredPort,
      browserPath,
      initialUrl: 'about:blank',
    });
  } catch (err) {
    return { opened: false, reason: err?.message || '未找到本地 Edge/Chrome 浏览器' };
  }

  const { port, browserWsUrl, reused } = shared;
  const targetOrigin = new URL(url).origin;

  // 比对当前共享浏览器里的 econtract Cookie；不一致或缺失时才精确注入，避免重复覆写
  const currentRes = await cdpCall(browserWsUrl, 'Storage.getCookies', {}, 2500).catch(() => null);
  const currentCookies = currentRes?.cookies || [];
  const currentEcontract = currentCookies.find(
    (c) => c.name === 'econtract' && cookieMatchesHost(c.domain, 'econtract.mr.mct.gov.cn'),
  );
  const desiredMatch = /(?:^|;\s*)econtract=([^;]+)/.exec(String(cookieHeader || ''));
  const desiredVal = desiredMatch ? desiredMatch[1].trim() : '';

  if (desiredVal && (!currentEcontract || currentEcontract.value !== desiredVal)) {
    const params = toCdpCookieParams(cdpCookies, cookieHeader, targetOrigin);
    if (params.length > 0) {
      await cdpCall(browserWsUrl, 'Storage.setCookies', { cookies: params }, 3000).catch(() => {});
    }
  }

  await openOrFocusUrlInSharedBrowser(port, browserWsUrl, url);
  return { opened: true, reused, port };
}
