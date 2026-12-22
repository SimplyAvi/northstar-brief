import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ChatMessage } from './llm.ts'
import { recordedModel } from './seed.ts'

interface ChatRequest { model: string; messages: ChatMessage[]; response_format: { json_schema: { name: string } } }

function chatRequest(text: string): ChatRequest | null {
  try {
    const body = JSON.parse(text) as Partial<ChatRequest>
    return Array.isArray(body.messages) && body.response_format?.json_schema?.name ? (body as ChatRequest) : null
  } catch { return null }
}

export interface StandInModelRequest { path: string; authorization: string; model: string; messages: ChatMessage[]; schemaName: string; receivedAt: number; answeredAt: number | null }

/**
 * A local stand-in for an OpenAI-compatible chat endpoint such as Ollama's: it answers with the recorded qwen3.8:27b
 * replies and holds a segment's answer for as long as `holdMs` says, as a local model busy with other work does.
 * Like a non-streamed completion, nothing (not even the status line) is sent until the whole answer is ready.
 */
export class ModelStandIn {
  readonly requests: StandInModelRequest[] = []
  holdMs: Record<string, number> = {}
  private server: Server | null = null

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const body = chatRequest(Buffer.concat(chunks).toString('utf8'))
        // Other programs on the computer can reach this port too; a request that is not a chat completion gets the 400 Ollama gives.
        if (!body) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"error":"invalid request"}'); return }
        const entry: StandInModelRequest = { path: req.url ?? '', authorization: req.headers.authorization ?? '', model: body.model, messages: body.messages, schemaName: body.response_format.json_schema.name, receivedAt: Date.now(), answeredAt: null }
        this.requests.push(entry)
        const segment = /Segment: (.+)/.exec(body.messages[1]?.content ?? '')?.[1] ?? ''
        const timer = setTimeout(async () => {
          const content = JSON.stringify(await recordedModel.completeJson(body.messages, entry.schemaName, {}))
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ id: 'chatcmpl-standin', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] }))
          entry.answeredAt = Date.now()
        }, this.holdMs[segment] ?? 0)
        res.on('close', () => clearTimeout(timer))
      })
    })
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`
  }

  stop() { this.server?.closeAllConnections(); this.server?.close() }
}
