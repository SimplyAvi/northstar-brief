import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildDigestMessages, digestSchema } from './digest.ts'
import { recordedHeadlines, recordedRun } from './fixtures.ts'
import { openAiCompatibleClient } from './llm.ts'
import { ModelStandIn } from './model-standin.ts'

const NOW = Date.UTC(2026, 11, 22, 12)
const messages = buildDigestMessages('Manufacturing', recordedHeadlines('Manufacturing', NOW))
let model: ModelStandIn
beforeEach(() => { model = new ModelStandIn() })
afterEach(() => model.stop())

// Source: a digest must succeed when the local model is slow, up to the model client's own 15-minute limit. These run
// the client against a local endpoint; the wait of over five minutes itself is model-wait.slow.test.ts.
describe('model client', () => {
  it('asks the OpenAI-compatible endpoint for the digest schema and returns the JSON the model wrote', async () => {
    const client = openAiCompatibleClient({ baseUrl: await model.start(), model: 'qwen3.8:27b', apiKey: 'ollama' })
    expect(await client.completeJson(messages, 'digest', digestSchema)).toEqual(recordedRun().segments.Manufacturing.digest)
    expect(model.requests).toEqual([expect.objectContaining({ path: '/v1/chat/completions', authorization: 'Bearer ollama', model: 'qwen3.8:27b', schemaName: 'digest' })])
  })

  it('stops waiting at its own limit and says how long it waited', async () => {
    model.holdMs = { Manufacturing: 3_000 }
    const client = openAiCompatibleClient({ baseUrl: await model.start(), model: 'qwen3.8:27b', apiKey: 'ollama' }, 500)
    await expect(client.completeJson(messages, 'digest', digestSchema)).rejects.toThrow('Model did not answer within 0.5 seconds')
  })
})
