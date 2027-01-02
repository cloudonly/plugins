# 腾讯 Marvis TENCENT · magpie 供应商插件

**把腾讯 Marvis（应用宝 AI 助手）背后的 DeepSeek V4.1 Flash、DeepSeek V4 Flash、混元 Hy4 和 Qwen3 接进 [magpie](https://usemagpie.ai) / OpenCode —— 不用 API key，用 QQ 或微信登录。**

```
3 个模型    2027-01-02 实测全量 41 个槽位只剩这 3 个：auto + qwen-memory-compression-int8 + observation-compress-model
1M 上下文   按 1M 声明（仅 main-auto 实测过 19 万 tokens）
1000 万/天  一个号的计费 token；缓存免费、输入输出五折 ≈ 实际 2000 万–5000 万
免 API key  QQ / 微信授权即用，登录态存在 ~/.config/magpie/plugin-auth.json
```

> 非官方插件。Marvis 是腾讯的产品，这里只是把它自己的模型网关接到 magpie 上，与腾讯无关。

## 功能

- **免 key 登录** —— QQ / 微信 扫码授权，也能直接从本机 Marvis 客户端导入
- **卡片写真实模型名** —— 显示的就是上游实际服务的模型，不用猜槽位名
- **思考三挡** —— `reasoning_effort` 支持 low / high / max，`reasoning_content` 原样透出
- **工具调用 + 识图** —— 2027-01-01 20:10 起上游 `/v1/chat/completions` 对本地直连一律 4100406（官方客户端 agent.run 已迁云端长连接），插件改打同网关 `/v1/messages`：`system` / `tools` / 流式原样透传，`tools` 原生可用；除内部槽位外的后端已下线（500 `5104002`），插件自动依次换 `main-auto` → `qwen-memory-compression-int8` → `observation-compress-model` 重发（显式槽位 10 分钟内记住死槽，直接走活槽）。旧的 403 文本桥接仅在旧通道兜底里保留
- **system 提示词可用** —— `/v1/messages` 接受自定义 system 与 `developer` 角色（出网前归一为 system），不再需要官方 Marvis 模板前缀
- **额度条准确** —— 读 `/v3/marvis_get_wallet` 的四个字段，空号就显示空
- **多账号** —— 每个账号独立额度与冷却，额度耗尽按路由策略切号
- **可换上游** —— `MARVIS_UPSTREAM_BASE_URL` 可指向本机网关或中转

## 模型

**2027-01-02 逐槽位实测（`/v1/messages`，41 个候选）只剩这 3 个槽位返回 200**，模型表已按此清理：

| 模型 | 槽位 | 上下文 | 推理 | 工具 | 识图 | 实测备注 |
|---|---|---|---|---|---|---|
| `auto` | `main-auto` | 1M | ✓ | ✓ | ✓ | 多数 prompt 落 L2 `qwen-finetune-Dpo-router-1112`；少数（`ls看下` / `debug this stack trace` / 图片）落已下线的 L1 `deepseek-v4.1-flash-router`（500 `5104002`），插件自动换 `qwen-memory-compression-int8` 重发 |
| `qwen-memory-compression-int8` | 同名 | 1M | ✗ | ✓ | ✓ | 最稳：纯文本回复、工具调用 3/3、识图可用、无 `reasoning_content` |
| `observation-compress-model` | 同名 | 1M | ✓ | ✓ | ✓ | 带 `reasoning_content`、识图可用；工具调用偶发只回文本（不调工具） |

要知道的：

- **其余 38 个槽位已不可用** —— 要么 400 `4130001`（无效模型id：claude / gpt / glm / kimi / 旧显示名），要么 500 `5104002`（后端已下线：DeepSeek 全系、混元 Hy4 / hy4-flash、HY-Vision、qwen3-vision、hy3、deepseek-v3.2、grounder 等）
- **旧模型名字仍可用** —— 旧槽位名 / 旧显示名 / 旧数字下标统一归一到 `auto`（`MODEL_ALIASES` 锁死旧 15 条顺序，旧路由不会错位）；`claude-*` / `gpt-5.4` / `kimi` 等 denylist 仍本地 404
- **卡片上的旧条目会被清掉** —— 插件升级后模型列表只剩这 3 条；客户端（Codex / DSH / Pi）里还挂着旧名字的重新选一次模型即可

> 全量目录以 `magpie plugin list` 为准；模型随平台上下架，这里只列当前实测在的。

## 额度

一个号每天 **1000 万计费 token**。计费 = 缓存读取 ×0 + （未命中输入 + 输出）×0.5，所以实际能跑 2000 万～5000 万 token，缓存命中越多越省。耗尽后上游回 **403**，换个号或等刷新即可，不是封号。

## 安装

在 magpie 的 **插件 → 发现** 搜 **腾讯 Marvis**，点安装；然后在 **供应商 → 添加 → 腾讯 Marvis** 选一种登录方式：

| 方式 | 什么时候用 |
|---|---|
| QQ 登录 / 微信登录 | 常规。会开一个**独立**浏览器窗口（不碰你日常浏览器），授权完自己关掉 |
| 从本机 Marvis 导入 | 已装 Marvis 客户端并登录过（仅 Windows） |
| QQ / 微信登录（粘贴回调地址） | magpie 跑在没有浏览器、没有显示的机器上（NAS、容器、WSL） |

登录态存在 `~/.config/magpie/plugin-auth.json`，多账号就是同一个文件里的多个条目。

### 命令行

```bash
# 从仓库源码（拿最新代码）
magpie plugin add github:facron2004/magpie-marvis

# 从 npm
magpie plugin add magpie-marvis

# 确认装上了
magpie plugin list
# magpie-marvis  on
#   marvis (腾讯 {{PERSON_w09ndzcs}} TENCENT, 7 models)  signed in as <账号>
```

## 常见问题

**在 Marvis 客户端里也登录同一个号，会互相踢吗？** 会。`refresh` 会成对轮换 token，旧的立刻失效；同一账号只留一边。

**报 `403 4100404` 风控？** 设备指纹没过：放一个 36 位 hex 的 `qimei36` 到 `native/qimei36.txt` 或环境变量 `MARVIS_QIMEI36`；多账号建议 `MARVIS_QIMEI36_MODE=openid`，每个号一套独立虚拟设备。不想联网申请就设 `MARVIS_QIMEI36_ONLINE=0`。

**想走本机网关或中转？** 设 `MARVIS_UPSTREAM_BASE_URL`（要含版本路径，如 `http://127.0.0.1:18080/v1`），可选 `MARVIS_UPSTREAM_API_KEY` / `MARVIS_UPSTREAM_MODEL` / `MARVIS_UPSTREAM_ACCOUNT_HEADER` / `MARVIS_UPSTREAM_ACCOUNT_FIELD`。这条路径不发 Marvis 专用头，也不出 uskey。

**旧配置里的模型会不会断？** 不会。旧显示名与旧数字下标 `0`…`7` 都归一成当前槽位；实测 400 的旧槽位（`kimi-k2.5`、`claude-*`、`gpt-5.4` 等）在**本地**直接 404，不出网、不拖累账号。

**微信登录用的是谁的 appid？** 官方客户端自带的公开值，已内置。要换设 `MARVIS_WX_APP_ID`。

**为什么旧模型名（如 `DeepSeek V4.1 Flash 1017`、`hy4`）还能用？** 2027-01-02 实测它们对应的槽位后端已下线（500 `5104002`）或无效（400 `4130001`），名字统一归一到现存的 `auto`（内部再自动兜底到 `qwen-memory-compression-int8` / `observation-compress-model`）；实际模型已不是名字对应的那个，质量、上下文与配额上限未知。

## 参考源

完整版权声明见 [NOTICE.md](./NOTICE.md) 与 [THIRD-PARTY.md](./THIRD-PARTY.md)。

| 来源 | 用在哪 |
|---|---|
| [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis)（MIT） | 0.2.57 的协议、登录与模型目录基础，本仓库在其之上继续 |
| [xiaofan6ya/MiraiHub](https://github.com/xiaofan6ya/MiraiHub)（MIT） | uskey 生成算法（`src/marvis/local-uskey.mjs`），JS 版取自 [try2223/magpie-marvis-2api](https://github.com/try2223/magpie-marvis-2api)（MIT） |
| [@zhuweiyou/magpie-marvis-fallback](https://www.npmjs.com/package/@zhuweiyou/magpie-marvis-fallback)（MIT） | 在线 qimei36 申请的协议实现 |
| [magpie-community/plugins](https://github.com/magpie-community/plugins)（MIT） | SSE 折叠、OAuth state 校验、refresh 单飞等工程模式 |

---

> 更新记录：[`CHANGELOG.md`](./CHANGELOG.md)

## 许可

MIT。详见 [LICENSE](./LICENSE)。
