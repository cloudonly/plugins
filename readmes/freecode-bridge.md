<p align="center">
  <img src="https://raw.githubusercontent.com/DaBinBinah/freecode-bridge/main/page/icon.png" width="96" height="96" alt="freecode-bridge">
</p>
<h1 align="center">freecode-bridge</h1>

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

## 项目说明

12 月 25 号上线的 V1.0 版本，这个反代插件保留了广告功能，因为广告是 Freecode 的收入来源。

12 月 29 号，创始人在推特直接联系了我。我们沟通下来，我觉得这个人也很真诚。因为虽然说也有广告，但是广告不是在客户端直接呈现的话，广告主这边是不会给他广告费用的。所以今天开始，把这个插件改成 MCP 调用方式。MCP 与反代不一样，MCP 工具是模拟网页操作 AI。

## 简介

用自己的 [Freecode](https://freecode.sh) 桌面端，给 Magpie 里的 Claude Code、Codex 等编程软件回答问题。

> **Unofficial plugin.** It runs a local MCP server. A chat in your own Freecode desktop app picks up tasks from it and hands back the answers. Sign-in, quota and sponsor cards stay in the official app.

从 0.5.0 起，插件改为 MCP 方式。旧版直接请求 Freecode 接口，现在会被拒绝并返回 `desktop_client_required`（要求使用官方桌面端）。

## 工作方式

```text
编程软件 → Magpie → freecode-bridge（本机） ⇄ MCP ⇄ Freecode 桌面端里的对话
```

1. 编程软件的请求在插件里排队，成为一个任务。
2. Freecode 对话通过 MCP 工具领取任务，写好回答后交回。
3. 需要读写文件或运行命令时，对话会请求编程软件提供的工具，由编程软件执行。

插件不读取 Freecode 的登录信息，也不直接请求 Freecode 的接口。

## 安装和连接

需要先安装并登录 [Freecode 桌面端](https://freecode.sh/download)。

1. **安装插件**，然后登录，提示输入时填 `local`：

   ```bash
   magpie plugin add freecode-bridge
   magpie plugin login freecode
   ```

   从旧版升级的用户也需要重新登录一次。
2. **打开控制台**：点 Magpie 侧边栏的 **freecode-bridge**。
3. **添加 MCP**：在 Freecode 的 Plugins 里选 **Add MCP server**，类型选 HTTP，填入控制台显示的 Name 和 Server URL，Bearer token 留空。只需添加一次。
4. **发送启动语**：在 Freecode 新建对话，选好模型，发送控制台里的启动语。控制台显示“已连接”后就能用了。
5. **选择模型**：在 Magpie 里选 `freecode/desktop`。

`freecode/desktop` 使用的是 Freecode 对话里选中的模型，要换模型请在 Freecode 里换。旧的 `freecode/free` 等名称不再列出。

### 不经过 Magpie

控制台第 3 步里有 OpenAI 兼容的接口地址和 API Key，可以填到 Cherry Studio 等软件。没有 Magpie 时，在插件目录运行 `npm start` 即可启动本机服务。

## 使用须知

- **请用空文件夹，并选择 Ask for approval。** 任务内容来自你的编程软件。启动语要求 Freecode 不用自己的文件和终端工具，但模型不一定每次都遵守。
- **等待也会消耗额度。** 对话每等约 20 秒就要向模型确认一次。连续空闲 10 分钟后它会自动停下，发送“继续”即可恢复。
- **回答不是逐字出现的。** 每段内容写完后才会一起送到编程软件。
- **一个对话一次处理一个任务。** 需要同时处理多个任务时，可以多开几个对话并分别发送启动语。
- **只支持文字。** 图片和文件会替换成一行说明。
- **用量是估算值。** Freecode 不提供实际 token 数。剩余额度请在 Freecode 里查看。
- Freecode [条款](https://freecode.sh/terms)允许通过受支持的功能进行普通自动化，禁止屏蔽或绕过广告、轮换账号和转售。本插件是非官方项目，请只用自己的一个账号，风险自担。

## 常见问题

**提示“Freecode 桌面端没有对话在接任务”（503）**
对话没有启动、已停下，或 Freecode 已退出。在原来的对话里发送“继续”，或新建对话重新发送启动语。

**提示“Freecode 对话长时间没有交回结果”（504）**
对话领取任务后 5 分钟没有动静。请到 Freecode 里看它是否停在审批、赞助卡片或额度提示上。

**Freecode 说找不到 MCP 服务**
确认连接器名称是 `freecode-bridge` 且已启用，并确认 Magpie 正在运行。

**端口被占用**
默认端口是 14336。在插件选项里修改 `port` 并重载插件后，需要把控制台显示的新地址重新填到 Freecode。

## 安全

- 服务只监听 `127.0.0.1`，并校验 Host、来源和密钥。
- MCP 地址里含有随机密钥，请勿分享。密钥保存在 `~/.config/freecode-bridge/state.json`，仅本人可读。
- MCP 只提供三个工具：`next_task`、`read_task` 和 `submit_result`，不能读写文件或运行命令。
- 提示词和相关代码会发给 Freecode 及其模型服务。请勿发送密钥等敏感信息，并留意账号的 Data licensing 设置。

## 开发

无第三方依赖，无需构建，Node ≥ 18。

```bash
npm test
```

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are welcome. Say hi on [X](https://x.com/yedabinbinah) or [open an issue](https://github.com/DaBinBinah/freecode-bridge/issues).

- GitHub · [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter) · [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/freecode-bridge/issues)。如果这个项目帮到了你，欢迎点个 ⭐。

## License

MIT
