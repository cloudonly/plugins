# Adaption Labs for Magpie

把 [Adaption Labs](https://adaptionlabs.ai/) 接到 [Magpie](https://usemagpie.ai/)。登录后，插件会按当前 API 密钥读取可用模型和推理栈，无需手填模型 ID。

## 安装

将仓库克隆或解压到运行 Magpie 的机器上，进入项目目录执行以下命令。插件没有第三方运行依赖。Magpie 会从这个目录加载插件，请保留它。

```sh
magpie plugin add ./
```

## 登录

在 Magpie 的「供应商」中添加 **Adaption Labs**。

- **已有 API 密钥**，直接粘贴并点「登录」。已有账号也可以直接前往 [API keys](https://adaptionlabs.ai/app/settings?tab=api_keys) 创建密钥。
- **首次注册**，点「获取密钥」并确认打开[注册页](https://adaptionlabs.ai/app/auth/referral?ref=295d1eb1255df302ff8bccf5)。注册后，在 Adaption 的 **Settings → API keys** 创建密钥，复制并粘贴回 Magpie。

也可以运行 `magpie plugin login adaptionlabs`。终端会提示输入 API 密钥。

密钥由 Magpie 管理。

## 选择模型

插件使用官方 [模型列表](https://docs.adaptionlabs.ai/api/resources/models/methods/list/) 返回的 ID。默认使用 Responses API，已知的托管模型也支持直接调用 Chat Completions。推理栈保留 `stack/<slug>` 形式的 ID。模型列表变化后，可在 Magpie 中刷新。

如果没有看到模型，请检查密钥所属组织的模型权限。遇到 `401` 时请核对密钥，遇到 `429` 时请等待限流解除后重试。

## 开发

使用 Node.js 20 或更高版本运行 `node --test`。测试在本地模拟网络响应，无需账号或密钥。
