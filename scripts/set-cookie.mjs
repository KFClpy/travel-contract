#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EContractClient } from '../src/client.js';
import { CONTRACT_TYPES } from '../src/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sessionFile = path.join(rootDir, 'data', 'session.json');

const client = new EContractClient({
  baseUrl: 'https://econtract.mr.mct.gov.cn',
  sessionFile,
});

const arg = process.argv.slice(2).join(' ').trim();

if (!arg) {
  console.log('用法:');
  console.log('  node scripts/set-cookie.mjs "<Cookie字符串>"   # 保存 Cookie 并测试登录态');
  console.log('  node scripts/set-cookie.mjs --check           # 仅检测当前 session.json 是否有效');
  process.exit(1);
}

if (arg !== '--check') {
  const cleaned = arg.replace(/^cookie:\s*/i, '').trim();
  client.saveCookie(cleaned);
  console.log(`已写入本地会话文件：${sessionFile}`);
}

try {
  const detail = await client.getContractDetail(CONTRACT_TYPES.domestic);
  console.log('✅ 登录态有效！已自动识别旅行社账号：');
  console.log(`   旅行社：${detail.companyName || '(未知)'}`);
  console.log(`   经办人：${detail.companyHandlerName || '(未知)'}`);
} catch (err) {
  console.error(`❌ 登录态校验失败：${err.message}`);
  process.exit(2);
}
