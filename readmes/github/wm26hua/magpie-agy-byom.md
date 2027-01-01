# magpie-agy-byom

**magpie-agy-byom** 是一款 Magpie 插件，让你在 Google Antigravity 的模型选择器里直接使用本机 Magpie 网关提供的模型。原生 Gemini 模型、Google 登录状态和配额信息都会保留，子智能体与 `/swarm` 仍由 Antigravity 管理。

## 一键安装

在 Magpie 中打开 **Plugins → Discover**，留空搜索框，点击 **Have one in mind? → Install**，粘贴 `wm26hua/magpie-agy-byom` 并确认。

插件随 Magpie 的 Bun 宿主运行，无需另装 Node.js、Go 或启动后台服务。喜欢用命令行的用户也可以运行 `magpie plugin add wm26hua/magpie-agy-byom`。

默认加载可选的 Go 转发器。首次启用时，若本机缺少当前版本，插件会尝试从 GitHub Releases 下载并校验本机平台的程序。若不希望自动下载，可选择 **仅使用 JS fetch**，或在启动 Magpie 前设置 `MAGPIE_AGY_BYOM_NO_DOWNLOAD=1`。

## 安装后三步启用

请先完全退出 Antigravity，启动本机 Magpie 网关。

1. 在 **Settings → Plugins → magpie-agy-byom** 启用插件。Linux 和 macOS 默认只配置 Antigravity 应用。要在终端使用 `agy`，请将 **自动配置 Antigravity 环境** 设为 **应用 + 终端 agy CLI** 并保存。Windows 的两种启用模式都会设置当前用户的环境变量。
2. 打开 **Agents → magpie-agy-byom**，选择 **Magpie**，勾选要共享的聊天模型并点击 **连接（Connect）**。内置的 **Antigravity** 是另一个智能体。
3. 打开[只读状态页](http://127.0.0.1:3426/)，确认智能体已连接且缓存模型数大于零。重启 Antigravity，新建对话并打开模型选择器。使用 `agy` 时，请新开终端。

日常使用时先启动 Magpie，再打开 Antigravity，对话期间请保持 Magpie 运行。本机服务仅监听 `127.0.0.1:3426`，Magpie 网关默认使用 `3425`。

## 模型从哪里来

插件采用原生模型列表集成（Pure Native）。Magpie 将勾选的模型同步到私有文件 `~/.config/magpie-agy-byom/agent-state.json`。插件只设置一个启动变量 `CLOUD_CODE_URL`，在 Antigravity 查询 Cloud Code 模型列表时加入授权模型，保留 Google 原有的模型、默认选择和配额。插件不读写 Antigravity 的 `settings.json`。

- **服务运行中，智能体未连接**　请检查第二步。仅启用插件时，仍可使用原生 Google 模型。断开连接、共享列表为空或状态无效时，插件不开放任何 Magpie 模型，直连 Gemini 接口也遵循同一规则。
- **已连接，但某个模型没有出现**　检查智能体的共享范围。明确声明上下文少于 16,000 个 token 的模型会被过滤。调整共享范围后重新打开模型选择器，再刷新状态页。
- **提示 `Unknown or unavailable Magpie model`**　旧对话可能引用了已移除的模型或槽位。重新选择可用模型。无法解析的 Magpie 标识会在本机返回 400，避免把提示词发往 Google。
- **状态页打不开**　检查插件开关和 `3426` 端口占用。若保存设置后插件尚未重载，请重启 Magpie。

## 插件设置

在 **设置 → 插件 → magpie-agy-byom** 中修改并保存，Magpie 重载插件后生效。更改环境配置后请重启 Antigravity，并重新打开终端。面板可复制只读状态页地址。

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| Magpie 网关端口 | `3425` | 范围为 `1024` 至 `65535`，保留端口 `3426` 除外。智能体提供的有效本机网关地址优先 |
| 响应/流空闲超时 | `120000` 毫秒 | 可设为 5 秒至 10 分钟。收到响应头和每个数据块后重新计时，活跃的长流可持续运行 |
| 模型列表缓存时间 | `15000` 毫秒 | 独立运行时缓存网关列表 1 秒至 5 分钟。智能体共享范围在下次请求时重新检查 |
| 自动配置 Antigravity 环境 | `app` | `shellMode` 可选 `app`、`all` 或 `off`，详见下表 |
| Google 请求转发方式 | `auto` | `googleTransport` 可选自动优先 Go 转发器，或 `fetch` 仅使用 JavaScript 并禁用下载 |
| 跨模型工具调用签名恢复 | 开启 | `thoughtSignatureStore` 只为相同会话、基础模型和工具调用恢复匹配的签名 |

### Google 请求转发方式

`auto` 优先使用本机的 [Go 转发器](./native-src/main.go)。实现源码小于 10 KB，仅使用 Go 标准库。它只处理 Google Cloud Code 请求，要求 TLS 1.2 或更高版本，通过 ALPN 仅协商 `http/1.1`，按系统信任根验证证书。Magpie 模型仍由 JavaScript 访问本机网关。

- 仓库不提交二进制文件。自动下载只获取[对应版本](https://github.com/wm26hua/magpie-agy-byom/releases)的校验清单和当前平台压缩包，核对 SHA-256 后安装到 `~/.config/magpie-agy-byom/bin/`。支持 Linux、macOS、Windows 的 x64 和 ARM64。
- 下载期间、没有对应版本或校验失败时，服务可以继续通过 `fetch()` 工作。转发器就绪后，后续请求自动切换。已交给转发器的请求若中途失败，不会自动重发。状态页会显示当前方式。
- 如需自行编译，在源码目录用 Node.js 22+ 和 Go 1.27+ 运行 `npm run build:transport`，再重载插件。运行 `npm run build:transport -- --check` 可查看本机程序的 SHA-256。

### 环境配置与升级

| 模式 | Linux 和 macOS | Windows |
| --- | --- | --- |
| `app` 仅应用 | 在登录配置中加入托管代码块，限 Antigravity 读取启动环境时生效 | 设置当前用户的 `CLOUD_CODE_URL` |
| `all` 应用和终端 | 同时配置登录环境与 zsh 或 bash 的交互式终端，供 `agy` 使用 | 与 `app` 相同，同一用户的其他程序也可能继承该变量 |
| `off` 关闭自动配置 | 删除启用标记并移除托管代码块 | 恢复仍由插件管理的用户变量，保留外部修改 |

Linux 和 macOS 需要 `curl` 及可写的 Shell 配置。只有本机服务在 0.5 秒内通过身份和状态检查时才设置变量。Windows 通过 PowerShell 管理当前用户环境，正常退出时同步恢复。旧版 `autoConfigureShellHook: false` 会映射到 `off`。

升级前，若旧版智能体正在管理 Antigravity 设置，请先在旧版断开连接，让 Magpie 恢复其管理的条目。新版本停止设置 `GOOGLE_GEMINI_BASE_URL` 和占位 `GEMINI_API_KEY`。POSIX 系统重载环境脚本后请新开终端。Windows 会根据旧版恢复记录核对并还原仍受管理的值，保留用户后来设置的密钥。

从 [minhdevtry/agy-byom](https://github.com/minhdevtry/agy-byom) 切换时，请先停用原来的环境配置和服务，避免争用 `CLOUD_CODE_URL`。插件只清理值恰好为 `http://127.0.0.1:24180` 的旧 `AICODE_ENDPOINT_URL`，保留其他地址、脚本和备份。

### 暂停使用或卸载

- **临时停用**　断开智能体可隐藏 Magpie 模型。要停止本机服务，关闭插件并重启 Antigravity。正常关停会停止接收新连接，默认最多等待 15 秒让已有请求完成。Linux 和 macOS 的托管代码块在服务离线时不会设置变量。
- **卸载**　保持插件开启，先将环境配置设为 `off` 并保存，等插件重载后再断开智能体、卸载插件、重启 Antigravity。请妥善保管 `~/.config/magpie-agy-byom/backups/` 的配置备份。
- **Windows 异常退出**　强制结束进程或断电可能留下指向离线服务的用户变量。重新启用插件，选择 `off` 并保存，或先关闭 Magpie，再在源码目录运行 `node ./bin/magpie-agy-byom.mjs rollback`。从开始菜单或资源管理器重新启动应用。

## 数据与安全

- **账号与服务条款**　这是第三方集成，会转发包含 Google 认证信息的请求并修改模型列表。请先核对适用的服务条款和组织政策。使用任何转发方式都可能受到服务限制或账号风控，插件不保证兼容或账号安全。
- 账号、会话和原生模型请求继续发往 Google。使用 Magpie 模型时，提示词、附件和工具调用数据会经本机网关发送给所选的模型服务商。插件会过滤 Google 凭据、Cookie 和会话头，不执行工具。
- 私有目录下的 `slots.json` 记录模型与槽位的绑定，重启后仍能识别已停用的槽位。可选的 `signatures.json` 保存工具调用签名和匹配用的摘要，最多 5,000 条，保留 30 天。关闭签名恢复后停止读写该缓存，已有文件会保留。
- 状态页只显示地址、连接状态、环境模式、转发方式和计数。服务拒绝跨站浏览器请求，但无法验证其他本机程序的身份。请勿向外网转发端口。
- 网关请求按 Antigravity 记账。Magpie 无法唯一匹配本地会话时可能同时显示两行记录，需结合服务商的实际用量判断扣费情况。

## 开发与测试（可选）

从源码安装时，在仓库的上级目录运行 `magpie plugin add ./magpie-agy-byom` 并保留源码。以下命令在仓库根目录运行，需要 Node.js 22 或更高版本。

```sh
node ./bin/magpie-agy-byom.mjs status --json
node ./bin/magpie-agy-byom.mjs doctor --json
npm test
npm run smoke -- --skip-live-gen
```

`status` 查看运行中服务和当前转发方式。`doctor` 只读检查网关、本机服务、环境配置、本地 Go 程序、智能体连接和两类缓存计数。诊断默认使用已连接智能体的网关地址，缺省时检查 `127.0.0.1:3425`，可用 `--magpie-url` 或 `MAGPIE_URL` 指定目标。要独立运行，请先停用插件，再运行 `npm start`。独立模式仅在缺少智能体状态文件时从网关发现模型。已有文件即使为空或无效，也不会放开授权范围。

`npm test` 需要 Go 1.27+，在临时目录编译转发器，使用本机模拟服务。上面的冒烟命令独立查询本机网关，使用 `fetch` 访问模拟的 Google 服务，跳过真实生成和自动下载。它不读取插件的智能体授权或缓存，必要时请用 `--magpie-url` 指定测试网关。**直接运行 `npm run smoke` 会发送三次真实生成请求，可能消耗配额。** 其他选项、验证范围与恢复策略见[设计说明](./DESIGN.md#开发者命令行)。

## 致谢与参考项目

- **[minhdevtry/agy-byom](https://github.com/minhdevtry/agy-byom)** 是本项目的主要灵感来源。`v1internal` 模型列表合并、`MODEL_PLACEHOLDER_M*` 槽位分配、Cloud Code 与 `gemini-api://` 双入口路由，以及跨平台设置 `CLOUD_CODE_URL` 的方案均参考了该项目。
- **[yetone/magpie](https://github.com/yetone/magpie)** 提供本机 AI 网关和原生插件运行环境，包括 `agent`、`panels` 与 Bun `main` 宿主。
- **[google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli)** 的客户端实现为 Cloud Code `v1internal` 请求、响应及服务器发送事件（SSE）的格式提供了参考。
- **[NoeFabris/opencode-antigravity-auth](https://github.com/NoeFabris/opencode-antigravity-auth)** 为 `fetchAvailableModels` 接口的请求和响应结构提供了参考。

## 许可证

[MIT](./LICENSE) © 2027 wm26hua
