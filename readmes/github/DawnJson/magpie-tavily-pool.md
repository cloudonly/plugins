# Magpie Tavily Pool

在 Magpie 中集中管理 Tavily API Key，让本机的多个 Agent 共用一个 MCP 地址。更换密钥时，只需在插件里改一次。

Windows-only community plugin for Magpie. Share one local MCP endpoint across agents and manage your own Tavily API keys in one place. This project is independent of Tavily and Magpie.

## 安装 / Quick start

需要 Windows、支持页面插件的 Magpie 和自己的 Tavily API Key。使用 Magpie 启动时不需要另外安装 Node.js 或执行 `npm install`。

1. 打开 Magpie → **插件 → 发现 → 非官方插件 · GitHub**，搜索 `Tavily Pool` 并确认安装。也可以下载本仓库的 ZIP，解压到固定目录，在含有 `package.json` 的目录中打开 PowerShell，执行下方命令。使用本地安装时请保留该目录。

   Install **Tavily Pool** from the unofficial GitHub section in Magpie’s plugin browser. Alternatively, extract the repository ZIP, open PowerShell in the directory containing `package.json` and run:

   ```powershell
   magpie plugin add "$($PWD.Path)"
   ```

2. 打开 Magpie → **Tavily 密钥池 / Tavily Pool** → **添加密钥**。粘贴自己的 Key，多把可用换行分隔。初次安装密钥池为空。

   Open Tavily Pool in Magpie, add your keys (one per line) and copy the MCP URL.

3. 保持 Magpie 运行。在每个本机客户端中添加 **Streamable HTTP** 服务，粘贴插件显示的地址，不填写 API Key。支持 `mcpServers` 配置的客户端可参考：

   Keep Magpie running. Add the displayed URL to each local HTTP MCP client. No client-side Tavily key is needed.

   ```json
   {
     "mcpServers": {
       "tavily": {
         "type": "http",
         "url": "http://127.0.0.1:3438/mcp"
       }
     }
   }
   ```

4. 刷新客户端工具列表。客户端仅支持 stdio 时需自行配置 HTTP 桥接。若端口冲突，在插件设置中修改 `port` 后重启，以页面显示的地址为准。

## 转发与调度

- 直接连接 [Tavily 官方远程 MCP](https://docs.tavily.com/documentation/mcp)。工具列表、参数和结果由上游提供，不重新实现 Search、Extract、Map、Crawl 或 Research，也不替换 Magpie 自带的联网搜索。
- 插件在上游请求中使用池内 API Key，不代理 OAuth 登录。支持 SSE、MCP 会话、`DEFAULT_PARAMETERS` 和 `X-Human-Id`。请求体上限 64 MiB，等待响应头最长 120 秒。
- **均衡轮换**按顺序分配无状态工具请求和新会话；**按序使用**优先选第一把可用密钥。已绑定的会话沿用原密钥。停用、替换或移除密钥后，关联的客户端可能需要重连。
- 对未绑定会话的请求，收到 HTTP 401、429 或 432 后暂时停用该密钥并尝试其他可用密钥。不会重试工具结果中的错误、5xx、网络中断或已经开始的响应流，以减少重复执行。
- 请求计数包含协议握手，不等于消耗的额度。点击「刷新额度」才会查询官方用量接口。同一账户下的不同密钥可能共享额度。

## 隐私与使用范围 / Privacy

**仅适用于可信的单用户电脑。** 本地服务仅监听 `127.0.0.1`，没有独立的本机客户端身份验证。同机其他进程也可访问管理页或消耗额度。不要对外开放、转发端口或共享 Magpie Web 登录。

- 密钥由 Windows 当前用户的 DPAPI 加密后写入 `%LOCALAPPDATA%\MagpieTavilyPool\pool.dpapi`，不存放在插件目录内。加解密使用系统自带的 Windows PowerShell。
- 工具请求发往 `https://mcp.tavily.com/mcp/`，手动额度查询发往 `https://api.tavily.com/usage`。插件不持久化查询和结果，无遥测，不从其他 Agent 导入凭据。
- Only use on a trusted, single-user PC. Other local processes can access the pool. Never expose the port to a network. Keys are encrypted with Windows DPAPI; requests are sent to Tavily.

## 卸载 / Uninstall

先移除客户端的 MCP 条目。若需清除已保存的密钥，先在插件中移除所有密钥。卸载插件本身不会删除加密配置。通过市场安装的用户，在 Magpie 插件页卸载即可。通过本地目录安装的用户，在原安装目录执行：

```powershell
magpie plugin rm "$($PWD.Path)"
```

## 开发

在源码仓库中使用 Node.js 22+ 运行 `npm test`（本地模拟上游）。如需单独调试，可运行 `node index.mjs`，然后打开 `http://127.0.0.1:3438/`。避免与 Magpie 同时启动同一密钥池。

`node test/live.mjs` 对照官方工具定义（需联网）。Windows 集成测试需要 Python、Playwright、Chrome 和 Magpie，在 PowerShell 中运行 `$env:TEST_WEB=1; python test/magpie.py`，会使用隔离的临时用户目录。

界面内置 Public Sans 字体，许可见 [ui/OFL.txt](ui/OFL.txt)。
