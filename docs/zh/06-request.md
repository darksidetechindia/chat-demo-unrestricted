# 6. 请求里实际发送什么

云端对话直接调用 Google Gemini `generateContent` 接口。API Key 放在 `x-goog-api-key` 请求头中，不放入 URL 或请求体。

```http
POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent
Content-Type: application/json
x-goog-api-key: <在设置中填写的密钥>
```

最简单的请求体如下：

```json
{
  "systemInstruction": {
    "parts": [{ "text": "组装后的系统提示词" }]
  },
  "contents": [
    { "role": "user", "parts": [{ "text": "你好" }] }
  ],
  "generationConfig": {
    "temperature": 1,
    "topP": 1
  }
}
```

`generateContent` 以 JSON 返回完整回复；客户端把候选内容和用量元数据转换成聊天界面现有的事件格式，不调用 Gemini 单独的 `streamGenerateContent` 接口。内置云端模型为 `gemini-3.6-flash`，也可从 Google 的模型列表读取其他 Gemini 模型。

聊天状态使用内部消息格式保存历史与工具；发送前由适配层转换为 Gemini 的 `user` / `model` 角色和 `parts`：

- 应用内部的 `latest_reminder` 会合并进后续用户消息，Gemini 不会收到这个自定义角色。
- 浏览器 / 工作区工具转换为 `tools[].functionDeclarations`；强制工具模式转换为 `toolConfig.functionCallingConfig`。
- 开启搜索后添加 Gemini 的 `googleSearch` 工具；Google 的 grounding 信息由模型响应返回。
- 附件通过 Gemini Files API 上传，并以 `fileData.fileUri` 形式引用。
- Gemini 的文本、思考、函数调用、结束原因和用量会转换为应用现有的回复事件。
- 会话标题由客户端根据首条用户消息生成；DeepSeek 专属的 `safety_check`、服务端标题等字段不会发送。

API Key 在设置中输入，并沿用浏览器 localStorage 保存。请求由浏览器直接发送至 `generativelanguage.googleapis.com`，应用没有代理或中转服务。不要把密钥写入源代码、URL 或导出的聊天记录。
