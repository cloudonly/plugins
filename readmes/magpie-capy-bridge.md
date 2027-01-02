<div align="center">

<img src="./assets/capy-icon.png" alt="CapyBridge" width="88" height="88" />

# CapyBridge for Magpie

**将 Capy AI 免费 1M 模型无损接入 Claude Code、Codex、DSH、OpenCode 等任意 AI 编程助手**

原生设备隧道 · 占位 MCP 动态工具桥 · 全链路双向压缩 · 登录后一键自动配置

<p>
  <a href="https://www.npmjs.com/package/magpie-capy-bridge"><img src="https://img.shields.io/npm/v/magpie-capy-bridge?label=npm&color=cb3837" alt="npm" /></a>
  <a href="https://www.npmjs.com/package/magpie-capy-bridge"><img src="https://img.shields.io/npm/dm/magpie-capy-bridge?label=downloads&color=0284c7" alt="npm downloads" /></a>
  <a href="https://github.com/y1297053372/magpie-capy-bridge/releases/tag/v1.3.2"><img src="https://img.shields.io/github/v/release/y1297053372/magpie-capy-bridge?label=release&color=2563eb" alt="Release" /></a>
  <a href="https://github.com/y1297053372/magpie-capy-bridge/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/tests-3%2C566%20passed-16a34a" alt="Tests" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-0f766e" alt="License" /></a>
  <a href="https://usemagpie.ai"><img src="https://img.shields.io/badge/Magpie-Plugin-7c3aed" alt="Magpie Plugin" /></a>
</p>

<p>
  <strong>简体中文</strong> · <a href="./README_EN.md">English</a> ·
  <a href="#快速上手">快速上手</a> ·
  <a href="#3-capy-端必配与推荐设置">Capy 必配指南</a> ·
  <a href="./docs/configuration.md">配置与环境变量</a> ·
  <a href="./docs/troubleshooting.md">FAQ 与已知限制</a> ·
  <a href="./CHANGELOG.md">更新记录</a>
</p>

</div>

```bash
magpie plugin add magpie-capy-bridge
```

**CapyBridge** 将 [Capy AI](https://capy.ai) 接入 [Magpie](https://usemagpie.ai) 本地网关（当前版本 **1.3.2** · 供应商显示名 **Capy** · provider id `capy`），深度实测 **DSH、Claude Code、Codex、OpenCode**，同时通用适配 Cline 等所有接入 Magpie 的 OpenAI 兼容客户端。

> [!NOTE]
> 这是面向 Capy 和 Magpie 的**非官方社区插件**，基于 [wengchengjian/magpie-capy-desktop](https://github.com/wengchengjian/magpie-capy-desktop)（MIT，0.3.18）二次开发，优先适配 DSH（详见[来源声明](./NOTICE.md)）。使用前请务必阅读下方[封号与使用风险](#-封号与使用风险)，**切勿使用主号或发送敏感代码**。

```mermaid
flowchart LR
  A["DSH / Claude Code / Codex / OpenCode / Cline"] -->|"OpenAI Chat / Responses"| B["Magpie 本地网关<br/>多账号负载均衡 · 免费额度路由"]
  B --> C["CapyBridge 插件<br/>原生设备隧道 · bridge MCP · 双向压缩 · SQLite WAL"]
  C -->|"Realtime WebSocket + mcp_sync"| D["Capy AI 云端<br/>1M 免费/广告模型 · 原生工具协议"]
```

## 为什么选 CapyBridge

| 维度 | 传统提示词 / 代码块模拟反代 | CapyBridge |
| --- | --- | --- |
| **原生工具与扩展 MCP** | 把工具表硬塞进提示词或靠正则拦截代码块，易丢参数、污染上下文 | **原生设备隧道 + 原生工具协议 + `bridge` 占位 MCP**（`mcp_sync` / `capy_bridge_call`），基础命令/读写/编辑直走原生通道，扩展工具/子代理/自定义 MCP 动态原样透传 |
| **长会话与 `/compact` 压缩** | 客户端压缩后常见 400 前缀失配，云端压缩易误中断 | **全链路三层双向压缩**：通用识别各大 Agent `/compact` 自动换短线程 + 云端压缩按回执等待续流 + 可选 DSH 摘要严格隔离 |
| **零门槛开箱配置** | 手动翻菜单配 MCP 和压缩阈值，漏配踩坑才报错 | **Magpie 窗口内登录向导 + 一键自动配置**：登录后自动实查云端配置，缺项时点击 **「一键自动配置（推荐）」** 2 秒创建/启用 `bridge` MCP 并拉满免费 1M 模型个人 `Compact at`（绝不静默写入） |
| **多账号与免费模型路由** | 付费余额归零易令免费模型降权，桌面端导入易互相踢号 | **零余额不降权免费模型**；推荐「浏览器登录」生成独立 Clerk 会话，多号长期共存；账号行按需展示缺口、配齐自动隐藏 |
| **稳定性与跨重启恢复** | 重载或并发分支易丢状态、重复执行本地工具 | **SQLite WAL 持久化** + 跨 Agent 分支隔离 + 宿主重载一次性交付证明核对 + **3,566 项**双后端离线回归测试 |

---

## 快速上手

### 1. 安装

先安装并启动 [Magpie](https://usemagpie.ai)，然后一键安装正式版：

```bash
magpie plugin add magpie-capy-bridge
magpie plugin list
```

列表中 `magpie-capy-bridge` 显示 `on` 即已启用。其他安装方式：
- **Magpie 桌面端**：在 **Plugins → Discover** 搜索 `CapyBridge` 安装，或在 **Add a plugin** 输入 `magpie-capy-bridge`；
- **GitHub 固定版本**：`magpie plugin add github:y1297053372/magpie-capy-bridge#v1.3.2`（跟随 `main` 去掉 `#v1.3.2`）。

> 更新插件前请先等在途工具执行完毕。

### 2. 登录并一键自动配置

在 Magpie 的 **Providers → Capy** 点登录，或运行 `magpie plugin login capy`：

| 登录方式 | 适用场景与会话说明 |
| --- | --- |
| **浏览器登录（推荐）** | 用系统默认 Chromium 系浏览器（Edge/Chrome/Brave 等）打开**独立临时窗口**登录，结束后自动清理。每次生成独立 Clerk 会话，不与 Capy 桌面端或日常浏览器互相踢号，**最适合多账号共存**。 |
| **本机导入（Windows）** | 只读读取本机 Capy 桌面端已有登录态，快捷免重登。注意与桌面端共用同一 Clerk 会话，在桌面端退登或切号会导致此处 401 失效。 |
| **Cookie 登录（无头环境）** | 粘贴 `clerk.capy.ai` 的完整 Cookie 头（含 `__client`）和 `capy.ai` 的 `__session` 或会话 ID。与来源浏览器共用会话。 |

**登录后自动检测与一键配置**：使用「浏览器登录」或「本机导入」后，插件会自动只读核对云端两项必配（`bridge` 占位 MCP 与模型 `Compact at`）：
- **已配齐**：零额外点击，直接完成登录；
- **有缺项**：在 **Magpie 登录弹窗内** 展示具体缺口，直接点击 **「一键自动配置（推荐）」** 即可安全创建/启用 `bridge` MCP 并将免费长上下文模型的个人 `Compact at` 调高至上下文上限（如 `1,048,576`），自动复查通过后直接结束登录。绝不静默写入，绝不覆盖冲突的同名配置或降低已有阈值。

### 3. Capy 端必配与推荐设置

> [!TIP]
> 如果你已在登录弹窗点击过 **「一键自动配置（推荐）」** 并自动完成登录，下面的手动表单可以跳过，只需按需核对文末的「推荐检查项」即可。

如需手动配置（或使用 Cookie 无头登录），请按以下两步在 Capy 桌面端完成设置：

#### ① 添加唯一占位 STDIO MCP（启用扩展工具桥接）

打开 **Capy → Settings → MCP & plugins**，添加如下 MCP Server（Capy 端**只启用这一个占位服务**，客户端自己的 MCP 照常保留）：

| 字段 | 填写内容 |
| --- | --- |
| Name | `CapyBridge` |
| Key | **必须填 `bridge`** |
| Command / Arguments | `node` / `-e`、`0`（即 `node -e 0`） |
| Owner / Project | `Organization` / `All projects` |
| Transport / Enabled | `STDIO` / 开启（Variables 留空） |

![在 Capy 中添加 CapyBridge 占位 MCP 配置](./docs/images/capy-mcp-add.png)

保存后立刻点 Refresh 显示 `0 tools` 属于正常现象；通过 Magpie 发起一次对话后，无头设备会直接处理 `mcp_sync`，页面即变为 `Connected` 并同步出 `capy_bridge_call` 与客户端扩展工具：

![CapyBridge 占位 MCP 连接成功并同步扩展工具](./docs/images/capy-mcp-connected.jpg)

#### ② 调高 1M 模型的 `Compact at`（避免 400K 过早压缩）

打开 **Capy → Settings → Models → 右上角 `Catalog` → 目标模型 → `...` → Compact at (your threads)**，将默认 `400,000` 调高至 **`1,048,576`**（或 `950,000` 留出余量让客户端先压缩）：

| 调整前（默认 `400,000`） | 调整后（`1,048,576`） |
| --- | --- |
| ![Models 页默认 Compact at 400,000](./docs/images/capy-compact-before.jpg) | ![Models 页将 Compact at 调高至 1,048,576](./docs/images/capy-compact-after.jpg) |

#### ③ 推荐检查项（减少提示词冲突与误扣费）

- **Settings → Agent → Instructions**：建议留空，避免与本地 Agent 规范冲突；
- **Settings → Agent → Skills**：停用与本地客户端重复的云端技能；
- **Settings → Models → `Catalog`**：关闭不用的付费模型，并在 Magpie 侧仅开放目标免费模型。

> [!TIP]
> 手动配好后回到 Magpie 弹窗点 **「我已配好，重新检测」** 即可完成登录。如果 CapyBridge 帮到了你，欢迎点个 ⭐ **Star** 关注后续更新，遇到问题或建议欢迎到 [Issues](https://github.com/y1297053372/magpie-capy-bridge/issues) / [Discussions](https://github.com/y1297053372/magpie-capy-bridge/discussions) 交流。

### 4. 接入客户端与验证

先在 Magpie 开放目标免费模型（以 DeepSeek V4.1 Flash 1214 为例），再给对应客户端选模（加上 `capy/` 前缀）：

```bash
magpie provider models capy deepseek/deepseek-v4.1-flash-1214-ads
```

| 客户端 | 选模命令 | 查看可选模型 |
| --- | --- | --- |
| **DSH** | `magpie dsh capy/deepseek/deepseek-v4.1-flash-1214-ads` | `magpie models dsh` |
| **Claude Code** | `magpie claude capy/deepseek/deepseek-v4.1-flash-1214-ads` | `magpie models claude` |
| **Codex** | `magpie codex capy/deepseek/deepseek-v4.1-flash-1214-ads` | `magpie models codex` |
| **OpenCode / Cline 等** | 按 Magpie 常规方式指向本地网关（`/v1/chat/completions` 或 `/v1/responses`），模型填 `capy/<模型 ID>` | `magpie provider models capy` |

**快速验证**：
1. 在测试项目里发送：「请用只读工具确认当前目录，并读出 README 第一行，不要修改文件」，确认工具卡片与返回内容正常；
2. 源码目录下可随时运行 `node scripts/doctor.mjs --offline` 做一键只读自检。

---

## 常见免费模型速查

**只把当前目录标为 `free` 的模型视为零消耗**（实际费用与可用地区以 Capy 实时目录为准）：

| 显示名 | Capy 官方模型 ID | 说明 |
| --- | --- | --- |
| DeepSeek V4.1 Flash 1214 | `deepseek/deepseek-v4.1-flash-1214-ads` | 1M 上下文，广告赞助，已验证识图 |
| DeepSeek V4.1 Flash 1017 | `deepseek/deepseek-v4.1-flash-ads` | 1M 上下文，广告赞助，已验证识图（官方原 ID 不带 `1017`） |
| GLM-5.3-Flash | `zai/glm-5.3-flash-ads` | 1M 上下文，广告赞助 |
| Particle-1 | `particle/particle-1` | 1M 上下文，非广告模型 |

---

## ⚠️ 封号与使用风险

- 插件通过逆向私有 `/app` 接口模拟 Capy 桌面端。逆向或绕过模型入口限制可能违反服务条款，社区已有封号先例。**请勿使用主号、绑卡、预充值或开启自动充值**，也不要使用存有重要项目的账号。风险由使用者承担。
- 广告赞助模型（`-ads`）受出口 IP 所在国家或地区限制，不承诺零数据保留（**No ZDR**）。广告合作方可能保留对话数据用于广告匹配。请勿发送密码、令牌、私钥或敏感代码。
- 插件不发送桌面端遥测（`/telemetry/*`），也不调用 `/me/acquisition`。对话、附件、工具说明与执行结果仍会发往云端。请只开放必要工具，保留客户端的命令和写入审批。

---

## 进阶文档导航

为了让主页保持简洁，详细配置项、排障手册与底层架构均已拆分到独立文档：

| 文档 | 内容 |
| --- | --- |
| **[配置、扩展与运维参考](./docs/configuration.md)** | 5 项 Magpie 面板开关说明、全部常用/进阶环境变量、代理规则、DSH 可选扩展脚本、状态目录与日志事件、`doctor` 自检与离线测试命令 |
| **[常见问题（FAQ）与已知限制](./docs/troubleshooting.md)** | 401/403/409/503 排障、压缩与宿主重启恢复指南、工具桥/读图/Git 共同署名/兼容接口完整边界 |
| **[协议与架构参考](./docs/internals.md)** | 面向维护者的协议字段、状态机、交付证明与内部模块说明 |
| **[更新记录](./CHANGELOG.md)** | 各版本变更历史与升级说明 |

---

## 参考源与许可

- 本仓库 `magpie-capy-bridge`（原名 `magpie-capy-plus`）基于 [wengchengjian/magpie-capy-desktop](https://github.com/wengchengjian/magpie-capy-desktop)（MIT，0.3.18）二次开发，保留原始版权、[LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md) 归属声明。
- Capy 协议实现按 MIT 许可从 [baiz329/magpie-capy-server](https://github.com/baiz329/magpie-capy-server) 的 TypeScript 源码转写为 ESM。另参考 `haohaomin/capy2api-go`、`pingmike2/capy-magpie`、`B1NXiN/Capy-Proxy`、`ThanatosXingYu/Capy2Api` 等社区项目，完整来源及各自许可见 [NOTICE.md](./NOTICE.md)。
- 本仓库新增代码以 [MIT 许可](./LICENSE) 发布。
