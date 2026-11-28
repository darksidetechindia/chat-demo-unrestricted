import { translate, type TranslationMessage } from '../../i18n/index.js'
import { resizeUploadImage } from '../../utils/resizeUploadImage.js'
import { buildGeminiRequest, toGeminiEvents } from './gemini.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
  FileObject,
  FilePurpose,
  MessageStreamEvent,
} from './types.js'

/** 构建期 Gemini API 地址；本地开发支持开发服务器代理 */
export const API_ORIGIN = __API_ORIGIN__
const GEMINI_MODEL = 'gemini-3.6-flash'
const GOOGLE_UPLOAD_API = API_ORIGIN.replace(/\/v1beta$/, '/upload/v1beta')

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

export const request = async (url: string, init: RequestInit): Promise<Response> => {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

const geminiHeaders = (apiKey: string): Record<string, string> => ({
  'x-goog-api-key': apiKey,
})

/** 用 GET /models/{model} 校验 API Key（不产生费用） */
export const verifyApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  await request(`${API_ORIGIN}/models/${GEMINI_MODEL}`, {
    method: 'GET',
    headers: geminiHeaders(apiKey),
    signal,
  })
}

/**
 * 通过 Gemini resumable Files API 上传附件，并等待文件可供 generateContent 使用。
 */
export const uploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const uploadedFile = purpose === null ? await resizeUploadImage(file, signal) : file
  const start = await request(`${GOOGLE_UPLOAD_API}/files`, {
    method: 'POST',
    headers: {
      ...geminiHeaders(apiKey),
      'Content-Type': 'application/json',
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(uploadedFile.size),
      'X-Goog-Upload-Header-Content-Type': uploadedFile.type || 'application/octet-stream',
    },
    body: JSON.stringify({ file: { displayName: file.name } }),
    signal,
  })
  const uploadUrl = start.headers.get('x-goog-upload-url')
  if (!uploadUrl || new URL(uploadUrl).origin !== new URL(API_ORIGIN).origin) {
    throw new ApiError('protocol', 'Gemini did not return a valid resumable upload URL')
  }
  const response = await request(uploadUrl, {
    method: 'POST',
    headers: {
      ...geminiHeaders(apiKey),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
      'Content-Type': uploadedFile.type || 'application/octet-stream',
    },
    body: uploadedFile,
    signal,
  })
  const payload: unknown = await response.json()
  if (!isRecord(payload) || !isRecord(payload.file)) {
    throw new ApiError('protocol', 'Invalid Gemini file response')
  }
  let uploaded = payload.file
  const fileName = typeof uploaded.name === 'string' ? uploaded.name : ''
  const fileUri = typeof uploaded.uri === 'string' ? uploaded.uri : ''
  if (!fileName || !fileUri) {
    throw new ApiError('protocol', 'Invalid Gemini file response')
  }
  const filePath = `${API_ORIGIN}/${fileName}`
  const deadline = Date.now() + 60_000
  while (uploaded.state === 'PROCESSING' && Date.now() < deadline) {
    await waitForFileProcessing(signal)
    const status = await request(filePath, {
      headers: geminiHeaders(apiKey),
      signal,
    })
    const statusPayload: unknown = await status.json()
    if (!isRecord(statusPayload)) {
      throw new ApiError('protocol', 'Invalid Gemini file status response')
    }
    uploaded = isRecord(statusPayload.file) ? statusPayload.file : statusPayload
  }
  if (uploaded.state !== 'ACTIVE') {
    throw new ApiError('protocol', 'Gemini file processing did not complete successfully')
  }
  return {
    id: fileUri,
    type: 'file',
    size_bytes: Number(uploaded.sizeBytes) || uploadedFile.size,
    created_at: new Date().toISOString(),
    filename: typeof uploaded.displayName === 'string' ? uploaded.displayName : file.name,
    mime_type:
      typeof uploaded.mimeType === 'string'
        ? uploaded.mimeType
        : uploadedFile.type || 'application/octet-stream',
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const waitForFileProcessing = (signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, 500)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

/** DELETE /v1beta/files/{file_id} */
export const deleteFile = async (apiKey: string, fileId: string): Promise<void> => {
  let filePath = fileId
  if (fileId.startsWith('http')) {
    const fileUrl = new URL(fileId)
    if (fileUrl.origin !== new URL(API_ORIGIN).origin) {
      throw new ApiError('protocol', 'Invalid Gemini file URI')
    }
    filePath = fileUrl.pathname.replace(/^\/v1beta\//, '')
  }
  filePath = filePath.replace(/^files\//, '')
  await request(`${API_ORIGIN}/files/${encodeURIComponent(filePath.replace(/^files\//, ''))}`, {
    method: 'DELETE',
    headers: geminiHeaders(apiKey),
  })
}

/**
 * POST Gemini generateContent and adapt its completed response to the app's message events.
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const model = body.model.replace(/^models\//, '')
  const response = await request(`${API_ORIGIN}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: {
      ...geminiHeaders(apiKey),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(buildGeminiRequest(body)),
    signal,
  })
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new ApiError('protocol', 'Gemini returned an invalid JSON response')
  }
  try {
    for (const event of toGeminiEvents(payload, model)) {
      yield event
    }
  } catch (error) {
    if (error instanceof ApiError) {
      throw error
    }
    throw new ApiError('protocol', error instanceof Error ? error.message : String(error))
  }
}
