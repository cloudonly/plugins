# Step Code · 喜鹊插件

在喜鹊（Magpie）中连接 Step Code 桌面端与阶跃套餐。直接选模型聊天，在同一张额度卡查看**套餐**和**赠额**的剩余金额。

![套餐和赠额双环示意图，使用模拟金额](preview.png)

<p align="center">
  <a href="https://github.com/STARsyx5/magpie-step-code/archive/refs/heads/main.zip"><strong>下载插件</strong></a>
  · <a href="#安装与升级">安装与升级</a>
  · <a href="#登录与使用">登录与使用</a>
  · <a href="#额度与搜索">额度与搜索</a>
</p>

## 安装与升级

请先安装喜鹊和 [Step Code 桌面端](https://platform.stepfun.com/step-code)。以下命令在 Windows PowerShell、喜鹊 0.1.8045 和 Step Code 1.1.3 上验证。

**首次安装**　在 PowerShell 执行下面的命令，保留克隆的目录。

```powershell
git clone https://github.com/STARsyx5/magpie-step-code.git
cd magpie-step-code
magpie plugin add (Get-Location).Path
magpie plugin login stepfun-plan 1
```

也可下载源码压缩包，在解压后包含 `package.json` 的目录执行最后两条命令。

**从旧版升级**　在原仓库目录执行 `git pull --ff-only`，使用压缩包安装时将新版文件覆盖到原安装目录。重启喜鹊后执行 `magpie plugin login stepfun-plan 1` 连接桌面端。若此前另外安装过独立插件，请在喜鹊的插件列表中移除旧安装项。

登录后，在 [Step Code 桌面端](https://platform.stepfun.com/step-code) 打开一个会话，让扩展加载。若桌面端已在运行，可从托盘完全退出后重新启动。使用桌面端账号时请保持应用运行。

## 登录与使用

在喜鹊里选择 **Step Code**，再选择 Step 5 等模型。新版沿用 `stepfun-plan` 标识，原有套餐模型、路由组和客户端配置可继续使用。曾手动配置 `stepcode/step-5` 的客户端请改用 `stepfun-plan/step-5`。

| 操作 | 命令 |
| --- | --- |
| 连接本机桌面账号，首次使用时打开登录页 | `magpie plugin login stepfun-plan 1` |
| 浏览器登录国内站 | `magpie plugin login stepfun-plan 2` |
| 浏览器登录国际站 | `magpie plugin login stepfun-plan 3` |
| 连接或更换阶跃套餐密钥 | `magpie plugin login stepfun-plan 4` |
| 查询套餐与赠额 | `magpie quota stepfun-plan` |
| 查看可选模型 | `magpie models` |

桌面登录和套餐密钥保存在同一个喜鹊账号中。可按任意顺序连接，使用同一阶跃账号可让用量信息与实际调用对应。更换账号时，请同步更新两种登录方式。

## 额度与搜索

- **套餐和赠额**各显示一个环。按 100 万积分折合人民币 1 元展示剩余金额与总额。多笔有效赠额合并计算，过期和未生效的赠额自动排除。进度按原始积分计算，金额保留两位小数。上方示意图使用模拟数据，实际样式随喜鹊主题和显示设置变化。
- **自动领取福利**　连接桌面账号、刷新额度或发起桌面对话时，插件会检查活动，自动领取官方标记为可领的体验额度和被邀新人礼。同一进程中每个账号每五分钟最多检查一次。需要实名、填写邀请码或完成首次调用时，请先在 Step Code 完成。邀请人奖励由平台自动发放，到账金额计入赠额环。
- **赠额到期提醒**　在喜鹊的 Step Code 设置页打开「赠额提醒」，可关闭通知或改成提前若干分钟、小时或天，默认提前 24 小时。点击「保存设置」生效。请保持喜鹊运行，并允许 Windows 发送喜鹊通知。到时会重新查询余额，按本地时间显示到期时间和剩余金额。同时到期的赠额合并提醒一次，已过期或用完的赠额跳过。重新启动喜鹊时会补发仍在提醒期内的通知。
- 对话统一优先通过 Step Code 桌面端使用可用活动积分。余额用完或桌面端缺少该模型时，已连接的套餐会接手。额度查询失败、账号不匹配或桌面端离线时，请求暂停。实际计费由阶跃平台结算。
- 仅连接套餐密钥时，模型调用直接使用套餐。联网搜索及独立语音等非对话接口也使用套餐密钥。
- 设置页可修改套餐显示名和联网搜索结果数（1 至 20 条，默认 8 条）。

<details>
<summary>本机数据、故障排查与卸载</summary>

Step Code 管理桌面登录凭据。喜鹊保存桌面账号指纹及用户选填的套餐密钥。桌面扩展只监听 `127.0.0.1`，启动时生成随机端口和连接密钥，记录在用户目录的 `.stepcode/magpie-desktop.json`。请将本机凭据、用量账本、连接文件和个人设置留在用户目录。

- 桌面端安装在自定义目录时，可设置环境变量 `MAGPIE_STEPCODE_DIR` 指向含 `StepCode.exe` 的目录，然后重启喜鹊。
- 解除绑定可执行 `magpie plugin logout stepfun-plan`。卸载时，在喜鹊移除插件，退出桌面端后移除用户目录里的 `.stepcode/agent/extensions/magpie-stepcode.js` 和 `.stepcode/magpie-desktop.json`。

</details>

<details>
<summary>离线测试</summary>

在插件目录使用 Node.js 运行。测试使用示例数据。

```powershell
node test/stepcode.mjs
node test/usage.mjs
node test/quota.mjs
node test/reminders.mjs
node test/retry.mjs
node test/search.mjs
```

</details>

这是社区维护的插件。Step Code 图标取自桌面端 1.1.3 的 `resources/tray.ico`，用于标识所连接的产品。
