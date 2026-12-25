import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { ContractService } from './src/service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const name = 'dsh-travel-contract';
export const inject = ['tools'];

/**
 * DSH (DeepSeek Harness) Cordis 插件入口
 * 仅注册 3 个极简工具（prepare / submit / login），全部业务逻辑下沉至纯代码层（0 Token）
 */
export function apply(ctx, config = {}) {
  const service = new ContractService(config, { baseDir: __dirname });

  ctx.tools.register(
    defineTool({
      name: 'travel_contract_prepare',
      description:
        '校验旅游电子合同并生成核对单与确认令牌（不提交）。注意：旅行社主体、团号(YKHY+日期)、5/19时、当天转账、平安江泰保险、成团10人、争议第1种、性别生日均自动填充，切勿向用户追问这些项；调用后将核对单直接给用户确认，未获确认禁止调用 submit。',
      parameters: {
        lineName: {
          type: 'string',
          required: true,
          description: '旅游产品/线路名称',
        },
        exitDate: {
          type: 'string',
          required: true,
          description: '出发日期 YYYY-MM-DD',
        },
        entryDate: {
          type: 'string',
          description: '结束日期 YYYY-MM-DD（未传时按 days 自动推算）',
        },
        days: {
          type: 'number',
          description: '行程天数（未传 entryDate 时必填）',
        },
        adultCost: {
          type: 'number',
          required: true,
          description: '单价（元/人）',
        },
        tourists: {
          type: 'string',
          required: true,
          description:
            '游客名单，每行一位：`姓名,身份证号,手机号`（儿童加 `,儿童`）。第1位为游客代表；单人写1行；多人自动为同行成人勾选签署，每人须独立手机号。',
        },
        itineraryFile: {
          type: 'string',
          description:
            'Word(.docx)或文本行程文件的本地路径；用户上传/提供行程文件时直接传此路径，插件 0 Token 原样读取全文，无需模型复述或二次提取',
        },
        itinerary: {
          type: 'string',
          description:
            '行程原文（用户直接粘贴 Word/文字行程时原封不动复制进来，严禁二次提炼、删减或改写；若传了 itineraryFile 则无需传此项；均不传则自动匹配平台产品库）',
        },
        contractType: {
          type: 'string',
          description:
            '合同类型，默认 domestic（可选 domestic/outbound/one_day/taiwan/study/entrust 或中文名）',
        },
        totalCost: {
          type: 'number',
          description: '合计金额（不填自动按 单价×总人数 计算）',
        },
        groupNumber: {
          type: 'string',
          description: '团号（不填自动按 YKHY+出发年月日 生成）',
        },
        payWay: {
          type: 'string',
          description: '支付方式：0现金 / 1转账（默认）/ 4其他',
        },
        additionContent: {
          type: 'string',
          description: '补充约定条款（选填）',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args) {
        try {
          return await service.prepare(args);
        } catch (err) {
          return `❌ 准备合同失败：${err?.message || String(err)}`;
        }
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'travel_contract_submit',
      description:
        '仅在用户明确确认核对单后调用：凭 confirmToken 直发 HTTP 保存合同，默认自动注入 Cookie 免登弹出预览发签窗口并返回合同号。收到结果后直接简洁回复即可。',
      parameters: {
        confirmToken: {
          type: 'string',
          required: true,
          description: 'travel_contract_prepare 返回的一次性确认令牌',
        },
        mode: {
          type: 'string',
          description: 'preview（默认，生成待签预览并自动免登弹开预览页）或 draft（仅存草稿箱）',
        },
        openPreview: {
          type: 'boolean',
          description: '是否自动注入 Cookie 免登弹出预览窗口（preview 模式默认 true）',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args) {
        try {
          return await service.submit(args);
        } catch (err) {
          return `❌ 提交合同失败：${err?.message || String(err)}`;
        }
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'travel_contract_login',
      description:
        '弹出本地 Edge/Chrome 登录窗口让用户登录全国旅行社管理系统，登录完成后自动捕获电子合同 Cookie 并关闭窗口。',
      parameters: {
        timeoutSec: {
          type: 'number',
          description: '等待用户登录超时时间（秒），默认 180',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args) {
        try {
          return await service.login(args);
        } catch (err) {
          return `❌ 登录失败：${err?.message || String(err)}`;
        }
      },
    }),
  );
}
