/**
 * 全国旅游监管服务平台电子合同（econtract.mr.mct.gov.cn）常量与默认配置
 */

export const CONTRACT_TYPES = {
  domestic: {
    key: 'domestic',
    expId: 'GF-2014-2401',
    businessType: '1',
    viewId: '1',
    contractName: '全国版境内旅游合同',
    aliases: ['domestic', '国内游', '国内游示范合同', '境内游', '全国版境内旅游合同', 'GF-2014-2401'],
  },
  outbound: {
    key: 'outbound',
    expId: 'GF-2014-2402',
    businessType: '3',
    viewId: '2',
    contractName: '全国版出境旅游合同',
    aliases: ['outbound', '出境游', '出境游示范合同', '全国版出境旅游合同', 'GF-2014-2402'],
  },
  taiwan: {
    key: 'taiwan',
    expId: 'GF-2014-2403',
    businessType: '6',
    viewId: '3',
    contractName: '大陆居民赴台湾地区旅游合同',
    aliases: ['taiwan', '赴台游', '赴台游示范合同', '台湾游', 'GF-2014-2403'],
  },
  one_day: {
    key: 'one_day',
    expId: 'GF-2014-2404',
    businessType: '4',
    viewId: '4',
    contractName: '全国版国内一日游合同',
    aliases: ['one_day', 'oneday', '一日游', '一日游旅游合同', '国内一日游', 'GF-2014-2404'],
  },
  study: {
    key: 'study',
    expId: 'GF-2026-2619',
    businessType: '9',
    viewId: '35',
    contractName: '研学旅游合同',
    aliases: ['study', '研学', '研学游', '研学旅游合同', 'GF-2026-2619'],
  },
  entrust: {
    key: 'entrust',
    expId: 'EL84XGL8ZI126',
    businessType: '5',
    viewId: '21',
    contractName: '代订代办委托合同',
    aliases: ['entrust', '代订', '代办', '委托合同', '代订代办委托合同', 'EL84XGL8ZI126'],
  },
  sh_cruise: {
    key: 'sh_cruise',
    expId: 'EL335TQZTJ94',
    businessType: '8',
    viewId: '6',
    contractName: '上海邮轮游合同',
    aliases: ['sh_cruise', '邮轮', '上海邮轮游合同', 'EL335TQZTJ94'],
  },
  zj_one_day: {
    key: 'zj_one_day',
    expId: 'EL84XGL8ZI1OO',
    businessType: '4',
    viewId: '34',
    contractName: '浙江省一日游合同',
    aliases: ['zj_one_day', '浙江一日游', '浙江省一日游合同', 'EL84XGL8ZI1OO'],
  },
};

export const PAY_WAY_LABELS = {
  '0': '现金',
  '1': '转账',
  '4': '其他',
};

export const CARD_TYPES = {
  '1': '身份证',
  '2': '护照',
  '4': '港澳通行证',
  '5': '军官证',
  '8': '港澳居民来往内地通行证(回乡证)',
  '9': '台湾居民来往大陆通行证(台胞证)',
  '10': '香港身份证',
  '11': '其他',
};

export const DEFAULT_CONFIG = {
  baseUrl: 'https://econtract.mr.mct.gov.cn',
  sessionFile: './data/session.json',
  auditFile: './data/audit.jsonl',
  sharedBrowserDir: '~/.dsh/shared-browser',
  sharedBrowserCdpFile: '~/.dsh/shared-browser/cdp.json',
  sharedBrowserPort: 9229,
  defaults: {
    contractType: 'domestic',
    groupNumberPrefix: 'YKHY',
    exitTime: '5',
    entryTime: '19',
    payWay: '1',
    insuranceType: '1',
    insuranceProductName: '平安江泰',
    leastNum: '10',
    commissionAgree: '1',
    delayAgree: '1',
    changeLineAgree: '1',
    terminateContractAgree: '1',
    groupAgree: '1',
    disputeDealWay: '1',
    accordingContract: '1',
    authType: '0',
    needProduct: 0,
    maxAutoTotalCost: 500000,
  },
};

export function resolveContractType(input) {
  const raw = String(input || 'domestic').trim();
  const lower = raw.toLowerCase();
  for (const spec of Object.values(CONTRACT_TYPES)) {
    if (
      spec.key === lower ||
      spec.expId.toLowerCase() === lower ||
      spec.aliases.some((a) => a.toLowerCase() === lower)
    ) {
      return spec;
    }
  }
  return null;
}

export function resolvePayWay(input, fallback = '1') {
  if (input === undefined || input === null || String(input).trim() === '') {
    return String(fallback);
  }
  const s = String(input).trim();
  if (s === '0' || s === '现金') return '0';
  if (s === '1' || s === '转账') return '1';
  if (s === '4' || s === '其他') return '4';
  return null;
}
