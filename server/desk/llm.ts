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

export function openAiCompatibleClient(config: ModelConfig, fetcher: typeof fetch = fetch): ModelClient {
  return {
    model: config.model,
    async completeJson(messages, schemaName, schema) {
      const response = await fetcher(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: config.model,
          messages,
          temperature: 0.3,
          response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } },
        }),
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      })
      if (!response.ok) throw new Error(`Model endpoint answered ${response.status}`)
      const body = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
      const content = body.choices?.[0]?.message?.content
      if (!content) throw new Error('Model returned no content')
      return JSON.parse(content.replace(/<think>[\s\S]*?<\/think>/g, '').trim())
    },
  }
}
