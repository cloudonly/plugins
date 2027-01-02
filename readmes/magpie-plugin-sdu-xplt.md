# magpie-plugin-sdu-xplt

[![npm](https://img.shields.io/npm/v/magpie-plugin-sdu-xplt.svg)](https://www.npmjs.com/package/magpie-plugin-sdu-xplt)
[![GitHub](https://img.shields.io/badge/GitHub-ame--code%2Fmagpie--plugin--sdu--xplt-181717?logo=github)](https://github.com/ame-code/magpie-plugin-sdu-xplt)

山东大学智创模型广场（`https://xplt.sdu.edu.cn:4000`）的 magpie 插件。支持 API Key 登录、自动获取模型与价格、**100 元/月免费额度**账本、GUI 手动校准，以及限流自动重试。

## 功能

- 自动读取 `/v1/models`、`/model/info`、`/model_group/info`，启动时即缓存模型与价格，无需手动点击“获取模型”
- 显示并扣减 100 元免费额度；额度窗口带 `free: true` 与 `resetsAt`，供 magpie 的免费额度/到期路由策略识别
- 专属 **智创额度（SDU Quota）** 页面，直接填写当前剩余额度（最高优先级）
- 按响应 `usage` 与输入/输出/缓存价格扣减；流式 Chat 自动请求 `include_usage`
- 429 自动等待重试与本地滑动窗口限速（30 RPM / 300K TPM）
- 每月 1 日（北京时间）自动重置；状态按 Key 哈希保存，不保存明文 Key

## 安装与登录

```sh
magpie plugin add magpie-plugin-sdu-xplt
magpie plugin login sdu-xplt
```

登录时选择“山东大学智创模型广场 API Key”，填写 API Key，可选填写当前剩余额度（元；首次留空按 100 元计）。也可以在 **Plugins → Discover** 搜索安装。

验证：

```sh
magpie providers
magpie quota
```

Agent 中使用 `sdu-xplt/<模型 id>`，例如 `sdu-xplt/Ali-dashscope/Qwen3.5-Flash`。

## 自定义剩余额度（GUI 优先）

打开 **Plugins → 智创额度（SDU Quota）**，填写“当前剩余额度（元）”并保存。该值会作为最高优先级的剩余额度，后续请求从它继续扣减；每月 1 日自动重置，上月手动值不跨月沿用。

CLI/重新登录校准作为备选：

```sh
magpie plugin login sdu-xplt --account sdu-xplt
# 选择 2（校准已有账号的剩余额度），API Key 留空，填写剩余元数
```

## 额度与计费

- 额度单位为 **元**，默认每月 100 元；月重置时间为 `Asia/Shanghai` 每月 1 日 00:00。
- 请求花费按响应 `usage` 与每百万 token 单价计算，支持输入、输出、缓存读取、缓存写入；缓存价缺失时按输入价估算，完全缺价时不扣费。
- `auth.usage` 返回 `free: true`、`resetsAt`、`balance`、`unit: "元"` 和“免费额度”计划名；magpie 的“免费额度先到期先用 / 免费优先 / 到期前用完 / 到期前逐个用完”等路由策略可据此工作。
- 状态保存在 magpie 配置目录的 `sdu-xplt-quota.json`，按 API Key 的 SHA-256 隔离，不保存明文 Key。
- `magpie quota --json` 中请读取 `windows[].balance`、`balanceText` 与 `free`。

## 配置项

Provider 设置中可切换：

- **自动读取服务端预算（/key/info）**（`useServerQuota`，默认开启）
- **用公开价目表补全模型价格**（`usePublicPrices`，默认开启）

高级选项通过 JSON 设置：

```sh
magpie plugin options magpie-plugin-sdu-xplt '{
  "monthlyQuota": 100,
  "priceOverrides": {
    "模型id": { "input": 1.5, "output": 6, "cacheRead": 0.3, "cacheWrite": 1.8 }
  }
}'
```

- `monthlyQuota`：新账号默认额度（元）
- `priceOverrides`：每百万 token 覆盖价格
- `remainingQuota` / `remainingQuotaAt`：GUI 页面写入的手动剩余额度与时间戳
- `baseUrl`：仅测试/镜像使用，默认 `https://xplt.sdu.edu.cn:4000`

## 限流策略

- 本地滑动窗口：每账号 30 RPM、300,000 TPM，单次主动等待最多 3 秒
- 429 自动重试：最多 3 次，单次最多 5 秒，总等待上限 10 秒；支持 `Retry-After` 等响应头
- 重试耗尽时返回结构化中文错误（`sdu_xplt_rate_limited`），不把原始 429 直接交给 Agent

## 常见问题

### 为什么无法自动查询余额和重置时间？

学校 Key 被限制为只能调用 `llm_api_routes`，`/key/info`、`/user/info`、`/spend/logs` 等预算/用量端点均返回 403。因此在现有 Key 与公开 API 下，只能使用本地 100 元账本 + GUI 手动校准 + 每月 1 日重置。若学校以后放行 `/key/info` 并返回 `max_budget` / `budget_reset_at`，插件会自动读取服务端预算（GUI 手动值仍优先）。详见 [API 调研记录](docs/API_RESEARCH.md)。

### 路由页为什么显示“用量未知”？

请确认路由组使用的是插件供应商 `sdu-xplt/...`，而不是之前手动添加的自定义供应商 `sdu/...`（后者没有额度来源）。可运行：

```sh
magpie group set group models=sdu-xplt/Ali-dashscope/DeepSeek-V4.1-Flash-1214,...
magpie provider off sdu
```

### 为什么模型选择器只显示前 24 个模型？

这是 magpie 对新模型的默认展示上限。插件已自动获取全部 28 个模型，其余模型可用完整 ID `sdu-xplt/<模型 id>` 调用，或在 Provider 编辑器中勾选。

## 已知限制

- 自动余额查询不可用（当前 Key 的 403 限制），本地账本为估算值
- 若客户端在收到最终 usage 块前中止流，本次请求可能无法扣减
- GUI 手动值按插件保存，对同一插件的所有账号生效

## 开发与发布

- [API 调研与验证记录](docs/API_RESEARCH.md)
- [开发、测试与真实宿主验证](docs/DEVELOPMENT.md)
- [发布到 npm / magpie 发现与自动发版](docs/PUBLISHING.md)

## License

MIT
