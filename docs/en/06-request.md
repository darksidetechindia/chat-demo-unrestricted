# 6. What the request contains

Cloud chat uses Google's Gemini `generateContent` endpoint directly. The API key is sent in the `x-goog-api-key` header, never in the URL or request body.

```http
POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent
Content-Type: application/json
x-goog-api-key: <key entered in Settings>
```

The simplest request body is:

```json
{
  "systemInstruction": {
    "parts": [{ "text": "The assembled system prompt" }]
  },
  "contents": [
    { "role": "user", "parts": [{ "text": "Hello" }] }
  ],
  "generationConfig": {
    "temperature": 1,
    "topP": 1
  }
}
```

`generateContent` returns the completed answer as JSON; the app adapts its candidate parts and usage metadata into the existing chat events. It does not use Gemini's separate `streamGenerateContent` endpoint. The built-in cloud model is `gemini-3.6-flash`; other Gemini model IDs can be fetched from Google's models endpoint.

The chat store uses an internal message format for history and tools. Before sending, the adapter converts it to Gemini's `user` / `model` roles and `parts`:

- The app's `latest_reminder` context is folded into the following user message; Gemini never receives this custom role.
- Browser/workspace functions become `tools[].functionDeclarations`; forced function mode becomes `toolConfig.functionCallingConfig`.
- The app's search switch adds Gemini's `googleSearch` tool. Google grounding data remains part of the generated answer.
- Attachments are uploaded with Gemini's Files API and referenced as `fileData.fileUri` parts.
- Gemini text, thought, function-call, finish-reason and usage fields are translated into the app's established reply events.
- Session titles are generated locally from the first user message. Legacy DeepSeek-only fields such as `safety_check` and server title generation are not sent.

API keys are entered in Settings and saved in this browser's existing localStorage setting. Requests go directly from the browser to `generativelanguage.googleapis.com`; the app has no proxy or relay service. Do not put an API key in source code, a URL, or exported chat history.
