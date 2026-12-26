# magpie-detection-station

把 **[检测站报告中心](https://github.com/lianghua1/ai-relay-detection-station)** 接进 [Magpie](https://usemagpie.ai/) 的插件：在 Magpie 里直接对已接入的提供商/模型（或任意外部接口）发起 17 类 AI 中转站 / 模型真伪检测，在页面里看实时进度、浏览与复核报告；同时把检测能力作为 MCP 工具提供给每个 Agent。

> 检测站本身是本地运行的开源项目（`D:\检测站`），本插件只做 Magpie 侧的连接层：不打包检测引擎，不读取或保存 Magpie 的 API Key / 账号凭据。

## 它做什么

- **页面工作台（Detect）**
  - **Magpie 网关模式（默认）**：读取本机 Magpie 网关的 `/v1/magpie/accounts?models=full` 与 `/v1/models`，列出已接入的提供商 / 账号 / 模型 / 路由组；选择模型后把检测请求发到 `http://127.0.0.1:3425/v1`，由 Magpie 用自己已配置的账号和路由转发，**插件全程拿不到也不需要你的 Key**。检测会消耗对应账号额度。
  - **外部接口模式**：填 Base URL / API Key / 模型 / 声明型号，直接测外部中转站。Key 只在本次请求里转发给本机检测站，不落盘、不回显。
  - **17 个检测项目**：从检测站读取项目清单与参考库支持情况（`exact` 有该型号参考样本 / `generic` 通用 / `family` 仅同族 / `none` 无样本），按型号默认勾选推荐项目，可手动全选或清空；高成本项目、多项目或非快速强度会二次确认。
  - **进度与报告**：显示逐项状态（等待 / 运行 / 完成 / 失败 / 已取消）、耗时、摘要与产出报告；完成后自动刷新报告库。
  - **报告库**：默认只统计/展示“有效报告”（排除标记为误报的报告），支持按复核标记、项目、关键词筛选，查看报告正文，设置**误报 / 已复核**标记与备注。
  - **设置**：工作台内可修改检测站地址（默认 `http://127.0.0.1:8795`）与 Magpie 网关地址（默认 `http://127.0.0.1:3425`），保存在插件数据目录的 `settings.json`。
- **给 Agent 的 MCP 工具**（出现在 Magpie 的插件工具服务器里，所有可接入的 Agent 都能调用）：

| 工具 | 作用 |
|---|---|
| `status` | 检测站是否在线、地址、最近/当前检测会话 |
| `projects` | 列出 17 个检测项目；传 `model` 时附带参考库支持情况与推荐项目 |
| `detect_start` | 发起一轮检测（异步，立即返回 `runId`）；默认经 Magpie 网关，也可 `source=external` |
| `detect_status` | 查询检测状态与逐项进度（可带 `runId`） |
| `detect_cancel` | 停止正在运行的检测 |
| `reports` | 查询报告库摘要（默认排除误报，可按项目/判定/关键词筛选） |
| `report` | 读取单份报告正文（可限制返回字符数） |
| `flag` | 设置报告的 `reviewed` / `ignore` 标记与备注 |

工具名会由 Magpie 加上插件短名前缀，例如 `magpie-detection-station_status`。

## 前置条件

1. **[检测站报告中心](https://github.com/lianghua1/ai-relay-detection-station) 正在运行**，默认监听 `http://127.0.0.1:8795`（桌面快捷方式或 `报告中心\启动.bat` 都会启动它）。
2. **Magpie** 已安装并运行（页面服务代理需要较新的版本；`magpie.page.service` 在 Magpie 0.1.7xxx 已支持）。
3. 通过 Magpie 网关检测时，Magpie 网关需运行（默认 `http://127.0.0.1:3425`）。检测前请确认模型在 Magpie 里可用。

检测站未启动时，工作台会显示离线提示和地址设置入口，不会偷偷启动其他程序。

## 安装

从 GitHub 安装（推荐，仓库带 `magpie-plugin` topic）：

```sh
magpie plugin add github:lianghua1/magpie-detection-station
```

或者在 Magpie 的 插件 → 发现 → 非官方插件 · GitHub 里找到 **检测站 Detection Station** 点安装。

开发时也可以直接加载本地文件夹：

```sh
magpie plugin add D:\magpie-detection-station
```

安装后在 Magpie 的插件页面打开 **检测站**（侧栏插件分组），或右键某个提供商选择 **用检测站检测**（会预选该提供商并打开工作台）。

## 使用

### 在 Magpie 里检测一个已接入的模型

1. 启动检测站报告中心，确认 Magpie 网关在线。
2. 打开 **检测站** 页面。顶部两个状态胶囊会显示 `检测站在线` / `Magpie 网关在线`。
3. 在“发起检测”里选择提供商，再从 `/v1/models` 与账号模型列表中选一个模型（也可以直接在“模型 ID”里手填 `provider/model` 或路由组 `auto/...`）。
4. 插件会调用检测站的 `/api/detect/support`，自动按型号勾选推荐项目；按需调整项目、协议（自动 / OpenAI / Anthropic）、强度（快速 / 标准 / 完整）和声明型号。
5. 点击 **开始检测**。检测站会异步执行，页面每 1.5 秒刷新进度；完成后在“报告库”里查看报告正文、写备注或标记误报/已复核。

> **额度提示**：通过 Magpie 网关检测会用 Magpie 的账号向真实上游发请求，消耗对应额度；默认强度为“快速”。同一轮检测内部最多同时运行 6 个项目（由检测站控制），同时最多存在 2 个检测会话。

### 让 Agent 调用检测

安装插件后，在 Magpie 的 设置 → 插件 / 资源库 MCP 页可以看到本插件提供的工具服务器；启用后 Agent 即可调用（例如直接对 Agent 说“用检测站测一下 `a6api/grok-4.6`”）。也可以把 MCP 地址 `http://127.0.0.1:3425/mcp/magpie/tools` 加到支持 MCP 的 Agent 里。

### 检测外部接口

在“发起检测”顶部切到 **外部接口**，填写 Base URL、API Key 和接口上的模型 ID；其余步骤相同。API Key 仅随本次 `POST /api/detect/start` 转发给本机检测站，不写入配置、不进入日志、不回显。

## 配置

### 插件选项（`magpie plugin options`）

`package.json` 里的 `magpie.options` 只是建议默认值；用户保存的选项会覆盖默认值。工作台“设置”里保存的地址又优先于插件选项。

```sh
magpie plugin options magpie-detection-station '{"port":43882,"stationUrl":"http://127.0.0.1:8795","gatewayUrl":"http://127.0.0.1:3425"}'
```

| 选项 | 默认 | 说明 |
|---|---|---|
| `port` | `43882` | 本地工作台服务端口（只绑定 `127.0.0.1`）；被占用时可改 |
| `stationUrl` | `http://127.0.0.1:8795` | 检测站报告中心地址 |
| `gatewayUrl` | `http://127.0.0.1:3425` | Magpie 网关地址（用于读取模型目录和转发检测） |
| `stationToken` | 空 | 可选：检测站设置了 `REPORT_CENTER_TOKEN` 时填这里（只存插件选项，不下发到页面） |
| `gatewayKey` | 空 | 可选：如果 Magpie 网关要求网关密钥，填这里（只存插件选项，不下发到页面） |

`port` 改动后需要让插件重载（`magpie plugin on/off magpie-detection-station` 或重启 Magpie）。工作台里“端口被占？随机换一个”按钮在插件页设置表单中。

### 数据目录

插件只在本地保存设置与运行所需的小文件：

- Windows：`%LOCALAPPDATA%\magpie\magpie-detection-station\settings.json`
- macOS / Linux：`$XDG_CONFIG_HOME/magpie/magpie-detection-station/` 或 `~/.config/magpie/magpie-detection-station/`

工作台服务每次启动生成随机访问令牌并注入页面（`x-ds-token`）；所有 `/api/*` 都需要令牌且校验 `Host` / `Origin`，只监听回环地址，不监听局域网。

## 安全与边界

- **不读 Magpie 密钥**：只调用 Magpie 网关的模型目录接口（`/v1/models`、`/v1/magpie/accounts?models=full`，返回的都是模型元数据与账号展示名）；页面只通过 `magpie.permissions` 声明的 `providers:list` 读取提供商名称列表用于显示数量。不读取 `providers.json`、`plugin-auth.json` 等凭据文件。
- **外部 API Key 不落盘**：仅用于当次检测请求，转发给本机检测站后不保存；检测站的报告本身不会包含 Key。
- **网络边界**：工作台只连接你配置的检测站与 Magpie 网关（默认回环），不加载任何外部脚本 / 字体 / 统计。
- **检测结果含义**：检测站报告是模型指纹、协议一致性、计费与能力题目的综合线索，不等于数学意义上的身份证明；请结合报告内容与复核标记使用。

## 已知限制

- 通过 Magpie 网关检测时，站点只会按 Magpie 当前路由选一个账号（或按路由组自动选择），不保证固定到某个账号；检测会受 Magpie 的限流、额度和路由策略影响。需要精确到具体账号或外部接口时请用“外部接口”模式直接填该账号的 Base URL / Key。
- 检测站报告库、Key 存档与历史文件都在检测站自己的数据目录里，本插件只调用其 HTTP 接口，不直接改报告文件。
- 插件不包含定时巡检与告警；可用上游检测站或 Magpie 的定时任务自行编排。

## 开发与测试

仓库零运行时依赖（只需要 Bun，Magpie 自带宿主）：

```sh
bun test tests/
```

- `tests/unit.test.mjs`：配置解析、URL 校验、报告筛选、检测请求构造、路径/来源安全等纯逻辑测试。
- `tests/service.test.mjs`：起一个临时回环工作台服务，验证 token / Host / Origin 防护、设置读写、以及使用假的检测站/网关桩验证 `health`、`catalog`、`projects`、`start/status/cancel`、`reports/report/meta` 与工具函数。
- `tests/check.mjs`（`bun run check`）：发布前自检——`package.json` 的 `magpie` 元数据、页面服务端口、`providers:list` 权限、8 个工具契约，以及运行时代码不引用 Magpie 凭据文件。

### 目录结构

```
index.mjs              插件入口：启动工作台服务 + 返回 tool 钩子
lib/config.mjs         默认值、URL 清洗、settings.json 存储
lib/station.mjs        检测站 HTTP 客户端、报告筛选与检测参数构造
lib/magpie.mjs         读取 Magpie 网关模型目录
lib/tools.mjs          8 个 MCP 工具定义
lib/server.mjs         回环工作台服务、静态资源与 /api 路由
page/                  Magpie 页面壳（探测并跳转到工作台 / 设置表单）
ui/                    工作台页面与前端逻辑（原生 HTML/CSS/JS）
tests/                 单元与集成测试
```

## 许可

MIT © lianghua1。检测站本身（`ai-relay-detection-station`）与检测站内各上游检测项目分别遵循各自仓库的许可。
