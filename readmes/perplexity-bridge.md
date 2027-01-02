# perplexity-bridge

<div align="center">

![perplexity-bridge](https://raw.githubusercontent.com/DaBinBinah/perplexity-bridge/main/docs/assets/banner.png)

</div>

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

---

## 一句话说明白

**perplexity-bridge 是给 Perplexity 免费账号用的 Magpie（喜鹊）插件：走 Perplexity 官方给客户端用的 Computer 接口（MCP），让你账号里那 2,500 个 GitHub 验证奖励积分，在喜鹊里直接变成能用的 AI 助手。**

它只做一件事、只服务免费版：**Computer（Light 模式）**。不用装官方 CLI（那是 Pro / Max 才有的），也不用借浏览器 Cookie（那条路每天只有约 20 次搜索，还不算 Computer 的能力）。

> 非官方插件，和 Perplexity 官方没有关系。用的是你自己的 Perplexity 账号、扣的是你自己的 Computer 积分，**账号风险自负**。

---

## 它能干什么

| 你想要的 | 插件怎么做 |
| --- | --- |
| 在喜鹊里直接用 Perplexity 的 Computer | 把 Computer 的 Light 模型 `pplx_asi_deepseek_v4_1_flash_1214` 列成 `perplexity-computer/<模型>`，走标准 OpenAI Chat Completions 接口 |
| 联网搜索、回答带出处 | Computer 自己在沙箱里搜，回答里的 `sources` 会附在正文后面 |
| 让它写代码、跑命令、做任务 | Computer 在它的云端沙箱里真的执行（比如写个 Python 函数并跑两个例子），不是只给文字 |
| 多聊几轮还记得前面 | 插件记住对话对应的 `thread_id`，下一轮自动续接同一个 Computer 会话 |
| 不占每天那点搜索次数 | 走的是 Computer 额度（积分），和网页版「搜索/回答」次数是两套 |

**免费号能用的范围（说清楚）**：免费账号在 Computer 里只有 **Light** 模式，编排模型是 DeepSeek V4.1 Flash 1214；Standard / High / Ultra 和更强的模型要 Pro / Max。Light 也会扣 Computer 积分（按任务用量计），按官方 100 积分 = $1，2,500 积分约 $25，别拿它跑大活。

---

## 三步用上

1. **有积分**：Perplexity 账号做过 GitHub 验证、拿到 Computer 奖励额度（网页「用量与积分」→「免费额度」里能看到，例如 `GitHub 奖励额度 3 / 2,500 积分`）。
2. **装插件并登录**：

   ```sh
   magpie plugin add perplexity-bridge
   magpie plugin login perplexity-computer
   ```

   浏览器会打开 Perplexity 自己的授权页「**perplexity-bridge 想要连接**」，用你的账号点 **「允许访问」**，授权会自动回到本机完成登录，不用复制任何东西。
3. **选模型**：在 Magpie 模型列表里选 `perplexity-computer/pplx_asi_deepseek_v4_1_flash_1214` 就能聊。

> 退出登录：`magpie plugin logout perplexity-computer`。

---

## 它是怎么工作的

```mermaid
flowchart LR
    C[你的客户端 / 喜鹊] --> M[Magpie 网关]
    M --> P[perplexity-bridge 插件]
    P -->|OAuth 令牌| MCP[官方 Computer MCP<br/>rest/computer/mcp]
    MCP -->|call_perplexity_computer · Light| CC[Perplexity Computer<br/>搜索 / 沙箱 / 生成]
    CC -->|回答 + sources + thread_id| P
```

- **登录**：OAuth 2.1 授权码 + PKCE(S256) + 动态客户端注册，scope `asi:query`。插件读官方 `.well-known/oauth-authorization-server`，在本机 `127.0.0.1` 起一个临时回调口，注册客户端、拼授权 URL。令牌（access + refresh，30 天有效）存 Magpie；到期前自动续期并写回，refresh 会轮换。
- **对话**：每条消息调官方工具 `call_perplexity_computer`（`mode=light`）。官方最多等 2 分钟，没做完会返回 `event=timeout` 和 `thread_id`，插件接着用 `read_thread` 轮询到完成。回复里的 `sources` 附在正文后面（最多 8 条）。
- **续接**：插件对「对话历史 + 上一轮回答」做指纹，映射到 `thread_id`（存 `~/.cache/perplexity-bridge/computer-threads.json`，最多 200 条，权限 600）。下一轮客户端带上同样的历史，就接着同一个 Computer 会话聊。
- **流式**：Computer 是一次性给完整回答，所以即使请求 `stream: true`，也是等任务完成后按 OpenAI SSE 格式一次发完（过程中每 15 秒一个 `: waiting` 心跳）。早失败会保留真实 HTTP 状态码。
- **用量卡片**：调官方 `usage_get`。它只报「付费积分余额」，**GitHub 奖励这类免费额度不在官方返回里**——所以卡片在付费余额为 0 时不显示 `0.00`，而是直接写「免费额度（GitHub 奖励等）：官方接口读不到，请到网页『用量与积分』查看」；只有付费余额大于 0 才显示数字。

---

## 能调哪些选项

用 `magpie plugin options perplexity-bridge '<JSON>'` 设置。

| 插件选项 | 默认值 | 通俗解释 |
| --- | --- | --- |
| `maxChars` | `400000` | 一次请求最多接受多少字符的输入（整段对话压成一条纯文本后算）。超过直接 400 `context_length_exceeded`，不截断。想更长就调大，例如 `{"maxChars":600000}`；旧名字 `contextChars` 也认 |
| `computerThreads` | `~/.cache/perplexity-bridge/computer-threads.json` | 对话指纹 → thread_id 的映射存哪；删掉它等于让 Computer「忘掉」之前的会话对应关系（最多 200 条，权限 600） |
| `mcpFetch` | 全局 `fetch` | 换一个 fetch 实现（测试注入用，正常不用设） |

> 调大 `maxChars` 的代价：输入越长，Computer 读得越久、扣的积分越多；官方单次调用最多等 2 分钟，超了插件会转去 `read_thread` 轮询（总上限 10 分钟）。40 万字符大约相当于中文 26 万 token / 英文 10 万 token，日常足够。

---

## 已知限制（说实话）

- **只支持文字**：Computer MCP 这条路上插件只发纯文本。图片、PDF、音频、视频都不收。
- **输入上限 40 万字符**：整段对话压成一条纯文本，超过 **400,000 字符**（默认）直接返回 `context_length_exceeded`，不截断、不偷偷压缩。实测 31.5 万、31.1 万（中英混合）、54 万字符都能正常拿到答案（官方对 `call_perplexity_computer` 的 `message` 没有给出文档化的字符上限）；40 万是插件自己设的保守值，可用插件选项 `maxChars` 调整（见下）。
- **不转发 OpenAI 的 `tools` 参数**：Computer 用的是它自己的沙箱工具（搜索、跑代码、读网页），插件不会把你的客户端工具定义传过去。
- **没有增量流式**：整段回答任务完成后一次给。
- **`temperature`、`top_p`、`n>1` 等** 会被接受但忽略——Computer 不提供这些控制；`stop`、`response_format`（`json_object` / `json_schema`）、`max_tokens`（作为提示）在插件侧生效。
- **`usage` 里的 token 数是估算的**，Computer 不报。
- **卡片上的积分数字**：官方 `usage_get` 只报付费余额，GitHub 奖励额度不在里面（插件拿到的 OAuth 令牌 scope 只有 `asi:query`，打不开网页那些 billing 接口；用浏览器 Cookie 打 `/rest/billing/quota/allowances` 也只返回 `percent_used` 和重置日期，没有精确数字）。所以卡片不显示 0.00，直接提示去网页「用量与积分」看。
- 任务如果要求你确认（敏感操作、要输入），MCP 会返回一个交互事件；本插件**没有实现** `answer_question` / `confirm_action_*` 的回应，这类任务会停在等待状态，请在网页里处理。
- 官方 MCP 端点或字段如果改了，插件需要跟着更新。

---

## 常见问题

- **登录时浏览器没打开**：终端会打印一个 `https://www.perplexity.ai/rest/computer/mcp/authorize?...` 链接，复制到浏览器打开，点「允许访问」即可。
- **提示 `computer_forbidden`**：这个账号没有 Computer 权限或没额度了。去网页「用量与积分」确认 GitHub 奖励额度还在。
- **提示 `computer_sign_in_required`**：令牌失效且续期失败，重新 `magpie plugin login perplexity-computer`。
- **回复很慢 / 一直 `: waiting`**：Computer 在它那边干活（搜索、跑代码），通常几秒到几十秒；官方单次调用最多 2 分钟，超了插件会自动轮询继续等，总上限 10 分钟。
- **卡片上「免费额度…官方接口读不到」**：正常，见上面「用量卡片」；真实数字在网页「用量与积分」。

---

## 来源与致谢

- 0.2.x 的 CLI 通道代码来自 [ly6656/magpie-perplexity-cli](https://github.com/ly6656/magpie-perplexity-cli)（MIT），原项目作者与贡献者（含 AI 助手 Alma）的署名保留在 [LICENSE](LICENSE) 里。从 0.5.0 起本仓库只保留 Computer MCP 一条路，CLI 与网页版通道的代码已移除（历史版本 0.2.1–0.4.1 仍在 git 历史与 npm 上）。
- 0.3.x 的网页版通道、0.4.x 的 Computer 通道由本项目在复制基础上重写。

---

## 开发者

- 语法检查：`npm run check`
- 测试：`npm test`（`node --test`，假 MCP，不联网；11 个用例）
- 目录结构：
  - `index.mjs`：插件入口（默认导出 `PerplexityComputerPlugin`）——注册供应商、模型、OAuth 登录、用量卡片、令牌续期
  - `mcp.mjs`：OAuth 2.1（发现、动态注册、PKCE 授权、换令牌、续期）与 MCP Streamable HTTP 客户端（initialize / tools/call / 进度通知 / `read_thread` 轮询）
  - `chat.mjs`：OpenAI Chat Completions → Computer（消息压成纯文本、线程指纹、来源附加、stop / JSON 格式、SSE 输出）
  - `computer.test.mjs`：11 个离线用例

## License

[MIT](LICENSE)

---

## English

**perplexity-bridge** is an unofficial Magpie provider plugin **for Perplexity free accounts**. It talks to Perplexity's official **Computer MCP** endpoint (`https://www.perplexity.ai/rest/computer/mcp`) over OAuth 2.1, so the **GitHub verification bonus credits (2,500)** work inside Magpie as `perplexity-computer/<model>` on the standard OpenAI Chat Completions API. No official CLI (Pro/Max only) and no browser-cookie scraping are needed.

- **One provider, one job**: Perplexity Computer in **Light mode** (the only mode a free account gets; orchestrator model DeepSeek V4.1 Flash 1214). It searches the web, runs code in its sandbox and answers with sources — spending Computer credits, not the ~20/day free web search allowance.
- **Sign-in**: `magpie plugin login perplexity-computer` opens Perplexity's consent page; click **Allow access** and the local callback finishes it. Tokens (access + refresh, 30 days) are stored by Magpie and refreshed automatically.
- **Threads**: a fingerprint of the conversation maps to the Computer `thread_id`, so follow-ups continue the same session.
- **Limits**: text only (no images/PDF/audio/video), **400,000-character input cap by default** (`maxChars` option, alias `contextChars`; over it returns `context_length_exceeded`, nothing truncated — 540k characters were accepted by the official endpoint in testing), OpenAI `tools` are not forwarded (Computer uses its own sandbox tools), no incremental streaming (the finished answer is sent as one SSE message), `temperature`/`top_p` ignored, token counts estimated. `usage_get` only reports paid credits — GitHub bonus credits are not included there, so the card may show `0.00`; check perplexity.ai → Usage for the real number.
- **Status**: unofficial, not affiliated with Perplexity. Use your own account and credits at your own risk.

History: 0.2.x was a copy of [ly6656/magpie-perplexity-cli](https://github.com/ly6656/magpie-perplexity-cli) (MIT, credited in [LICENSE](LICENSE)); 0.3.0 added a web-cookie provider, 0.4.x added this Computer MCP provider, and **0.5.0 removes the CLI and web providers** to focus on the free-account Computer path. Earlier versions remain in git history and on npm.
