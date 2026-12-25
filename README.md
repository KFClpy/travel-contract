# travel-contract (`dsh-travel-contract`)

面向 **DeepSeek Harness (DSH)** 的全国旅游监管服务平台（`lxs.mr.mct.gov.cn` / `econtract.mr.mct.gov.cn`）**纯 HTTP 直发**电子合同插件 + 配套 Skill。

---

## 一、复制提示词给 DSH，一键安装 / 更新最新版（最简便）

**直接复制下面整段话粘贴到你的 DeepSeek Harness (DSH) 对话框发送**，DSH 会自动拉取本仓库最新版，把**插件**挂载到正确的 Profile 并把 **Skill** 安装到 `%USERPROFILE%\.dsh\skills\travel-contract\SKILL.md`（无需本机装 Git）：

```text
帮我从 GitHub 仓库 https://github.com/KFClpy/travel-contract 安装（或更新到最新版）旅游电子合同插件和配套 Skill 到本机 DeepSeek Harness (DSH) 的正确目录下：
1. 将仓库最新 main 分支下载/更新到 `%USERPROFILE%\.dsh\local-plugins\dsh-travel-contract`（如本机无 git，用 PowerShell 下载 `https://github.com/KFClpy/travel-contract/archive/refs/heads/main.zip` 解压覆盖，保留已有的 `data/` 目录不要覆盖）。
2. 在该目录运行 `powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1`，自动完成 DSH `desktop` Profile 插件挂载，并将 `skills\travel-contract\SKILL.md` 安装到 `%USERPROFILE%\.dsh\skills\travel-contract\SKILL.md`。
3. 使用 DSH 自带的 Node 运行 `.\test\plugin.test.mjs` 验证通过后，提醒我从系统托盘彻底退出并重新打开 DeepSeek Harness 生效。
```

> 安装完成后，从 **Windows 右下角系统托盘** 右键退出 **DeepSeek Harness** 再重新打开即可使用；以后有新版本时，再次复制上面同一段提示词给 DSH 即可无损更新（保留本地登录态与审计日志）。

---

## 二、核心特性

- **极低 Token 消耗**：不走慢速视觉/前端点击，只注册 3 个极简工具（`travel_contract_prepare` / `travel_contract_submit` / `travel_contract_login`）+ 按需加载 Skill（平时 0 Token），单份合同全程仅约 **600~1000 Token**。
- **DSH 全局共享浏览器，一次登录全程免重登**：
  - 登录、预览以及其他所有 DSH 插件/Skill 统一共用 `~/.dsh/shared-browser`（默认 CDP 端口 `9229`，状态记录于 `~/.dsh/shared-browser/cdp.json`），彻底告别多 Profile 互踢与二次登录；
  - 首次使用或 Cookie 过期（`errorCode = 4000`）时，先静默从运行中的 DSH 共享浏览器（及系统 `9222` 调试口，如有）同步最新 Cookie，主站仍在线时自动 SSO 续期；仅在彻底掉线时在共享浏览器打开登录页，登录后常驻复用；
  - 提交合同后默认直接在同一个 DSH 共享浏览器打开预览/发签页并置顶（`autoOpenPreview: true`），无需点击系统默认浏览器二次登录（注意：全国旅行社管理系统为单点登录，请勿在普通浏览器重复登录同账号以免互踢）。
- **全量前置校验 + 提交前终审守卫**：
  - 18 位身份证国标校验码验证 + 自动推导性别/出生日期；
  - 单人签约自动保持同行游客表为空；**多人整组签约**自动为同行成人勾选签署（`isSigner=1`），儿童自动不勾，并前置校验每位签署人独立手机号防重复；
  - 行程原文直接原样透传（严禁模型二次提炼删减），**支持直接传 Word（`.docx`）文件路径 `itineraryFile` 由插件 0 Token 原生解析为带文字样式与合并单元格表格的干净 HTML**，并自动清洗防平台 WAF 405；未传行程时自动匹配账号已有产品库；
  - 发往 `/econtract/contract/save` 前最后一道 `assertPayloadComplete` 硬拦截，缺任何必填项直接阻止提交。
- **纯相对路径，跨 Windows 机器即装即用**：零第三方依赖，零写死盘符/用户名路径。

---

## 三、在 DSH 中的使用示例

### 1. 单人签约
> 帮我签一份国内游合同：2026-12-28 出发，6天，云南双飞6日游，单价 3800，游客：张伟 11010119900101001X 13800138000，行程：第一天昆明，第二天大理，第三天丽江...

### 2. 多人整组签约（自动勾选同行成人签署）
> 签国内游合同，线路“北京纯玩4日游”，2026-12-20 出发 4天，单价 2600。游客名单：
> 张伟 11010119900101001X 13800138000
> 李敏 110101199205180025 13900139000
> 张小明 110101201806010031 儿童

### 3. 仅存草稿 / 手动重新登录
- 在消息里加上“**先存草稿**”，确认后将以 `mode: "draft"` 仅保存至草稿箱；
- 如需手动切换账号，直接对 DSH 说：“**调用 travel_contract_login 重新登录合同平台**”。

---

## 四、默认业务配置与自定义

插件已内置以下 0 Token 自动填充规则（均可在 [cordis.patch.yml](./cordis.patch.yml) 中按不同旅行社需求修改）：

| 配置项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `defaults.contractType` | `domestic` | 默认合同类型（支持 `domestic`/`outbound`/`one_day`/`taiwan`/`study`/`entrust`/`sh_cruise`/`zj_one_day`） |
| `defaults.groupNumberPrefix` | `YKHY` | 团号前缀，自动拼接出发年月日（如 `YKHY20261216`） |
| `defaults.exitTime` / `entryTime` | `"5"` / `"19"` | 默认出发/返回整点小时 |
| `defaults.payWay` | `"1"` | 默认支付方式（`0`现金 / `1`转账 / `4`其他），支付时间自动取签约当天 |
| `defaults.insuranceProductName` | `平安江泰` | 默认委托旅行社购买的意外险名称 |
| `defaults.leastNum` | `"10"` | 默认最低成团人数 |
| `defaults.disputeDealWay` | `"1"` | 默认争议解决方式（`1`依法向人民法院起诉） |
| `autoLoginOnExpire` | `true` | Cookie 缺失/过期时自动弹框登录 |
| `autoOpenPreview` | `true` | 提交预览合同后自动注入 Cookie 免登弹开预览/发签页 |

---

## 五、手动命令行安装与测试（可选）

如果习惯手动安装，克隆或下载解压后在仓库根目录运行：

```powershell
# 一键挂载插件 + 安装 Skill
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1

# 运行单元测试（使用 DSH 自带的 Node 24）
& "$env:USERPROFILE\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" --test .\test\plugin.test.mjs

# 单独测试弹窗登录抓 Cookie
& "$env:USERPROFILE\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" .\scripts\login.mjs
```

---

## 六、隐私与安全说明

- `./data/` 目录已在 `.gitignore` 中排除，登录 Cookie（`session.json`）、本地浏览器配置与审计日志（`audit.jsonl`）**仅存于本机，绝不会进入大模型上下文，也请勿提交到代码仓库**。
