import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EContractClient, SessionExpiredError } from './client.js';
import { DEFAULT_CONFIG } from './constants.js';
import { readItineraryFile } from './docx.js';
import {
  launchInteractiveLogin,
  openPreviewWithCookie,
  resolveSharedBrowserDir,
  syncCookieFromRunningBrowser,
} from './login-browser.js';
import { sanitizeItineraryToHtml } from './sanitize.js';
import {
  assertPayloadComplete,
  buildContractPayload,
  validateAndNormalizeInput,
} from './validator.js';

const TOKEN_TTL_MS = 15 * 60 * 1000;

export class ContractService {
  constructor(pluginConfig = {}, options = {}) {
    this.baseDir = options.baseDir || process.cwd();
    const merged = {
      ...DEFAULT_CONFIG,
      ...pluginConfig,
      defaults: {
        ...DEFAULT_CONFIG.defaults,
        ...(pluginConfig.defaults || {}),
      },
    };
    this.config = merged;
    this.sessionFile = path.resolve(this.baseDir, merged.sessionFile);
    this.auditFile = path.resolve(this.baseDir, merged.auditFile);
    this.profileDir = resolveSharedBrowserDir(
      merged.sharedBrowserDir || merged.browserProfileDir || '~/.dsh/shared-browser',
      this.baseDir,
    );
    this.cdpStateFile = merged.sharedBrowserCdpFile
      ? resolveSharedBrowserDir(merged.sharedBrowserCdpFile, this.baseDir)
      : merged.previewCdpFile
        ? resolveSharedBrowserDir(merged.previewCdpFile, this.baseDir)
        : path.join(this.profileDir, 'cdp.json');
    this.sharedBrowserPort = Number(merged.sharedBrowserPort) || 9229;
    this.autoLoginOnExpire = merged.autoLoginOnExpire !== false;
    this.autoOpenPreview = merged.autoOpenPreview !== false;
    this.cookieSyncer = options.cookieSyncer || syncCookieFromRunningBrowser;
    this.loginLauncher = options.loginLauncher || launchInteractiveLogin;
    this.previewOpener = options.previewOpener || openPreviewWithCookie;
    this.client =
      options.client ||
      new EContractClient({
        baseUrl: merged.baseUrl,
        sessionFile: this.sessionFile,
        fetchImpl: options.fetchImpl,
      });
    this.pending = new Map();
  }

  async login({ timeoutSec = 180 } = {}) {
    const res = await this.loginLauncher({
      client: this.client,
      profileDir: this.profileDir,
      cdpStateFile: this.cdpStateFile,
      preferredPort: this.sharedBrowserPort,
      browserPath: this.config.browserPath || '',
      timeoutSec,
    });
    return [
      res.reusedSession
        ? '✅ 已直接复用 DSH 共享浏览器中的有效登录态，无需重新登录！'
        : '✅ DSH 共享浏览器登录成功，已自动捕获并共享全站 Cookie！',
      `- 旅行社：${res.companyName || '(已自动识别)'}`,
      `- 经办人：${res.handlerName || '(已自动识别)'}`,
      '- 后续签约走纯 HTTP，预览页直接在同一个 DSH 共享浏览器打开，无需重复登录。',
    ].join('\n');
  }

  async withAutoLogin(fn) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof SessionExpiredError && this.autoLoginOnExpire) {
        // 先尝试从运行中的 DSH 共享浏览器静默同步最新 Cookie（0 弹窗）
        const synced = await this.cookieSyncer({
          client: this.client,
          cdpStateFile: this.cdpStateFile,
          preferredPort: this.sharedBrowserPort,
        }).catch(() => ({ synced: false }));

        if (!synced?.synced) {
          await this.loginLauncher({
            client: this.client,
            profileDir: this.profileDir,
            cdpStateFile: this.cdpStateFile,
            preferredPort: this.sharedBrowserPort,
            browserPath: this.config.browserPath || '',
            timeoutSec: this.config.loginTimeoutSec || 180,
          });
        }
        return await fn();
      }
      throw err;
    }
  }

  cleanExpired() {
    const now = Date.now();
    for (const [token, entry] of this.pending.entries()) {
      if (entry.expiresAt <= now) this.pending.delete(token);
    }
  }

  appendAudit(record) {
    try {
      fs.mkdirSync(path.dirname(this.auditFile), { recursive: true });
      fs.appendFileSync(
        this.auditFile,
        `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`,
        'utf8',
      );
    } catch {}
  }

  async resolveItinerary(normalized, rawInput = {}) {
    // 1) 优先直接原样读取 Word(.docx) / 文本行程文件（保留完整文字与表格样式，0 LLM 复述 Token）
    const itineraryFile = String(rawInput.itineraryFile || '').trim();
    if (itineraryFile) {
      const { html: rawContent, fileName } = readItineraryFile(itineraryFile);
      const html = sanitizeItineraryToHtml(rawContent);
      return {
        source: `行程文件带样式原文(${fileName})`,
        productId: normalized.productId || '',
        itineraryType: 1,
        dayList: [
          {
            siteList: [{ description: html }],
          },
        ],
        shoppings: [],
        payments: [],
      };
    }

    // 2) 直接原样透传粘贴的行程文本（简易模式）
    if (normalized.itineraryHtml) {
      return {
        source: '行程原文（简易录入）',
        productId: normalized.productId || '',
        itineraryType: 1,
        dayList: [
          {
            siteList: [{ description: normalized.itineraryHtml }],
          },
        ],
        shoppings: [],
        payments: [],
      };
    }

    let targetProductId = normalized.productId;
    let matchedName = '';

    if (!targetProductId) {
      const list = await this.client.searchProducts(
        normalized.contractSpec.viewId,
        normalized.lineName,
      );
      if (Array.isArray(list) && list.length > 0) {
        const exact = list.find((p) => (p.name || '').trim() === normalized.lineName);
        const picked = exact || list[0];
        targetProductId = String(picked.id || picked.product_id || '');
        matchedName = picked.name || '';
      }
    }

    if (!targetProductId) {
      throw new Error(
        `未提供行程文本 (itinerary)，且平台产品库中未匹配到「${normalized.lineName}」。请补充简短行程文本后再试。`,
      );
    }

    const detail = await this.client.getProductDetail(targetProductId);
    const dayList = detail?.content || [];
    if (!Array.isArray(dayList) || dayList.length === 0) {
      throw new Error(`匹配到的产品 (id=${targetProductId}) 行程为空，请直接提供行程文本 (itinerary)。`);
    }

    return {
      source: `平台产品库(${matchedName || targetProductId})`,
      productId: targetProductId,
      itineraryType: detail.itineraryType ?? 0,
      dayList,
      shoppings: detail.shoppings || [],
      payments: detail.payments || [],
    };
  }

  async prepare(rawInput) {
    this.cleanExpired();

    const check = validateAndNormalizeInput(rawInput, this.config);
    if (!check.ok) {
      return `❌ 校验未通过，请补充或修正以下问题：\n${check.errors.map((e, i) => `${i + 1}. ${e}`).join('\n')}`;
    }

    const { normalized } = check;
    const { detailData, resolvedItinerary } = await this.withAutoLogin(async () => {
      const detail = await this.client.getContractDetail(normalized.contractSpec);
      const itin = await this.resolveItinerary(normalized, rawInput);
      return { detailData: detail, resolvedItinerary: itin };
    });

    // 预构建一次完整 Payload 并执行终审守卫，确保账号主体/行程/Step3 全部齐备后再给用户核对
    const dryRunPayload = buildContractPayload(normalized, detailData, resolvedItinerary, {
      mode: 'preview',
    });
    assertPayloadComplete(dryRunPayload, { mode: 'preview' });

    const confirmToken = `ct_${crypto.randomBytes(6).toString('hex')}`;
    this.pending.set(confirmToken, {
      normalized,
      detailData,
      resolvedItinerary,
      expiresAt: Date.now() + TOKEN_TTL_MS,
    });

    const signerLine = `${normalized.signatory.name} (${normalized.signatory.phone})`;
    const groupDesc =
      normalized.companionTourists.length === 0
        ? '单人签约（同行表留空）'
        : `整组 ${normalized.totalPeople} 人（同行 ${normalized.companionTourists.length} 人，成人已自动勾选签署）`;

    return [
      '✅ 合同要素核对通过（尚未提交）：',
      `- 类型/产品：${normalized.contractSpec.contractName} | ${normalized.lineName}`,
      `- 团期/团号：${normalized.exitDate} ${normalized.exitTime}时 → ${normalized.entryDate} ${normalized.entryTime}时（${normalized.days}天${normalized.nights}夜）| ${normalized.groupNumber}`,
      `- 费用/支付：单价 ${normalized.adultCost} 元/人，合计 ${normalized.totalCost} 元 | ${normalized.payWayLabel}（${normalized.payDate}）`,
      `- 游客代表：${signerLine} | ${groupDesc}`,
      `- 行程来源：${resolvedItinerary.source} | 保险：${normalized.defaults.insuranceProductName} | 最低成团：${normalized.defaults.leastNum}人 | 争议：第${normalized.defaults.disputeDealWay}种`,
      `- 确认令牌：${confirmToken}（15分钟内有效，请让用户确认后调用 travel_contract_submit）`,
    ].join('\n');
  }

  async submit({ confirmToken, mode = 'preview', openPreview } = {}) {
    this.cleanExpired();
    const token = String(confirmToken || '').trim();
    const entry = this.pending.get(token);
    if (!entry) {
      return '❌ confirmToken 无效或已过期，请重新调用 travel_contract_prepare 生成新的确认令牌。';
    }

    const submitMode = mode === 'draft' ? 'draft' : 'preview';
    const payload = buildContractPayload(
      entry.normalized,
      entry.detailData,
      entry.resolvedItinerary,
      { mode: submitMode },
    );
    // 发往 /econtract/contract/save 前最后一道硬拦截
    assertPayloadComplete(payload, { mode: submitMode });

    const result = await this.withAutoLogin(() =>
      this.client.saveContract(payload, entry.normalized.contractSpec),
    );
    this.pending.delete(token);

    const ecNumber = result?.ecNumber || '';
    const previewUrl = ecNumber
      ? this.client.buildPreviewUrl(ecNumber, entry.normalized.contractSpec.viewId)
      : '';

    this.appendAudit({
      action: submitMode,
      ecNumber,
      contractType: entry.normalized.contractSpec.key,
      lineName: entry.normalized.lineName,
      groupNumber: entry.normalized.groupNumber,
      totalCost: entry.normalized.totalCost,
      totalPeople: entry.normalized.totalPeople,
      signerName: entry.normalized.signatory.name,
    });

    const shouldOpen =
      previewUrl &&
      (openPreview === true || (openPreview !== false && submitMode === 'preview' && this.autoOpenPreview));

    let openNote = '';
    if (shouldOpen) {
      try {
        const opened = await this.previewOpener({
          url: previewUrl,
          cookieHeader: this.client.loadCookie(),
          cdpCookies: this.client.loadCdpCookies(),
          profileDir: this.profileDir,
          cdpStateFile: this.cdpStateFile,
          preferredPort: this.sharedBrowserPort,
          browserPath: this.config.browserPath || '',
        });
        if (opened?.opened) {
          openNote =
            '- 预览窗口：✅ 已在 DSH 共享浏览器免登打开预览/发签页（请直接在该窗口发签，勿在普通浏览器重复登录同账号以免互踢）';
        }
      } catch (err) {
        openNote = `- 预览窗口自动打开失败（${err?.message || '未知错误'}），可手动访问链接`;
      }
    }

    return [
      submitMode === 'draft' ? '✅ 合同草稿已保存！' : '✅ 电子合同已生成！',
      `- 合同编号：${ecNumber || '(平台未返回编号，请前往草稿箱查看)'}`,
      `- 团号/线路：${entry.normalized.groupNumber} | ${entry.normalized.lineName}`,
      `- 合计/人数：${entry.normalized.totalCost} 元 / ${entry.normalized.totalPeople} 人`,
      openNote,
      previewUrl ? `- 预览/发签链接：${previewUrl}` : '- 草稿箱：https://econtract.mr.mct.gov.cn/travel/electronicContract/1',
    ]
      .filter(Boolean)
      .join('\n');
  }
}
