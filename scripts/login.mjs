#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EContractClient } from '../src/client.js';
import { launchInteractiveLogin, resolveSharedBrowserDir } from '../src/login-browser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sharedDir = resolveSharedBrowserDir('~/.dsh/shared-browser', rootDir);

const client = new EContractClient({
  baseUrl: 'https://econtract.mr.mct.gov.cn',
  sessionFile: path.join(rootDir, 'data', 'session.json'),
});

try {
  const res = await launchInteractiveLogin({
    client,
    profileDir: sharedDir,
    cdpStateFile: path.join(sharedDir, 'cdp.json'),
    timeoutSec: 180,
    onStatus: (msg) => console.log(`[login] ${msg}`),
  });
  console.log(
    res.reusedSession
      ? '✅ 已直接复用 DSH 共享浏览器有效登录态！'
      : '✅ 登录成功并已共享保存 Cookie！',
  );
  console.log(`   旅行社：${res.companyName || '(已识别)'}`);
  console.log(`   经办人：${res.handlerName || '(已识别)'}`);
  console.log(`   共享浏览器目录：${sharedDir}`);
  console.log(`   会话文件：${res.sessionFile}`);
} catch (err) {
  console.error(`❌ 登录失败：${err.message}`);
  process.exit(1);
}
