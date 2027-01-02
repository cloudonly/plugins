# 悦通 AI · Magpie Provider 插件

将 [悦通 AI / YueTongAPI](https://yuetongapi.com/?ref=477fca456ef47801) 以 OpenAI 兼容反代 provider 形式接入 [Magpie](https://github.com/yetone/magpie)。本插件只做协议转发、凭据导入与错误归一，不记录、不持久化用户消息内容，源码与文档均不含任何真实 API key。

## 已核实的站点事实

证据基线：`2027-01-02` 对 `https://xlcdriedqjvf.sealoshzh.site` 的活体实测，以及官网 SPA `https://yuetongapi.com/#docs/codex-desktop` 与 `https://yuetongapi.com/api/me` 的官方实证（截至同日）。

### 官方来源实证（`yuetongapi.com`）

- `GET https://yuetongapi.com/api/me` 实测返回 `base = https://xlcdriedqjvf.sealoshzh.site`、`model = gpt-6.3-astra`、`siteOrigin = https://yuetongapi.com`；官网界面与 API 网关分属两个来源，插件所对接的 API base 即 `xlcdriedqjvf.sealoshzh.site`（末尾加一次 `/v1`）。
- 官网 `#docs/codex-desktop`（同一 SPA 还含 `#docs/codex-cli`）说明：登录后先在站内「API 接入」创建并保存密钥，重新创建会让旧密钥失效；Codex Desktop 写入 `~/.codex/auth.json`（`{"OPENAI_API_KEY":"YOUR_YUETONGAI_API_KEY"}`）与 `config.toml`（`model_provider = "custom"`、`wire_api = "responses"`、`requires_openai_auth = true`、`base_url` 末尾只加一次 `/v1`，客户端会追加 `/responses`）；401/403 核对密钥有效性，404 检查 Responses 支持与 `/v1` 是否重复。
- 站内「快速接入」的 Cherry Studio（OpenAI 兼容服务，最终路径只有一个 `/v1`）与 Python OpenAI SDK 示例也使用同一个 base。
- 官网「额度规则」原文要点：首次用符合条件的邮箱登录可领一张 `$100` 额度卡；好友通过邀请链接首次绑定邀请关系，双方各得一张；每张卡自发放起有效一个自然月、独立到期，仅适用于本站 API，不可兑现；自定义域名邮箱每域名最多注册 3 个账号，达到上限后新邮箱收不到验证码（已注册账号仍可登录）；Outlook 系列不参与赠送；好友之间可互相邀请，每个账号只能绑定一次邀请人，不能邀请自己或更换邀请人，首登奖励不重复发放。

| 项 | 实测结果 |
|---|---|
| 网关 | Envoy + new-api 上游；`/healthz` → `200 {"status":"ok"}`（公开） |
| 模型目录 | `GET /v1/models` 公开，返回 **7 个 `gpt-6.*` 文本模型**；无效 key 也返回 200，不能用于登录校验 |
| Chat | `POST /v1/chat/completions` 需要 Bearer / `x-api-key`；返回 `chat.completion` 或 `text/event-stream`，原生 `tool_calls`，usage 含 `reasoning_tokens` |
| Responses | `POST /v1/responses` 需要凭据；返回 OpenAI `response` 对象或命名 SSE 事件（官网 Codex 指南使用 `wire_api = "responses"`；`/api/me` 默认模型 `gpt-6.3-astra`） |
| 额度/用量 | 反代网关无 API key 额度端点；官网 `POST https://yuetongapi.com/api/me` 需会话 Cookie（可选绑定，见下）。静态 key 不声明 `refresh` |
| 未知模型 | 上游对未知 model **静默回退 `gpt-6-sol`**，插件在转发前以本地模型门禁拦截并返回 `404 model_unavailable` |

上述官方内容仅作站点协议与来源佐证；本插件的凭据来自站内自己创建的 key 或社区公益帖公开 key，与官网账户体系并不共享账号数据。以官网页面与 `/api/me` 当前返回为准，若站点变更请以实时页面为准。

## 模型目录

公开 `/v1/models` 实测的 7 个模型，全部为纯文本、支持推理与原生工具调用（`reasoning: true`、`toolcall: true`、`input/output: text only`）：

- `gpt-6.3-astra`
- `gpt-6.2-sol`
- `gpt-6.1-terra`
- `gpt-6.1-sol`
- `gpt-6-luna`
- `gpt-6-sol`
- `gpt-6-astra`

静态兜底从未登录 `config()` 提供，登录态由 `provider.models()` 以成功 TTL 10min / 失败 30s / inflight 去重写实（按凭据哈希隔离），失败自动回退静态目录。上游 `/v1/models` 未报 `context` / `output` 上限，插件不臆造 `limit` 字段。

## 安装

在 Magpie 中按 GitHub spec 安装（以实际发布 tag / commit 为准）：

```bash
magpie plugin add github:nircikt/magpie-yuetongapi#<tag-or-sha>
magpie provider on yuetongapi
magpie provider test yuetongapi
```

`magpie provider on` 必做：新增/替换 spec 会把 provider 置 off，否则请求全 404。查看状态用 `magpie providers` 与 `magpie provider yuetongapi`（没有 `provider list` 子命令）。

本地源码验收：

```bash
node --test tests/*.test.mjs
node scripts/check.mjs
```

## 登录与免费 key 来源

提供两种登录方式，凭据以 `{type:"api", key}` 顶层形状保存，绝不写入日志或 metadata 明文：

1. **粘贴 悦通 AI Key（可选填官网 Cookie 显示额度）**：在官网登录后「API 接入」创建自己的 `sk-` key，直接粘贴；同一表单的「官网 Cookie」可留空。用零计费 `POST /v1/chat/completions` 空 JSON 体校验（有效 key → `400 invalid_request`，无效 key → `401`），不会产生 token 消耗。
2. **一键导入社区公开公益 Key（NodeLoc）**：从社区帖子 <https://www.nodeloc.com/t/125727> 读取当前公开的 `sk-` key。插件会先核对帖子仍指向 `xlcdriedqjvf.sealoshzh.site`，再做零计费校验；不匹配或找不到即失败，不写入错误凭据。该 key **来自社区公开帖子、可能随时轮换或撤帖**，轮换后重新点击该项即可；源码不硬编码任何 key。

`authorize()` 秒回，读帖与校验全在 `callback()`；`refresh()` 不声明（静态 key 无续期端点）；`usage()` 已声明，额度来自官网会话 Cookie（见下）。

## 额度显示

Magpie 密钥卡片上的「可用额度」由插件的 `auth.usage()` 驱动：

- **未绑定官网 Cookie**：显示「未绑定官网 Cookie（粘贴 Key 时可填，显示额度卡）」，不报假数字、不判登录失效，对话照常可用。
- **已绑定官网 Cookie**（手动粘贴 Key 时填写完整 `Cookie` 头，来自 `yuetongapi.com` 浏览器 F12 › Application › Cookies）：向 `POST https://yuetongapi.com/api/me` 读取 `cards`（有效额度卡总额与最早到期日）与 `usage`（近 7 日消费 `$` 与 tokens），成功缓存 60s、失败缓存 5s。
- Cookie 过期或失效只提示「官网 Cookie 已失效，请重新粘贴」，返回 `signIn: "kept"`，不会作废仍有效的 API key。

## 协议与转发行为

- `api.npm` 为 `@ai-sdk/openai-compatible`，转发 `/v1/chat/completions` 与 `/v1/responses`，保留 `content-type` / `accept` / `openai-beta` / `x-request-id` 等白名单头，覆写 `Authorization: Bearer <token>`，清理调用方凭据与 `content-length` / `content-encoding`。
- 流式按**响应** `content-type` 分路：`text/event-stream` 做首事件错误握手（含 `choices: []` 错误信封、`response.failed` / `*.error`，转真实 HTTP 状态码）后透明透传；非流式读 body 解析 `new-api` 错误信封，`200` 正文里的错误同样归一为真实状态码。重包时删除压缩与长度头。
- `POST` 生成请求绝不自动重试；仅幂等 `GET` 在连接层异常时重试一次。429 恒带 `Retry-After`。上游 `503 ChatGPT Service Unavailable` 走 **503 快速失败熔断**：按上游 `Retry-After`（缺失兜底 60s）冷却，窗口内新请求直接返回 `503 upstream_busy` + `kept`，不再排队/转发；上游恢复（2xx）后自动解除。
- 按凭据哈希做并发闸（默认 8），`acquire` 成功后才 arm TTFB 计时；TTFB / 正文 / 流空闲超时统一 `504 upstream_stalled`，取消统一非阻塞退出（`499 kept`）；已取消请求短路 `499` 且零上游调用。
- 错误码分层见 [ERROR-CODES.md](ERROR-CODES.md)。

## 已知限制

- 仅文本模态；未证实图像理解、音频、视频、嵌入、重排、生图等其他端点，不支持也不宣称。
- 社区公开公益 key 由第三方维护，可用性、额度与轮换不受本插件控制；请优先使用自己在官网创建的 key。
- 额度卡与近 7 日消费来自官网 Cookie 会话；仅凭 API key 无法从反代网关查询余额，未绑定 Cookie 时卡片显示提示而非数字。
- `POST` 计费生成超时/取消后不自动重发，避免重复扣费；503 熔断只做快速失败，同样不重发。
- 商业使用与稳定性以站点官方条款为准；本插件按 MIT 许可提供，不做可用性保证。

## 更新与发布

发布通道为自有 GitHub 仓库（topic `magpie-plugin`）；`package.json` 的 `magpie.name` 与 provider id `yuetongapi` 一致，id 一旦上线不再变更（凭据按 id 存储）。版本记录见 [CHANGELOG.md](CHANGELOG.md)。
