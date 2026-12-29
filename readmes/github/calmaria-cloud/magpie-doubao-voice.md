# Magpie 豆包语音插件

独立的 Doubao Voice 豆包语音供应商插件，给 Magpie 提供 OpenAI 兼容的语音合成和一句话语音识别。

它使用豆包语音独立 API Key，不使用火山方舟 Coding Plan 或 Agent Plan。首个版本支持：

- doubao-seed-tts-3.0，团子等豆包语音 3.0 音色，HTTP JSONL 流式音频
- doubao-seed-asr-2.0，小时版一句话识别，WebSocket 二进制协议

实时全双工语音模型、录音文件识别和豆包语音识别 2.5 暂不伪装成已支持的模型。官方的一句话识别接口文档目前列出 volc.seedasr.sauc.duration 和 volc.seedasr.sauc.concurrent 对应 2.0 资源，后续会按稳定的公开协议单独适配。

## 安装

在 Magpie 管理机上执行：

    magpie plugin add github:calmaria-cloud/magpie-doubao-voice
    magpie plugin login doubao-voice --no-open

然后在 Magpie 的供应商页面选择“豆包语音 · Doubao Voice”，完成 API Key 登录并开启要用的模型。

在 Windows、Linux 或 macOS 上运行 Magpie 均由 Magpie 自己提供 Bun 运行时。插件只依赖标准 Web API 和 Node/Bun 内置模块。

## 在 Magpie 中调用

插件把模型放在 Magpie 的语音模型列表中，客户端使用标准接口：

    curl "$MAGPIE_BASE/v1/audio/speech"       -H "Authorization: Bearer $MAGPIE_KEY"       -H "Content-Type: application/json"       -d '{"model":"doubao-voice/doubao-seed-tts-3.0","input":"你好，我是小澪","voice":"multi_female_tuanzi_v3_uranus_bigtts","response_format":"pcm","sample_rate":16000}'

识别使用标准 multipart：

    curl "$MAGPIE_BASE/v1/audio/transcriptions"       -H "Authorization: Bearer $MAGPIE_KEY"       -F model=doubao-voice/doubao-seed-asr-2.0       -F file=@utterance.wav       -F language=zh

response_format 支持 mp3、pcm、opus 和 wav。wav 会在插件本地为 PCM 添加 WAV 头。TTS 默认 24 kHz，PCM 可显式指定 16 kHz。插件不保存音频、文字或上游响应。

## 认证与隐私

API Key 只由 Magpie 的插件认证存储提供给插件。请求只发往火山语音官方端点：

- TTS voice.cn-beijing.volces.com/api/v3/text-to-speech
- ASR openspeech.bytedance.com/api/v3/sauc/bigmodel_nostream

插件不会打印 Key，不会把上游错误正文返回给客户端，也不会把音频和文字写入日志。Magpie 的用量和路由记录仍由 Magpie 自己控制。

## 开发

    npm test

测试只使用本地假的 JSONL、WebSocket 和音频包，不访问云端，也不需要 API Key。

## 许可

MIT

## 官方参考

- [豆包语音产品动态](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh)
- [一句话语音识别](https://docs.volcengine.com/docs/zh/doubao-voice/unidirectional-streaming-automatic-speech-recognition-websocket.md)
- [豆包语音合成 3.0](https://docs.volcengine.com/docs/zh/doubao-voice/seed-tts-3-0-http-streaming.md)
- [Magpie 插件说明](https://usemagpie.ai/docs/zh/plugins)

版本 0.1.0 的设计目标是使用稳定的独立豆包语音 API。火山方舟的模型、账号和计费体系与豆包语音独立服务不同，本插件不会把两者合并。
