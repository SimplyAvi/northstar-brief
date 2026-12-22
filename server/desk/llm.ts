import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

export interface ModelConfig {
  baseUrl: string
  model: string
  apiKey: string
}

export const defaultModelConfig = (): ModelConfig => ({
  baseUrl: process.env.DESK_MODEL_URL ?? 'http://127.0.0.1:11434/v1',
  model: process.env.DESK_MODEL ?? 'qwen3.8:27b',
  apiKey: process.env.DESK_MODEL_KEY ?? 'ollama',
})

export interface ChatMessage { role: 'system' | 'user'; content: string }

/** The one place the model is reached; any OpenAI-compatible endpoint works, and tests pass a recorded reply instead. */
export interface ModelClient {
  readonly model: string
  completeJson(messages: ChatMessage[], schemaName: string, schema: object): Promise<unknown>
}

const MODEL_TIMEOUT_MS = 15 * 60_000

const duration = (ms: number) => (ms % 60_000 === 0 ? `${ms / 60_000} minutes` : `${ms / 1000} seconds`)

/**
 * Posts with Node's http client, not fetch: fetch (undici) stops waiting for response headers after 300 seconds, and a
 * non-streamed completion sends its headers only once the whole answer is written, so a model busy for over five
 * minutes would fail. Here `timeoutMs` is the only limit on the wait.
 */
function postJson(url: URL, headers: Record<string, string>, body: string, timeoutMs: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    // A fresh agent per call keeps the shared agent's 5-second socket timeout, meant for idle pooled sockets, off a long wait.
    const req = send(url, { method: 'POST', headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) }, agent: false }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }) })
      res.on('error', fail)
    })
    const timer = setTimeout(() => req.destroy(new Error(`Model did not answer within ${duration(timeoutMs)}`)), timeoutMs)
    function fail(error: Error) { clearTimeout(timer); reject(error) }
    req.on('error', fail)
    // Nothing crosses the connection while the model works, so TCP keepalive stops a router or proxy dropping it as idle.
    req.on('socket', (socket) => socket.setKeepAlive(true, 60_000))
    req.end(body)
  })
}

export function openAiCompatibleClient(config: ModelConfig, timeoutMs = MODEL_TIMEOUT_MS): ModelClient {
  return {
    model: config.model,
    async completeJson(messages, schemaName, schema) {
      const reply = await postJson(
        new URL(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`),
        { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
        JSON.stringify({
          model: config.model,
          messages,
          temperature: 0.3,
          response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } },
        }),
        timeoutMs,
      )
      if (reply.status < 200 || reply.status > 299) throw new Error(`Model endpoint answered ${reply.status}`)
      const body = JSON.parse(reply.body) as { choices?: Array<{ message?: { content?: string } }> }
      const content = body.choices?.[0]?.message?.content
      if (!content) throw new Error('Model returned no content')
      return JSON.parse(content.replace(/<think>[\s\S]*?<\/think>/g, '').trim())
    },
  }
}
