import {
  DEFAULT_CONFIG,
  PAY_WAY_LABELS,
  resolveContractType,
  resolvePayWay,
} from './constants.js';
import {
  extractFromIdCard,
  normalizeIdCard,
  verifyIdCard,
  verifyMobile,
  verifyPassport,
} from './idcard.js';
import { sanitizeItineraryToHtml } from './sanitize.js';

const MONEY_REG = /(^[1-9]([0-9]+)?(\.[0-9]{1,2})?$)|(^(0){1}$)|(^[0-9]\.[0-9]([0-9])?$)/;
const DATE_REG = /^\d{4}-\d{2}-\d{2}$/;

function todayShanghai() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

function parseDateUtc(dateStr) {
  if (!DATE_REG.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

function formatDateUtc(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(dateStr, delta) {
  const dt = parseDateUtc(dateStr);
  if (!dt) return null;
  dt.setUTCDate(dt.getUTCDate() + delta);
  return formatDateUtc(dt);
}

function diffDaysInclusive(startStr, endStr) {
  const s = parseDateUtc(startStr);
  const e = parseDateUtc(endStr);
  if (!s || !e) return null;
  const diff = Math.round((e.getTime() - s.getTime()) / 86400000);
  return diff + 1;
}

function formatMoney(val) {
  if (val === undefined || val === null || val === '') return '';
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return null;
  const str = Number.isInteger(num) ? String(num) : String(Number(num.toFixed(2)));
  return MONEY_REG.test(str) ? str : null;
}

function resolveIdType(raw) {
  if (!raw) return '1';
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return s;
  if (s.includes('身份证') && !s.includes('香港')) return '1';
  if (s.includes('护照')) return '2';
  if (s.includes('港澳通行')) return '4';
  if (s.includes('军官')) return '5';
  if (s.includes('回乡')) return '8';
  if (s.includes('台胞')) return '9';
  if (s.includes('香港身份证')) return '10';
  return '11';
}

export function parseTouristsInput(raw) {
  if (Array.isArray(raw)) {
    return raw.map(normalizeTouristObj);
  }
  const text = String(raw || '').trim();
  if (!text) return [];

  if (text.startsWith('[')) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('tourists JSON 格式解析失败，请使用每行 `姓名,身份证号,手机号` 格式。');
    }
    if (!Array.isArray(parsed)) {
      throw new Error('tourists 必须是数组或每行一位游客的文本。');
    }
    return parsed.map(normalizeTouristObj);
  }

  const lines = text
    .split(/\r?\n|;|；/)
    .map((l) => l.trim())
    .filter(Boolean);

  return lines.map((line) => {
    const cols = line.split(/[,，|\t]/).map((c) => c.trim());
    if (cols.length < 2 || !cols[0]) {
      throw new Error(`游客行格式不完整：「${line}」，至少需要 姓名,身份证号,手机号`);
    }
    const name = cols[0];
    const idNumber = cols[1] || '';
    let phone = cols[2] || '';
    let flag4 = cols[3] || '';
    let flag5 = cols[4] || '';

    const isChildToken = (v) =>
      v === '儿童' || v === '1' || v.toLowerCase() === 'child' || v.toLowerCase() === 'true';

    let isChild = false;
    if (isChildToken(phone)) {
      isChild = true;
      phone = '';
    } else if (isChildToken(flag4)) {
      isChild = true;
      flag4 = '';
    } else if (isChildToken(flag5)) {
      isChild = true;
      flag5 = '';
    }

    const idTypeRaw = flag4 || flag5;
    return normalizeTouristObj({
      name,
      idCard: idNumber,
      phone,
      isChild,
      idType: idTypeRaw || '1',
    });
  });
}

function normalizeTouristObj(item) {
  const idType = resolveIdType(item.idType ?? item.IDType ?? '1');
  const idNumber = normalizeIdCard(item.idCard ?? item.idNumber ?? item.IDNumber ?? '');
  const auto = idType === '1' && idNumber.length === 18 ? extractFromIdCard(idNumber) : { gender: '0', birthday: '' };
  const genderRaw = item.gender;
  let gender = auto.gender;
  if (genderRaw === '男' || genderRaw === 0 || genderRaw === '0') gender = '0';
  if (genderRaw === '女' || genderRaw === 1 || genderRaw === '1') gender = '1';

  return {
    name: String(item.name || '').trim(),
    idType,
    idNumber,
    phone: String(item.phone ?? item.mobile ?? '').trim(),
    gender,
    birthday: String(item.birthday || auto.birthday || '').trim(),
    race: String(item.race || '汉族').trim(),
    isChild: Boolean(item.isChild) ? 1 : 0,
    isSigner: item.isSigner,
  };
}

export function validateAndNormalizeInput(rawInput, pluginConfig = {}) {
  const cfg = {
    ...DEFAULT_CONFIG.defaults,
    ...(pluginConfig.defaults || {}),
  };
  const errors = [];

  const contractSpec = resolveContractType(rawInput.contractType || cfg.contractType);
  if (!contractSpec) {
    errors.push(`不支持的合同类型「${rawInput.contractType}」，支持：domestic/outbound/one_day/taiwan/study/entrust/sh_cruise/zj_one_day`);
  }

  const lineName = String(rawInput.lineName || '').trim();
  if (!lineName) {
    errors.push('缺少必填项：旅游产品/线路名称 (lineName)');
  }

  const exitDate = String(rawInput.exitDate || '').trim();
  if (!parseDateUtc(exitDate)) {
    errors.push(`出发日期 (exitDate) 格式错误：「${exitDate}」，需为 YYYY-MM-DD`);
  }

  let entryDate = String(rawInput.entryDate || '').trim();
  let days = rawInput.days !== undefined && rawInput.days !== '' ? Number(rawInput.days) : null;

  if (!entryDate && days && Number.isInteger(days) && days >= 1 && parseDateUtc(exitDate)) {
    entryDate = addDays(exitDate, days - 1);
  }
  if (!parseDateUtc(entryDate)) {
    errors.push(`缺少或无效的结束日期 (entryDate)，请提供 YYYY-MM-DD 或提供行程天数 (days)`);
  }

  if (parseDateUtc(exitDate) && parseDateUtc(entryDate)) {
    const calcDays = diffDaysInclusive(exitDate, entryDate);
    if (calcDays < 1) {
      errors.push(`结束日期 (${entryDate}) 不能早于出发日期 (${exitDate})`);
    } else if (!days) {
      days = calcDays;
    }
  }

  const nights =
    rawInput.nights !== undefined && rawInput.nights !== ''
      ? Number(rawInput.nights)
      : Math.max(0, (days || 1) - 1);

  const exitTime = String(rawInput.exitTime ?? cfg.exitTime).trim();
  const entryTime = String(rawInput.entryTime ?? cfg.entryTime).trim();
  if (!/^(?:[1-9]|1\d|2[0-4])$/.test(exitTime)) {
    errors.push(`出发时间 (exitTime) 必须为 1~24 整数，当前为「${exitTime}」`);
  }
  if (!/^(?:[1-9]|1\d|2[0-4])$/.test(entryTime)) {
    errors.push(`返回时间 (entryTime) 必须为 1~24 整数，当前为「${entryTime}」`);
  }

  const payDate = String(rawInput.payDate || todayShanghai()).trim();
  if (!parseDateUtc(payDate)) {
    errors.push(`支付时间 (payDate) 格式错误：「${payDate}」，需为 YYYY-MM-DD`);
  }

  const payWay = resolvePayWay(rawInput.payWay, cfg.payWay);
  if (!payWay) {
    errors.push(`支付方式 (payWay) 无效：「${rawInput.payWay}」，可选 0(现金)/1(转账)/4(其他)`);
  }

  let people = [];
  try {
    people = parseTouristsInput(rawInput.tourists);
  } catch (e) {
    errors.push(e.message);
  }

  if (people.length === 0) {
    errors.push('缺少游客名单 (tourists)，至少提供 1 位游客（姓名,身份证号,手机号）');
  }

  const adultCostStr = formatMoney(rawInput.adultCost);
  if (!adultCostStr) {
    errors.push(`单价 (adultCost) 格式无效：「${rawInput.adultCost}」，需为非负数字（最多两位小数）`);
  } else if (Number(adultCostStr) > 500000) {
    errors.push('单价不能超过 500000 元（平台硬限制）');
  }

  const autoTotal = adultCostStr ? Number((Number(adultCostStr) * Math.max(1, people.length)).toFixed(2)) : null;
  const totalCostStr =
    rawInput.totalCost !== undefined && rawInput.totalCost !== ''
      ? formatMoney(rawInput.totalCost)
      : formatMoney(autoTotal);

  if (!totalCostStr) {
    errors.push(`合计金额 (totalCost) 格式无效：「${rawInput.totalCost}」`);
  } else {
    if (Number(totalCostStr) > 5000000) {
      errors.push('合同总金额不能超过 5000000 元（平台硬限制）');
    }
    if (cfg.maxAutoTotalCost && Number(totalCostStr) > Number(cfg.maxAutoTotalCost)) {
      errors.push(`合同总金额 ${totalCostStr} 元超过插件安全风控上限 ${cfg.maxAutoTotalCost} 元，请在配置中调高 maxAutoTotalCost 或人工处理`);
    }
    if (adultCostStr && Number(adultCostStr) > Number(totalCostStr)) {
      errors.push(`单价 (${adultCostStr}) 不能大于合计金额 (${totalCostStr})`);
    }
  }

  let signatory = null;
  const companionTourists = [];
  if (people.length > 0) {
    signatory = people[0];
    if (!signatory.name) errors.push('游客代表姓名不能为空');
    if (!verifyMobile(signatory.phone)) {
      errors.push(`游客代表「${signatory.name || '第1人'}」手机号无效：「${signatory.phone}」`);
    }
    if (!signatory.idNumber) {
      errors.push(`游客代表「${signatory.name || '第1人'}」证件号码不能为空`);
    } else if (signatory.idType === '1' && !verifyIdCard(signatory.idNumber)) {
      errors.push(`游客代表「${signatory.name}」18位身份证校验失败：「${signatory.idNumber}」`);
    } else if (signatory.idType === '2' && !verifyPassport(signatory.idNumber)) {
      errors.push(`游客代表「${signatory.name}」护照格式错误：「${signatory.idNumber}」`);
    }

    const seenIds = new Set([`${signatory.idType}:${signatory.idNumber}`]);
    const signerPhones = new Set([signatory.phone]);

    for (let i = 1; i < people.length; i++) {
      const t = people[i];
      const idx = i + 1;
      if (!t.name) errors.push(`第 ${idx} 位游客姓名不能为空`);
      if (t.name.length > 30) errors.push(`第 ${idx} 位游客姓名「${t.name}」超过 30 字符`);

      const isSigner = t.isChild === 1 ? 0 : t.isSigner === 0 || t.isSigner === false ? 0 : 1;

      if (t.isChild === 0 && !t.idNumber) {
        errors.push(`第 ${idx} 位游客「${t.name}」证件号码不能为空`);
      } else if (t.idNumber) {
        if (t.idType === '1' && !verifyIdCard(t.idNumber)) {
          errors.push(`第 ${idx} 位游客「${t.name}」18位身份证校验失败：「${t.idNumber}」`);
        } else if (t.idType === '2' && !verifyPassport(t.idNumber)) {
          errors.push(`第 ${idx} 位游客「${t.name}」护照格式错误：「${t.idNumber}」`);
        }
        const idKey = `${t.idType}:${t.idNumber}`;
        if (seenIds.has(idKey)) {
          errors.push(`证件号码重复：第 ${idx} 位游客「${t.name}」(${t.idNumber}) 与游客代表或其他游客重复`);
        }
        seenIds.add(idKey);
      }

      if (t.isChild === 0 && !t.phone) {
        errors.push(`第 ${idx} 位游客「${t.name}」联系电话不能为空`);
      } else if (t.phone && !verifyMobile(t.phone)) {
        errors.push(`第 ${idx} 位游客「${t.name}」手机号格式错误：「${t.phone}」`);
      }

      if (isSigner === 1) {
        if (!t.phone) {
          errors.push(`多人签署下，第 ${idx} 位游客「${t.name}」必须填写独立手机号`);
        } else if (signerPhones.has(t.phone)) {
          errors.push(`多人签署下，第 ${idx} 位游客「${t.name}」的手机号 (${t.phone}) 不能与游客代表或其他签署游客重复`);
        } else {
          signerPhones.add(t.phone);
        }
      }

      companionTourists.push({
        name: t.name,
        gender: t.gender,
        age: '',
        race: t.race,
        memo: '',
        isRep: false,
        ID: {
          IDType: t.idType,
          IDNumber: t.idNumber,
        },
        phone: t.phone,
        birthday: t.birthday,
        isSigner,
        isChild: t.isChild,
      });
    }
  }

  const groupNumber =
    String(rawInput.groupNumber || '').trim() ||
    (parseDateUtc(exitDate) ? `${cfg.groupNumberPrefix}${exitDate.replace(/-/g, '')}` : '');

  const itineraryHtml = sanitizeItineraryToHtml(rawInput.itinerary || '');

  return {
    ok: errors.length === 0,
    errors,
    normalized: {
      contractSpec,
      lineName,
      productId: rawInput.productId ? String(rawInput.productId).trim() : '',
      exitDate,
      exitTime,
      entryDate,
      entryTime,
      days: days || 1,
      nights,
      groupNumber,
      adultCost: adultCostStr || '',
      totalCost: totalCostStr || '',
      payDate,
      payWay,
      payWayLabel: PAY_WAY_LABELS[payWay] || payWay,
      itineraryHtml,
      additionContent: String(rawInput.additionContent || '').trim(),
      signatory,
      companionTourists,
      totalPeople: people.length,
      isMultiSigner: companionTourists.some((t) => t.isSigner === 1),
      defaults: cfg,
    },
  };
}

export function buildContractPayload(normalized, detailData, resolvedItinerary, options = {}) {
  const {
    contractSpec,
    lineName,
    exitDate,
    exitTime,
    entryDate,
    entryTime,
    days,
    nights,
    groupNumber,
    adultCost,
    totalCost,
    payDate,
    payWay,
    additionContent,
    signatory,
    companionTourists,
    defaults,
  } = normalized;

  const mode = options.mode === 'draft' ? 'draft' : 'preview';

  const payload = {
    expId: contractSpec.expId,
    ecNumber: '',
    businessType: contractSpec.businessType,
    contractName: contractSpec.contractName,
    sourceEcNumber: '',

    creditCode: detailData.creditCode || '',
    cloudId: detailData.cloudId || '',
    companyName: detailData.companyName || '',
    companyAddress: detailData.companyAddress || '',
    companyLicense: detailData.companyLicense || '',
    companyHandlerName: detailData.companyHandlerName || '',
    companyHandlerMobile: detailData.companyHandlerMobile || '',
    companyBusinesstype: detailData.companyBusinesstype || '',
    companyBranchName: detailData.companyBranchName || '',

    localAgencyList: [],

    lineName,
    exitDate: `${exitDate} ${exitTime}:00:00`,
    entryDate: `${entryDate} ${entryTime}:00:00`,
    days: String(days),
    nights: String(nights),
    groupNumber,

    adultCost,
    childrenCost: '',
    serviceChargeUnit: '',
    totalCost,
    payDate,
    payWay,
    singleRoomDiff: '',
    payBankCard: '',
    paymentOther: '',
    paymentDescription: '',

    insuranceType: defaults.insuranceType,
    productName: defaults.insuranceProductName,

    room: {
      partnerList: [],
      additionalDescription: '',
      noBedDescription: '',
      singleSupplementDescription: '',
      touristAdditionContent: '',
    },

    leastNum: String(defaults.leastNum),
    commissionAgree: String(defaults.commissionAgree),
    commissionAgencyName: '',
    delayAgree: String(defaults.delayAgree),
    changeLineAgree: String(defaults.changeLineAgree),
    terminateContractAgree: String(defaults.terminateContractAgree),

    groupAgree: String(defaults.groupAgree),
    otherAgencyName: '',

    disputeDealWay: String(defaults.disputeDealWay),
    tribunalName: '',
    courtName: '',

    complaintProvince: detailData.complaintProvince || '',
    complaintCity: detailData.complaintCity || '',
    complaintAreaCode: detailData.complaintAreaCode || '',
    complaintEMail: detailData.complaintEMail || '',
    complaintAddress: detailData.complaintAddress || '',

    accordingContract: String(defaults.accordingContract),
    phaseOne: '',
    phaseTwo: '',
    phaseThird: '',
    additionContent,

    contractNum: '',
    holdNum: '',

    itineraryType: resolvedItinerary.itineraryType,
    dayList: resolvedItinerary.dayList,

    tourists: companionTourists,
    touristCondition: '',

    signatory: {
      isComp: '0',
      name: signatory.name,
      ID: {
        IDType: signatory.idType,
        IDNumber: signatory.idNumber,
      },
      phone: signatory.phone,
      email: '',
      mode: '',
      companyName: '',
      signingPlace:
        (detailData.signatory && detailData.signatory.signingPlace) ||
        detailData.companyAddress ||
        '',
      businessLicenseNumber: '',
      address: {
        zip: '',
        description: '',
      },
      gender: signatory.gender,
      race: signatory.race,
      birthday: signatory.birthday,
      isJoin: '1',
      loa: {
        url: '',
        fileName: '',
      },
    },

    enclosure: '',
    productId: resolvedItinerary.productId || '',
    shoppings: resolvedItinerary.shoppings || [],
    payments: resolvedItinerary.payments || [],
  };

  if (mode === 'preview') {
    payload.authType = String(defaults.authType);
    payload.needProduct = defaults.needProduct ?? 0;
  }

  return payload;
}

const DATETIME_HOUR_REG = /^\d{4}-\d{2}-\d{2} (?:[1-9]|1\d|2[0-4]):00:00$/;

/**
 * 提交前终审守卫（Pre-Submit Payload Guard）：
 * 在真正发出 POST /econtract/contract/save 前，对最终表单体做全量必填项断言，
 * 任意一项缺失或格式不符即抛出错误阻断请求，绝不向政务平台发送残缺数据。
 */
export function assertPayloadComplete(payload, { mode = 'preview' } = {}) {
  const missing = [];
  const reqStr = (val, label) => {
    if (val === undefined || val === null || String(val).trim() === '') {
      missing.push(label);
    }
  };

  if (!payload || typeof payload !== 'object') {
    throw new Error('提交前终审拦截：合同表单体为空');
  }

  // 1. 合同标识与旅行社主体（来自 detail 接口）
  reqStr(payload.expId, '模板编号(expId)');
  reqStr(payload.businessType, '合同类型(businessType)');
  reqStr(payload.contractName, '合同名称(contractName)');
  reqStr(payload.companyName, '旅行社名称(companyName)');
  reqStr(payload.companyAddress, '旅行社地址(companyAddress)');
  reqStr(payload.companyLicense, '经营许可证号(companyLicense)');
  reqStr(payload.companyBusinesstype, '经营范围(companyBusinesstype)');
  reqStr(payload.companyHandlerName, '旅行社经办人(companyHandlerName)');
  reqStr(payload.companyHandlerMobile, '经办人电话(companyHandlerMobile)');
  reqStr(payload.signatory?.signingPlace, '签订地点(signatory.signingPlace)');

  // 2. 线路、团号与日期时间
  reqStr(payload.lineName, '旅游产品名称(lineName)');
  reqStr(payload.groupNumber, '团号(groupNumber)');
  reqStr(payload.days, '行程天数(days)');
  if (!DATETIME_HOUR_REG.test(String(payload.exitDate || ''))) {
    missing.push(`出发日期时间格式错误(exitDate=${payload.exitDate || ''})`);
  }
  if (!DATETIME_HOUR_REG.test(String(payload.entryDate || ''))) {
    missing.push(`结束日期时间格式错误(entryDate=${payload.entryDate || ''})`);
  }

  // 3. 行程信息非空
  const firstSites = payload.dayList?.[0]?.siteList;
  if (!Array.isArray(payload.dayList) || payload.dayList.length === 0 || !Array.isArray(firstSites) || firstSites.length === 0) {
    missing.push('行程信息(dayList)');
  } else if (payload.itineraryType === 1 && !String(firstSites[0]?.description || '').trim()) {
    missing.push('简易行程描述(dayList[0].siteList[0].description)');
  }

  // 4. 费用与支付
  if (!MONEY_REG.test(String(payload.adultCost || ''))) {
    missing.push('单价(adultCost)');
  }
  if (!MONEY_REG.test(String(payload.totalCost || ''))) {
    missing.push('合计金额(totalCost)');
  }
  if (!DATE_REG.test(String(payload.payDate || ''))) {
    missing.push('支付时间(payDate)');
  }
  if (!['0', '1', '4'].includes(String(payload.payWay ?? ''))) {
    missing.push('支付方式(payWay)');
  }

  // 5. 游客代表与多人同行表
  reqStr(payload.signatory?.name, '游客代表姓名(signatory.name)');
  reqStr(payload.signatory?.phone, '游客代表手机(signatory.phone)');
  reqStr(payload.signatory?.ID?.IDType, '游客代表证件类型(signatory.ID.IDType)');
  reqStr(payload.signatory?.ID?.IDNumber, '游客代表证件号(signatory.ID.IDNumber)');

  if (Array.isArray(payload.tourists) && payload.tourists.length > 0) {
    payload.tourists.forEach((t, idx) => {
      const n = idx + 1;
      reqStr(t?.name, `同行游客#${n}姓名`);
      reqStr(t?.gender, `同行游客#${n}性别`);
      if (t?.isChild !== 1) {
        reqStr(t?.ID?.IDNumber, `同行游客#${n}证件号`);
        reqStr(t?.phone, `同行游客#${n}手机号`);
      }
      if (t?.isSigner === 1 && !verifyMobile(t?.phone)) {
        missing.push(`同行签署游客#${n}有效手机号`);
      }
    });
  }

  // 6. Step 3 必填约定
  reqStr(payload.insuranceType, '保险购买方式(insuranceType)');
  if (String(payload.insuranceType) === '1') {
    reqStr(payload.productName, '保险产品名称(productName)');
  }
  if (!/^\d+$/.test(String(payload.leastNum || ''))) {
    missing.push('最低成团人数(leastNum)');
  }
  if (!['1', '2'].includes(String(payload.disputeDealWay || ''))) {
    missing.push('争议解决方式(disputeDealWay)');
  }
  if (String(payload.disputeDealWay) === '2') {
    reqStr(payload.tribunalName, '仲裁委员会名称(tribunalName)');
  }
  reqStr(payload.accordingContract, '退费比例约定(accordingContract)');

  if (mode === 'preview' && !['0', '1'].includes(String(payload.authType ?? ''))) {
    missing.push('游客实名认证方式(authType)');
  }

  if (missing.length > 0) {
    throw new Error(`提交前终审拦截（表单必填项不完整，已阻止发送请求）：${missing.join('、')}`);
  }
}
