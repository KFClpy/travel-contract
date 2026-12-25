import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { CONTRACT_TYPES } from './constants.js';

const LOGIN_URL = 'https://lxs.mr.mct.gov.cn/login';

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
 * 将 Cookie 头字符串解析为 CDP Storage.setCookies 参数数组
 */
export function parseCookieHeader(cookieHeader, targetOrigin = 'https://econtract.mr.mct.gov.cn') {
  const host = new URL(targetOrigin).hostname;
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
      domain: host,
      path: '/',
      secure: targetOrigin.startsWith('https://'),
      httpOnly: name === 'econtract',
    });
  }
  return list;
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

function readPreviewPort(cdpStateFile) {
  if (!cdpStateFile || !fs.existsSync(cdpStateFile)) return 0;
  try {
    const data = JSON.parse(fs.readFileSync(cdpStateFile, 'utf8'));
    return Number(data.port) || 0;
  } catch {
    return 0;
  }
}

function writePreviewPort(cdpStateFile, port) {
  if (!cdpStateFile) return;
  try {
    fs.mkdirSync(path.dirname(cdpStateFile), { recursive: true });
    fs.writeFileSync(
      cdpStateFile,
      JSON.stringify({ port, updatedAt: new Date().toISOString() }, null, 2),
      'utf8',
    );
  } catch {}
}

/**
 * 弹出可视化 Edge/Chrome 登录窗口，等待用户完成登录，
 * 登录后自动跳转电子合同模块、抓取 Cookie 写入 session.json 并自动关闭窗口。
 */
export async function launchInteractiveLogin({
  client,
  profileDir,
  browserPath = '',
  timeoutSec = 180,
  onStatus = () => {},
}) {
  const exe = findBrowserExecutable(browserPath);
  if (!exe) {
    throw new Error(
      '未在本机找到 Edge 或 Chrome 浏览器。请安装 Edge/Chrome，或在 cordis.patch.yml 中配置 browserPath。',
    );
  }

  fs.mkdirSync(profileDir, { recursive: true });
  const port = await getFreePort();

  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--window-size=1200,820',
    '--no-first-run',
    '--no-default-browser-check',
    `--app=${LOGIN_URL}`,
  ];

  const proc = spawn(exe, args, {
    detached: false,
    stdio: 'ignore',
    windowsHide: false,
  });

  let exited = false;
  proc.on('exit', () => {
    exited = true;
  });

  const closeBrowser = async (browserWsUrl) => {
    if (browserWsUrl) {
      await cdpCall(browserWsUrl, 'Browser.close', {}, 2000).catch(() => {});
      await sleep(300);
    }
    if (!exited) {
      try {
        proc.kill();
      } catch {}
    }
  };

  onStatus('已弹出登录窗口，请扫码或输入账号密码登录...');

  let browserWsUrl = '';
  const bootDeadline = Date.now() + 15000;
  while (Date.now() < bootDeadline && !exited) {
    const ver = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1500);
    if (ver?.webSocketDebuggerUrl) {
      browserWsUrl = ver.webSocketDebuggerUrl;
      break;
    }
    await sleep(300);
  }

  if (!browserWsUrl) {
    await closeBrowser('');
    throw new Error('浏览器登录窗口启动超时（未能连接本地调试端口）。');
  }

  const deadline = Date.now() + Math.max(30, Number(timeoutSec) || 180) * 1000;
  let lastClickDashboardAt = 0;

  try {
    while (Date.now() < deadline) {
      if (exited) {
        throw new Error('登录窗口已被手动关闭，未获取到电子合同 Cookie。');
      }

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

      if (dashboardTarget && Date.now() - lastClickDashboardAt > 4000) {
        lastClickDashboardAt = Date.now();
        onStatus('检测到主站已登录，正在自动进入电子合同模块...');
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
      }

      const cookieRes = await cdpCall(browserWsUrl, 'Storage.getCookies', {}, 3000).catch(
        () => null,
      );
      const cookies = cookieRes?.cookies || [];
      const hasEcontractCookie = cookies.some(
        (c) => c.name === 'econtract' && cookieMatchesHost(c.domain, 'econtract.mr.mct.gov.cn'),
      );

      if (hasEcontractCookie) {
        const cookieHeader = buildCookieHeaderForHost(cookies, 'econtract.mr.mct.gov.cn');
        client.saveCookie(cookieHeader);
        try {
          const detail = await client.getContractDetail(CONTRACT_TYPES.domestic);
          await closeBrowser(browserWsUrl);
          return {
            ok: true,
            companyName: detail?.companyName || '',
            handlerName: detail?.companyHandlerName || '',
            sessionFile: client.sessionFile,
          };
        } catch {
          // 忽略过期残留 Cookie，等待新登录覆盖
        }
      }

      await sleep(1200);
    }

    await closeBrowser(browserWsUrl);
    throw new Error(`等待登录超时（${timeoutSec}秒），请重试。`);
  } catch (err) {
    await closeBrowser(browserWsUrl);
    throw err;
  }
}

/**
 * 使用当前有效 Cookie 直接免登打开电子合同预览/发签页：
 * - 若插件专属预览窗口已在运行，直接注入刷新 Cookie 并新建标签页打开；
 * - 否则拉起独立预览窗口、先注入 Cookie 再直达 previewUrl，彻底告别二次登录。
 */
export async function openPreviewWithCookie({
  url,
  cookieHeader,
  profileDir,
  cdpStateFile,
  browserPath = '',
}) {
  const exe = findBrowserExecutable(browserPath);
  if (!exe) {
    return { opened: false, reason: '未找到本地 Edge/Chrome 浏览器' };
  }

  const targetOrigin = new URL(url).origin;
  const cdpCookies = parseCookieHeader(cookieHeader, targetOrigin);

  // 1) 优先复用已经打开的插件预览窗口（同一 Profile）
  const existingPort = readPreviewPort(cdpStateFile);
  if (existingPort > 0) {
    const ver = await fetchJson(`http://127.0.0.1:${existingPort}/json/version`, 1000);
    if (ver?.webSocketDebuggerUrl) {
      if (cdpCookies.length > 0) {
        await cdpCall(ver.webSocketDebuggerUrl, 'Storage.setCookies', { cookies: cdpCookies }, 3000).catch(
          () => {},
        );
      }
      await cdpCall(ver.webSocketDebuggerUrl, 'Target.createTarget', { url }, 3000);
      return { opened: true, reused: true };
    }
  }

  // 2) 启动新的独立预览窗口（使用独立于日常浏览器的 profileDir，不打断用户日常浏览）
  const previewProfile = path.join(profileDir, 'preview');
  fs.mkdirSync(previewProfile, { recursive: true });
  const port = await getFreePort();

  const proc = spawn(
    exe,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${previewProfile}`,
      '--window-size=1280,900',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    },
  );
  proc.unref();

  let browserWsUrl = '';
  const bootDeadline = Date.now() + 12000;
  while (Date.now() < bootDeadline) {
    const ver = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1200);
    if (ver?.webSocketDebuggerUrl) {
      browserWsUrl = ver.webSocketDebuggerUrl;
      break;
    }
    await sleep(250);
  }

  if (!browserWsUrl) {
    return { opened: false, reason: '预览浏览器启动超时' };
  }

  writePreviewPort(cdpStateFile, port);

  if (cdpCookies.length > 0) {
    await cdpCall(browserWsUrl, 'Storage.setCookies', { cookies: cdpCookies }, 3000);
  }

  const targets = (await fetchJson(`http://127.0.0.1:${port}/json/list`, 1500)) || [];
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (pageTarget) {
    await cdpCall(pageTarget.webSocketDebuggerUrl, 'Page.navigate', { url }, 5000);
  } else {
    await cdpCall(browserWsUrl, 'Target.createTarget', { url }, 5000);
  }

  return { opened: true, reused: false };
}
