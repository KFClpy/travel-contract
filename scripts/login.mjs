#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EContractClient } from '../src/client.js';
import { launchInteractiveLogin } from '../src/login-browser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const client = new EContractClient({
  baseUrl: 'https://econtract.mr.mct.gov.cn',
  sessionFile: path.join(rootDir, 'data', 'session.json'),
});

try {
  const res = await launchInteractiveLogin({
    client,
    profileDir: path.join(rootDir, 'data', 'browser-profile'),
    timeoutSec: 180,
    onStatus: (msg) => console.log(`[login] ${msg}`),
  });
  console.log('✅ 登录成功并已自动保存 Cookie！');
  console.log(`   旅行社：${res.companyName || '(已识别)'}`);
  console.log(`   经办人：${res.handlerName || '(已识别)'}`);
  console.log(`   会话文件：${res.sessionFile}`);
} catch (err) {
  console.error(`❌ 登录失败：${err.message}`);
  process.exit(1);
}
