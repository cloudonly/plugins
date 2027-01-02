# magpie-wps-comate

WPS Comate 模型接入插件（**Magpie** / OpenCode provider 插件，社区自维护增强版）。

## 特性

- **模型接入**：走 WPS Comate 官方 llmproxy 接口，自动拉取当前账号可用的模型列表。
- **两种登录方式**
  1. **独立浏览器登录（默认推荐）**：自动启动一个**全新临时 profile 的 Edge/Chrome 独立窗口**（不占用、不污染你的默认浏览器），扫码或账号登录后自动通过 CDP 读取 `wps_sid` 并校验，成功后自动关闭该窗口并清理临时目录。也兼容「登录取消 / 超时 / 中途关窗」。
  2. **手动输入 `wps_sid`**：粘贴裸 sid 或 `wps_sid=…` 或整段 Cookie 均可。
- **真实积分余额显示**：
  - 支持企业/会员席位积分（`token-usage` 的 `credits.seat` / `periods`）；
  - 支持**个人/试用积分池**（`billing/v3/compose/credits/entity/quota` 的 `trial` 池），不再把席位 `-1` 误显示成 `-1 credits`（`-1` 代表不限额时显示「不限额」）；
  - 自动显示账号昵称、保留两位小数金额，余额有效时向宿主报告 `signIn: 'renewed'` 避免误标掉线。
- **喜鹊原生每日签到（`auth.checkin`）**：
  - 使用喜鹊标准签到钩子，因此自动获得喜鹊原生的 **「自动签到」开关、「立即签到」按钮、签到结果提示与连续签到状态**，按北京自然日调度（`until` 设为次日北京时间 00:05），失败后交由喜鹊自动重试；
  - 幂等安全：始终以服务端实时任务 `status` 为准，`received` 绝不重复 POST；`finished` 领取后强制回读确认 `received` 才报告成功；奖励 `+100` 直接计入 `trial` 积分池（30 天有效）。

## 安装

在 Magpie 里通过仓库地址添加（推荐在插件页添加，或命令行）：

```bash
magpie plugin add github:pandaman0759/magpie-wps-comate
# 或锁定指定标签版本：
magpie plugin add github:pandaman0759/magpie-wps-comate#v0.1.0
```

如果之前装了旧版 `github:Sn1derhere/opencode-wps-comate-auth`，两者 provider id 都是 `wps-comate`，请只保留其中一个（避免两个插件争同一个 provider），登录凭据按 `wps-comate` 存储在喜鹊中会自动继承。

## 使用说明

- **登录**：在喜鹊「供应商 / 账号」里找到 `WPS Comate` → 登录 → 选「独立浏览器登录…」，在弹出的独立窗口里完成 WPS 登录即可。
- **每日签到**：在喜鹊「用量」页找到 `WPS Comate` 卡片，打开 **「自动签到」** 开关即可每天自动领取 +100 额度；也可随时点 **「立即签到」** 手动触发（当天已领过会返回「今日已签到」，不会重复领取）。

## 开发与发布

```bash
npm test          # 运行 node --test 单元测试
```

发布新版本（仓库版本与 git tag / GitHub Release 保持一致）：

1. 修改 `package.json` 中的 `version`；
2. 提交并推送 `main`；
3. 打标签 `git tag vX.Y.Z` 并推送 `git push origin vX.Y.Z`，创建 GitHub Release。

本仓库已带 GitHub topic `magpie-plugin`，符合喜鹊社区插件市场自动索引规则（参考 `magpie-community/plugins` 官方说明：自己的公开仓库打上 `magpie-plugin` topic 即可，无需提交收录 PR）。

## 致谢

- 基础对话协议与 `wps_sid` 处理参考自开源插件 [`Sn1derhere/opencode-wps-comate-auth`](https://github.com/Sn1derhere/opencode-wps-comate-auth)；本仓库在此基础上重写了额度读取（补全积分池）、原生签到与独立浏览器登录，独立维护。
