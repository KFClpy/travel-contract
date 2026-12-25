import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { extractTextFromDocumentXml, readItineraryFile } from '../src/docx.js';
import { extractFromIdCard, verifyIdCard } from '../src/idcard.js';
import { buildCookieHeaderForHost, parseCookieHeader } from '../src/login-browser.js';
import { sanitizeItineraryToHtml } from '../src/sanitize.js';
import { jqueryParam } from '../src/serializer.js';
import { ContractService } from '../src/service.js';
import {
  assertPayloadComplete,
  buildContractPayload,
  validateAndNormalizeInput,
} from '../src/validator.js';

function makeValidId(prefix17) {
  const checkBits = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  const weights = [2, 4, 8, 5, 10, 9, 7, 3, 6, 1, 2, 4, 8, 5, 10, 9, 7];
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    sum += Number(prefix17[16 - i]) * weights[i];
  }
  return prefix17 + checkBits[sum % 11];
}

const ID_MALE = makeValidId('11010119900101001');
const ID_FEMALE = makeValidId('11010119920518002');
const ID_CHILD = makeValidId('11010120180601003');

test('verifyIdCard and extractFromIdCard match platform rules', () => {
  assert.equal(verifyIdCard(ID_MALE), true);
  assert.equal(verifyIdCard(ID_FEMALE), true);
  assert.equal(verifyIdCard('110101199001010010'), false);

  assert.deepEqual(extractFromIdCard(ID_MALE), { gender: '0', birthday: '1990/01/01' });
  assert.deepEqual(extractFromIdCard(ID_FEMALE), { gender: '1', birthday: '1992/05/18' });
});

test('sanitizeItineraryToHtml strips Word comments and mso-* styles to avoid WAF 405', () => {
  const cleanPlain = sanitizeItineraryToHtml('D1 -- 抵达昆明\nD2 游览石林');
  assert.equal(cleanPlain, '<p>D1 — 抵达昆明</p><p>D2 游览石林</p>');

  const cleanHtml = sanitizeItineraryToHtml(
    '<!--[if gte mso 9]><xml>bad</xml><![endif]--><p class="MsoNormal" style="mso-bidi-font-size:10pt;color:red">第一天</p><img src="file:///C:/a.png">',
  );
  assert.equal(cleanHtml.includes('--'), false);
  assert.equal(cleanHtml.includes('mso-'), false);
  assert.equal(cleanHtml.includes('file://'), false);
  assert.equal(cleanHtml.includes('第一天'), true);
});

test('single-person contract auto-generates defaults and keeps companion tourists empty', () => {
  const res = validateAndNormalizeInput({
    lineName: '云南双飞6日游',
    exitDate: '2026-12-16',
    days: 6,
    adultCost: 3800,
    tourists: `张伟,${ID_MALE},13800138000`,
    itinerary: '第一天昆明\n第二天大理',
  });

  assert.equal(res.ok, true, res.errors.join('; '));
  const n = res.normalized;
  assert.equal(n.entryDate, '2026-12-21');
  assert.equal(n.days, 6);
  assert.equal(n.nights, 5);
  assert.equal(n.groupNumber, 'YKHY20261216');
  assert.equal(n.exitTime, '5');
  assert.equal(n.entryTime, '19');
  assert.equal(n.payWay, '1');
  assert.equal(n.totalCost, '3800');
  assert.equal(n.companionTourists.length, 0);

  const payload = buildContractPayload(
    n,
    {
      creditCode: 'CREDIT123',
      cloudId: 'CLOUD1',
      companyName: '测试国际旅行社',
      companyAddress: '测试地址1号',
      companyLicense: 'L-TEST001',
      companyHandlerName: '经办人A',
      companyHandlerMobile: '13900000001',
      companyBusinesstype: '国内旅游业务',
      signatory: { signingPlace: '测试地址1号' },
    },
    {
      productId: '',
      itineraryType: 1,
      dayList: [{ siteList: [{ description: n.itineraryHtml }] }],
      shoppings: [],
      payments: [],
    },
    { mode: 'preview' },
  );

  assert.equal(payload.exitDate, '2026-12-16 5:00:00');
  assert.equal(payload.entryDate, '2026-12-21 19:00:00');
  assert.equal(payload.insuranceType, '1');
  assert.equal(payload.productName, '平安江泰');
  assert.equal(payload.leastNum, '10');
  assert.equal(payload.disputeDealWay, '1');
  assert.equal(payload.authType, '0');
  assert.equal(payload.signatory.isJoin, '1');
  assert.deepEqual(payload.tourists, []);

  const form = jqueryParam(payload);
  assert.ok(form.includes('expId=GF-2014-2401'));
  assert.ok(form.includes('groupNumber=YKHY20261216'));
  assert.ok(form.includes('signatory%5BID%5D%5BIDType%5D=1'));
  assert.ok(form.includes('dayList%5B0%5D%5BsiteList%5D%5B0%5D%5Bdescription%5D='));
});

test('multi-person group automatically checks isSigner=1 for adults (not children) and validates unique phones', () => {
  const okRes = validateAndNormalizeInput({
    lineName: '北京纯玩4日游',
    exitDate: '2026-12-20',
    entryDate: '2026-12-23',
    adultCost: 2600,
    tourists: [
      `张伟,${ID_MALE},13800138000`,
      `李敏,${ID_FEMALE},13900139000`,
      `张小明,${ID_CHILD},,儿童`,
    ].join('\n'),
    itinerary: '北京四日游行程',
  });

  assert.equal(okRes.ok, true, okRes.errors.join('; '));
  assert.equal(okRes.normalized.totalPeople, 3);
  assert.equal(okRes.normalized.totalCost, '7800');
  assert.equal(okRes.normalized.companionTourists.length, 2);
  assert.equal(okRes.normalized.companionTourists[0].isSigner, 1);
  assert.equal(okRes.normalized.companionTourists[0].gender, '1');
  assert.equal(okRes.normalized.companionTourists[1].isChild, 1);
  assert.equal(okRes.normalized.companionTourists[1].isSigner, 0);

  const dupPhone = validateAndNormalizeInput({
    lineName: '北京纯玩4日游',
    exitDate: '2026-12-20',
    days: 4,
    adultCost: 2600,
    tourists: `张伟,${ID_MALE},13800138000\n李敏,${ID_FEMALE},13800138000`,
    itinerary: '行程',
  });
  assert.equal(dupPhone.ok, false);
  assert.ok(dupPhone.errors.some((e) => e.includes('手机号') && e.includes('重复')));
});

test('ContractService end-to-end prepare -> submit sends exact form-urlencoded POST requests', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-travel-test-'));
  const sessionPath = path.join(tmpDir, 'session.json');
  fs.writeFileSync(sessionPath, JSON.stringify({ cookie: 'SESSION=mock_cookie_123' }), 'utf8');

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (url.endsWith('/econtract/contract/detail')) {
      return new Response(
        JSON.stringify({
          errorCode: 0,
          data: {
            creditCode: 'CC001',
            cloudId: 'CL001',
            companyName: '测试旅行社',
            companyAddress: '测试路1号',
            companyLicense: 'L-001',
            companyHandlerName: '经办人',
            companyHandlerMobile: '13800000000',
            companyBusinesstype: '国内旅游业务',
            signatory: { signingPlace: '测试路1号' },
          },
        }),
        { status: 200 },
      );
    }
    if (url.endsWith('/econtract/contract/save')) {
      return new Response(
        JSON.stringify({ errorCode: 0, data: { ecNumber: 'EC202612160001' } }),
        { status: 200 },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  let previewOpenedWith = null;
  const service = new ContractService(
    { sessionFile: sessionPath, auditFile: path.join(tmpDir, 'audit.jsonl') },
    {
      baseDir: tmpDir,
      fetchImpl: mockFetch,
      previewOpener: async (opts) => {
        previewOpenedWith = opts;
        return { opened: true, reused: false };
      },
    },
  );

  const prepOut = await service.prepare({
    lineName: '大连2日游',
    exitDate: '2026-12-16',
    days: 2,
    adultCost: 500,
    tourists: `张伟,${ID_MALE},13800138000\n李敏,${ID_FEMALE},13900139000`,
    itinerary: '第一天星海广场，第二天老虎滩',
  });

  assert.ok(prepOut.includes('合同要素核对通过'));
  assert.ok(prepOut.includes('YKHY20261216'));
  assert.ok(prepOut.includes('成人已自动勾选签署'));

  const tokenMatch = prepOut.match(/ct_[a-f0-9]+/);
  assert.ok(tokenMatch, 'confirmToken should be returned');

  const subOut = await service.submit({ confirmToken: tokenMatch[0], mode: 'preview' });
  assert.ok(subOut.includes('EC202612160001'));
  assert.ok(subOut.includes('/travel/electronicContract/create/predetail?ecNumber=EC202612160001'));
  assert.ok(subOut.includes('已自动注入 Cookie 免登打开预览/发签页'));
  assert.ok(previewOpenedWith);
  assert.equal(previewOpenedWith.cookieHeader, 'SESSION=mock_cookie_123');
  assert.ok(previewOpenedWith.url.includes('ecNumber=EC202612160001'));

  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'POST');
  assert.ok(calls[0].url.endsWith('/econtract/contract/detail'));
  assert.equal(calls[1].method, 'POST');
  assert.ok(calls[1].url.endsWith('/econtract/contract/save'));
  assert.equal(calls[1].headers['Content-Type'], 'application/x-www-form-urlencoded; charset=UTF-8');
  assert.ok(calls[1].body.includes('tourists%5B0%5D%5BisSigner%5D=1'));
  assert.ok(calls[1].body.includes('productName=%E5%B9%B3%E5%AE%89%E6%B1%9F%E6%B3%B0'));
  assert.ok(calls[1].body.includes('leastNum=10'));
  assert.ok(calls[1].body.includes('disputeDealWay=1'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('buildCookieHeaderForHost filters cookies by domain and autoLoginOnExpire seamlessly retries on 4000', async () => {
  const header = buildCookieHeaderForHost(
    [
      { name: 'econtract', value: 'abc', domain: 'econtract.mr.mct.gov.cn' },
      { name: 'acw_tc', value: 'xyz', domain: '.mr.mct.gov.cn' },
      { name: 'other', value: 'ignored', domain: 'example.com' },
    ],
    'econtract.mr.mct.gov.cn',
  );
  assert.equal(header, 'econtract=abc; acw_tc=xyz');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-travel-autologin-'));
  const sessionPath = path.join(tmpDir, 'session.json');
  fs.writeFileSync(sessionPath, JSON.stringify({ cookie: 'econtract=expired' }), 'utf8');

  let loginTriggered = 0;
  let detailCalls = 0;

  const mockFetch = async (url) => {
    if (url.endsWith('/econtract/contract/detail')) {
      detailCalls++;
      if (detailCalls === 1) {
        return new Response(JSON.stringify({ errorCode: 4000, errorMessage: '登录超时' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          errorCode: 0,
          data: {
            companyName: '自动重登测试旅行社',
            companyAddress: '测试路1号',
            companyLicense: 'L-002',
            companyHandlerName: '经办人B',
            companyHandlerMobile: '13800000000',
            companyBusinesstype: '国内旅游业务',
            signatory: { signingPlace: '测试路1号' },
          },
        }),
        { status: 200 },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const service = new ContractService(
    { sessionFile: sessionPath, autoLoginOnExpire: true },
    {
      baseDir: tmpDir,
      fetchImpl: mockFetch,
      loginLauncher: async ({ client }) => {
        loginTriggered++;
        client.saveCookie('econtract=fresh_cookie');
        return { ok: true, companyName: '自动重登测试旅行社', handlerName: '经办人B', sessionFile: sessionPath };
      },
    },
  );

  const out = await service.prepare({
    lineName: '大连2日游',
    exitDate: '2026-12-16',
    days: 2,
    adultCost: 500,
    tourists: `张伟,${ID_MALE},13800138000`,
    itinerary: '第一天星海广场',
  });

  assert.equal(loginTriggered, 1);
  assert.equal(detailCalls, 2);
  assert.ok(out.includes('合同要素核对通过'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('assertPayloadComplete blocks incomplete payload before HTTP submission', () => {
  const res = validateAndNormalizeInput({
    lineName: '大连2日游',
    exitDate: '2026-12-16',
    days: 2,
    adultCost: 500,
    tourists: `张伟,${ID_MALE},13800138000`,
    itinerary: '第一天星海广场',
  });
  const payload = buildContractPayload(
    res.normalized,
    {
      companyName: '', // 模拟 detail 接口漏返回旅行社名称
      companyAddress: '测试路1号',
      companyLicense: 'L-001',
      companyHandlerName: '经办人',
      companyHandlerMobile: '13800000000',
      companyBusinesstype: '国内旅游业务',
      signatory: { signingPlace: '测试路1号' },
    },
    {
      productId: '',
      itineraryType: 1,
      dayList: [], // 模拟行程为空
      shoppings: [],
      payments: [],
    },
    { mode: 'preview' },
  );

  assert.throws(
    () => assertPayloadComplete(payload, { mode: 'preview' }),
    (err) =>
      err.message.includes('提交前终审拦截') &&
      err.message.includes('旅行社名称(companyName)') &&
      err.message.includes('行程信息(dayList)'),
  );
});

test('parseCookieHeader converts cookie string to CDP Storage.setCookies format', () => {
  const cookies = parseCookieHeader(
    'acw_tc=abc123; econtract=s%3Atoken.sig; _yfxkpy=123',
    'https://econtract.mr.mct.gov.cn',
  );
  assert.equal(cookies.length, 3);
  const ec = cookies.find((c) => c.name === 'econtract');
  assert.equal(ec.value, 's%3Atoken.sig');
  assert.equal(ec.domain, 'econtract.mr.mct.gov.cn');
  assert.equal(ec.secure, true);
  assert.equal(ec.httpOnly, true);
});

test('extractTextFromDocumentXml preserves Word itinerary paragraphs verbatim without summarizing', () => {
  const sampleXml = `
    <w:document><w:body>
      <w:p><w:r><w:t>第一天：营口出发，乘飞机前往昆明（含晚餐）</w:t></w:r></w:p>
      <w:p><w:r><w:t>第二天：游览石林风景区&amp;滇池大坝</w:t></w:r><w:r><w:br/><w:t>住宿：昆明四星级酒店</w:t></w:r></w:p>
    </w:body></w:document>
  `;
  const text = extractTextFromDocumentXml(sampleXml);
  assert.equal(
    text,
    '第一天：营口出发，乘飞机前往昆明（含晚餐）\n第二天：游览石林风景区&滇池大坝\n住宿：昆明四星级酒店',
  );

  // Also test reading a real .txt itinerary file via readItineraryFile
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-itin-file-'));
  const txtPath = path.join(tmpDir, '行程单.txt');
  fs.writeFileSync(txtPath, 'D1 昆明接机\nD2 石林一日游', 'utf8');
  const readRes = readItineraryFile(txtPath);
  assert.equal(readRes.fileName, '行程单.txt');
  assert.equal(readRes.text, 'D1 昆明接机\nD2 石林一日游');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
