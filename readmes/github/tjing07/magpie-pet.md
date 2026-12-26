# Magpie Pet（Magpie 桌面萌宠插件）

真正的 **Magpie 插件**（`page + service + hooks` + 原生 Windows WebView2 透明悬浮窗，**零 Python 依赖**）：

- **60 FPS 活体骨骼小老虎**：圆耳、「王」字额纹、虎纹长尾与 4 款毛色皮肤（奶糖·奶油虎 / 云朵·白虎 / 墨影·紫墨虎 / 柚子·金橘虎）；全屏目光追随光标、自然眨眼与抖耳、11 种 Agent 实时动画（敲发光机械键盘、写代码星光气泡、挥手提醒、叼旋转齿轮跑动、开心跳起闪吊牌、耷拉耳朵、红牌抖动、躺平睡觉 `0%` 等）。
- **轻量点击交互**：单击萌宠在头顶弹出紧凑额度卡片（仅展示启用且有额度的供应商），点击任意卡片切换吊牌绑定，鼠标移出卡片与萌宠自动收起；滑过头顶可撸虎冒爱心，双击蹦跳，左键拖动，右键切换皮肤与演示动作。
- **Magpie 侧边栏控制面板**：在 Magpie 左侧边栏打开「桌面萌宠」即可换肤、开关悬浮窗、置顶、调刷新间隔、演示动作、给余额型供应商设置总预算。
- **Gateway Hook 实时状态**：只读 `onRequest` / `onResponse` 钩子，绝不改写任何请求。
- **本地隐私隔离**：偏好、Token 与会话均保存在用户本机目录（`%LOCALAPPDATA%\MagpiePet\`、`~/.openclaw/`），不随插件代码存储或上传。

## 安装到 Magpie

仅支持 Windows（原生 WebView2 悬浮窗，`package.json` 声明 `os: ["win32"]`）。

```powershell
magpie plugin add tjing07/magpie-pet        # 从 GitHub 安装
magpie plugin add <本地插件目录路径>          # 直接加载本地目录，不做安装
```

在 Magpie 里也可以从 **插件 → 发现 → 非官方插件 · GitHub** 搜到并点安装。

管理命令：

```powershell
magpie plugin list
magpie plugin off <名字或路径>
magpie plugin on <名字或路径>
magpie plugin rm <名字或路径>
```

## 目录结构

- `package.json` / `icon.svg`：Magpie 插件清单（`magpie.page` + `magpie.hooks`）
- `index.mjs` / `hooks.mjs`：Magpie `plugin-host` 入口与只读网关钩子
- `lib/`：`state.mjs`（状态与额度聚合）、`desktop.mjs`（原生桌面进程托管）、`server.mjs`（`127.0.0.1:38425` 控制服务）、`sso-cloud.mjs`（可选本机配置驱动的 SSO 云空间额度适配）
- `page/`：`cat-rig.js`（60 FPS 小老虎骨骼引擎）、`pet.*`（透明悬浮窗页面）、`entry.*` / `ui.*`（Magpie 侧边栏页面）
- `desktop-host/` & `bin/magpie-pet-desktop.exe`：Go + Windows WebView2 透明无边框桌面宿主机源码与可执行文件
