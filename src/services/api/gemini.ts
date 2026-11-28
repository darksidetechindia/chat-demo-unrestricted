import type {
  AssistantBlockParam,
  ClientToolDefinition,
  CreateMessageRequest,
  MessageParam,
  MessageStreamEvent,
  MessageUsage,
} from './types.js'

type GeminiPart =
  | { text: string }
  | { fileData: { mimeType: string; fileUri: string } }
  | { functionCall: { name: string; args: Record<string, unknown>; id?: string } }
  | {
      functionResponse: {
        name: string
        response: { result: string }
        id?: string
      }
    }

type GeminiContent = { role: 'user' | 'model'; parts: GeminiPart[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const isClientTool = (
  value: NonNullable<CreateMessageRequest['tools']>[number]
): value is ClientToolDefinition => 'input_schema' in value

const jsonObject = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : {}

const toAssistantParts = (
  blocks: AssistantBlockParam[],
  functionNames: Map<string, string>
): GeminiPart[] =>
  blocks.flatMap((block): GeminiPart[] => {
    switch (block.type) {
      case 'text':
        return block.text ? [{ text: block.text }] : []
      case 'thinking':
        return block.thinking ? [{ text: block.thinking }] : []
      case 'tool_use':
        functionNames.set(block.id, block.name)
        return [
          {
            functionCall: {
              name: block.name,
              args: jsonObject(block.input),
              id: block.id,
            },
          },
        ]
      case 'server_tool_use':
        return [{ text: `[Previous tool call: ${block.name} ${JSON.stringify(block.input)}]` }]
      case 'web_search_tool_result':
        return [
          {
            text: block.content
              .filter((item) => item.type === 'web_search_result')
              .map((item) => `${item.title}: ${item.url}\n${item.snippet}`)
              .join('\n\n'),
          },
        ]
      case 'web_fetch_tool_result':
        return [
          {
            text:
              block.content.type === 'web_fetch_result'
                ? `${block.content.content.title ?? block.content.url}\n${block.content.url}`
                : `[Page fetch failed: ${block.content.error_code}]`,
          },
        ]
      default:
        return []
    }
  })

const toUserParts = (
  content: string | Extract<MessageParam, { role: 'user' }>['content'],
  functionNames: Map<string, string>
): GeminiPart[] => {
  if (typeof content === 'string') {
    return content ? [{ text: content }] : []
  }
  return content.flatMap((block): GeminiPart[] => {
    if (block.type === 'text') {
      return block.text ? [{ text: block.text }] : []
    }
    if (block.type === 'image' || block.type === 'document') {
      return [
        {
          fileData: {
            mimeType:
              block.source.mime_type ??
              (block.type === 'image' ? 'image/jpeg' : 'application/octet-stream'),
            fileUri: block.source.file_id.startsWith('http')
              ? block.source.file_id
              : `https://generativelanguage.googleapis.com/v1beta/${block.source.file_id}`,
          },
        },
      ]
    }
    if (block.type !== 'tool_result') {
      return []
    }
    const name = functionNames.get(block.tool_use_id)
    return name
      ? [
          {
            functionResponse: {
              name,
              response: { result: block.content },
              id: block.tool_use_id,
            },
          },
        ]
      : [{ text: block.content }]
  })
}

const toContents = (messages: MessageParam[]): GeminiContent[] => {
  const contents: GeminiContent[] = []
  const functionNames = new Map<string, string>()
  let pendingReminder = ''
  for (const message of messages) {
    if (message.role === 'latest_reminder') {
      pendingReminder = [pendingReminder, message.content].filter(Boolean).join('\n\n')
      continue
    }
    if (message.role === 'assistant') {
      const parts = toAssistantParts(message.content, functionNames)
      if (parts.length) {
        contents.push({ role: 'model', parts })
      }
      continue
    }
    const parts = toUserParts(message.content, functionNames)
    if (pendingReminder) {
      parts.unshift({ text: `Context update:\n${pendingReminder}` })
      pendingReminder = ''
    }
    if (parts.length) {
      contents.push({ role: 'user', parts })
    }
  }
  return contents
}

export const buildGeminiRequest = (body: CreateMessageRequest): Record<string, unknown> => {
  const tools = body.tools ?? []
  const functionDeclarations = tools.filter(isClientTool).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.input_schema,
  }))
  const geminiTools: Record<string, unknown>[] = []
  if (functionDeclarations.length) {
    geminiTools.push({ functionDeclarations })
  }
  if (tools.some((tool) => !isClientTool(tool) && tool.type === 'deepseek_web_search')) {
    geminiTools.push({ googleSearch: {} })
  }
  const toolChoice = body.tool_choice
  const functionCallingConfig = toolChoice
    ? {
        mode: toolChoice.type === 'auto' ? 'AUTO' : 'ANY',
        ...(toolChoice.type === 'tool' ? { allowedFunctionNames: [toolChoice.name] } : {}),
      }
    : undefined
  const thinkingLevel =
    body.reasoning_effort === 'low'
      ? 'LOW'
      : body.reasoning_effort === 'high' || body.reasoning_effort === 'max'
        ? 'HIGH'
        : 'MEDIUM'
  return {
    ...(body.system ? { systemInstruction: { parts: [{ text: body.system }] } } : {}),
    contents: toContents(body.messages),
    ...(geminiTools.length ? { tools: geminiTools } : {}),
    ...(functionCallingConfig
      ? { toolConfig: { functionCallingConfig } }
      : {}),
    generationConfig: {
      ...(body.temperature === undefined ? {} : { temperature: body.temperature }),
      ...(body.top_p === undefined ? {} : { topP: body.top_p }),
      ...(body.max_tokens === undefined ? {} : { maxOutputTokens: body.max_tokens }),
      ...(body.thinking.type === 'enabled' && body.reasoning_effort !== undefined
        ? { thinkingConfig: { includeThoughts: true, thinkingLevel } }
        : {}),
    },
  }
}

const readUsage = (value: unknown): MessageUsage | undefined => {
  if (!isRecord(value)) {
    return undefined
  }
  const input = value.promptTokenCount
  const output = value.candidatesTokenCount
  const cached = value.cachedContentTokenCount ?? 0
  if (
    typeof input !== 'number' ||
    typeof output !== 'number' ||
    typeof cached !== 'number'
  ) {
    return undefined
  }
  return {
    input_tokens: input,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
    output_tokens: output,
  }
}

const readCandidate = (payload: unknown): Record<string, unknown> | null => {
  if (!isRecord(payload) || !Array.isArray(payload.candidates)) {
    return null
  }
  const candidate = payload.candidates[0]
  return isRecord(candidate) ? candidate : null
}

export const toGeminiEvents = (
  payload: unknown,
  model: string
): MessageStreamEvent[] => {
  const candidate = readCandidate(payload)
  if (!candidate) {
    throw new Error('Gemini returned no candidate content')
  }
  const content = candidate.content
  const parts =
    isRecord(content) && Array.isArray(content.parts)
      ? content.parts.filter(isRecord)
      : []
  const usage = isRecord(payload) ? readUsage(payload.usageMetadata) : undefined
  const events: MessageStreamEvent[] = [
    {
      type: 'message_start',
      message: { id: `gemini-${Date.now()}`, model, ...(usage ? { usage } : {}) },
    },
  ]
  let index = 0
  let hasFunctionCall = false
  for (const part of parts) {
    if (typeof part.text === 'string' && part.text) {
      if (part.thought === true) {
        events.push(
          {
            type: 'content_block_start',
            index,
            content_block: { type: 'thinking', thinking: '', signature: '' },
          },
          {
            type: 'content_block_delta',
            index,
            delta: { type: 'thinking_delta', thinking: part.text },
          },
          { type: 'content_block_stop', index }
        )
      } else {
        events.push(
          { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index, delta: { type: 'text_delta', text: part.text } },
          { type: 'content_block_stop', index }
        )
      }
      index++
    }
    if (isRecord(part.functionCall)) {
      const call = part.functionCall
      const name = typeof call.name === 'string' ? call.name : ''
      if (!name) {
        continue
      }
      hasFunctionCall = true
      const id = typeof call.id === 'string' ? call.id : `call-${index}`
      const args = JSON.stringify(jsonObject(call.args))
      events.push(
        {
          type: 'content_block_start',
          index,
          content_block: { type: 'tool_use', id, name, input: {} },
        },
        {
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: args },
        },
        { type: 'content_block_stop', index }
      )
      index++
    }
  }
  const finishReason = candidate.finishReason
  const stopReason =
    finishReason === 'MAX_TOKENS'
      ? 'max_tokens'
      : finishReason === 'SAFETY' || finishReason === 'RECITATION'
        ? 'refusal'
        : hasFunctionCall
          ? 'tool_use'
          : 'end_turn'
  events.push(
    {
      type: 'message_delta',
      delta: {
        stop_reason: stopReason,
        stop_sequence: null,
        ...(stopReason === 'refusal'
          ? { stop_details: { type: 'refusal', category: null, explanation: null } }
          : {}),
      },
      ...(usage ? { usage } : {}),
    },
    { type: 'message_stop' }
  )
  return events
}
