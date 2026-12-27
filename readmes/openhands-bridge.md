# OpenHands-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

---

## 简体中文

把 **[OpenHands Cloud](https://app.all-hands.dev)** 的云端智能体接进 **Magpie**，在 Cherry Studio、DSH、OpenCode 等客户端里直接对话、派任务。走 OpenHands **官方 Cloud API**，账号里的免费模型和积分都能用。

**0.2.0 起可以读写你电脑上的文件**：云端智能体通过你的客户端自带的工具（读文件、MCP 等）来操作，由客户端在本机执行。

> ⚠️ 登录和对话已有用户反馈可用。本地文件功能用 OpenHands 开源服务端测试通过，**还没有用真实云端账号验证**，遇到问题欢迎提 [Issue](https://github.com/DaBinBinah/OpenHands-bridge/issues)。

### 怎么用（3 步）

1. **安装**：在 Magpie 搜 `openhands-bridge` 安装，或运行 `magpie plugin add openhands-bridge`。
2. **登录**：运行 `magpie plugin login openhands-bridge`，二选一：
   - **浏览器登录（推荐）**：网页上确认授权码即可。
   - **API Key**：在 [API Keys](https://app.all-hands.dev/settings/api-keys) 点 `Create API Key` 新建后粘贴。注意不是「LLM Key」。
3. **选模型**：名字带「（免费）」的是 OpenHands 标为免费的模型，例如 `openhands-bridge/deepseek-v4-flash`；其它模型按量消耗账号积分。通过本插件使用时是否完全不扣积分尚未实测，首次使用请留意积分余额。

### 它和普通模型有什么不同

- 每个新对话会在云端开一个**带沙箱的智能体会话**，它能在沙箱里写代码、跑命令、查资料，再把结果告诉你。
- **首条消息要等沙箱启动**，之后续聊会复用同一个会话。
- **回复按段输出**，不是逐字输出；执行过程显示在「思考」里。
- 每次调用本地工具都要和云端来回一趟，比普通模型慢，适合派任务，不适合当编程工具的主力模型。
- 暂不支持在对话里直接发图片和附件。

### 怎么让它读本地文件

本地文件由**你的客户端**来读，所以客户端必须带有文件工具，并且在对话里打开：

- **Claude Code、Codex、OpenCode、DSH** 等编程客户端：自带文件工具，直接说「读一下 xxx 文件」。
- **Cherry Studio** 等聊天客户端：先添加文件系统类的 MCP 服务，再在对话里启用它。
- 客户端没有开任何工具时，它只能看到云端沙箱，会直接告诉你读不到。

读写文件、运行命令前要不要确认，由你的客户端决定。**读到的内容会发给 OpenHands 云端**，不想这样就关掉「允许使用客户端工具」。

### 四个开关

- **允许使用客户端工具**（默认开）：读写本地文件、使用 MCP 等。
- **显示执行过程**（默认开）
- **只显示免费模型**（默认关）
- **转发系统提示词**（默认关）：用到客户端工具时一定会附带，因为工作目录写在里面。

### 体检 / 排障

```bash
npx -p openhands-bridge openhands-bridge-doctor          # 查：网络、安装、登录、积分
npx -p openhands-bridge openhands-bridge-doctor --chat   # 再用免费模型真实发一条消息
```

### 提醒

- 如果你在 OpenHands 里连接了 GitHub 等账号，云端智能体可能有权限操作那些仓库，派任务时请说清楚。
- 有些客户端会自动发「生成标题」之类的额外请求，每个都会新开一个云端会话，建议关掉或换别的模型。
- 会话会出现在你的 OpenHands 网页里，标题以 `Magpie ·` 开头，不需要的请自行删除。
- 重新生成回复、改写旧消息，或中途增减工具时，会新开一个云端会话并带上之前的对话。
- 账号 Key 只发给 `app.all-hands.dev`，由 Magpie 保存在本机。
- 非官方插件，与 All Hands AI 无关，使用时请遵守 OpenHands 的条款，风险自负。

联系：X [@yedabinbinah](https://x.com/yedabinbinah)

---

## English

Use **[OpenHands Cloud](https://app.all-hands.dev)** agents inside **Magpie** from Cherry Studio, DSH, OpenCode and other clients. Built on the **official Cloud API**, so your account's free models and credits can both be used.

**Since 0.2.0 it can read and write files on your computer**, through the tools your client already has (file tools, MCP and so on). They run locally, in your client.

> ⚠️ Users report that sign-in and chat work. Local file access passes tests against the open-source OpenHands server but **has not been verified with a real cloud account yet**. Please report problems in [Issues](https://github.com/DaBinBinah/OpenHands-bridge/issues).

### Quick Start (3 Steps)

1. **Install**: search `openhands-bridge` in Magpie, or run `magpie plugin add openhands-bridge`.
2. **Sign in**: run `magpie plugin login openhands-bridge` and pick one:
   - **Browser sign-in (recommended)**: confirm the code on the web page.
   - **API key**: create one under [API Keys](https://app.all-hands.dev/settings/api-keys) with `Create API Key` (not the "LLM Key").
3. **Pick a model**: names marked `（免费）` are the ones OpenHands lists as free, e.g. `openhands-bridge/deepseek-v4-flash`. Others use your account credits. Zero cost through this plugin has not been confirmed yet, so watch your balance on first use.

### How it differs from a plain model

- Each new chat starts a **cloud agent conversation with its own sandbox**. It can write code, run commands and report back.
- The first message waits for the sandbox to start; follow-ups reuse the same conversation.
- Replies arrive in blocks, not token by token. Progress shows up as reasoning.
- Every local tool call is a round trip to the cloud, so it is slower than a plain model. Good for delegating tasks, not as the main model of a coding tool.
- Images and attachments in chat are not supported yet.

### Working with local files

Your **client** reads the files, so it needs file tools that are switched on in the chat:

- **Claude Code, Codex, OpenCode, DSH**: built in. Just ask it to read a file.
- **Cherry Studio** and other chat clients: add a file system MCP server and enable it in the chat.
- With no tools enabled, the agent only sees its cloud sandbox and will tell you so.

Your client decides whether to ask before reading, writing or running anything. **Content it reads is sent to OpenHands Cloud.** Turn off "允许使用客户端工具" (client tools) to prevent that.

### Notes

- If you connected GitHub or similar accounts to OpenHands, the cloud agent may be able to act on those repositories.
- Regenerating a reply, editing an earlier message, or changing the enabled tools starts a new cloud conversation that carries the history over.
- Clients that send extra "generate a title" requests open an extra cloud conversation each time.
- Your account key is only sent to `app.all-hands.dev`.
- Unofficial and not affiliated with All Hands AI. Follow the OpenHands terms; use at your own risk.

Diagnostics: `npx -p openhands-bridge openhands-bridge-doctor [--chat]`

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are welcome. Say hi on [X](https://x.com/yedabinbinah) or [open an issue](https://github.com/DaBinBinah/OpenHands-bridge/issues).

- GitHub · [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter) · [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/OpenHands-bridge/issues)。如果这个项目帮到了你，欢迎点个 ⭐。

MIT License
