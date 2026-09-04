import { describe, expect, it } from 'vitest'
import { handleRssBridgeRequest } from './rss-bridge'

describe('local RSS bridge', () => {
  it('fetches an allowlisted RSS source server-side', async () => {
    const requested: string[] = []
    const result = await handleRssBridgeRequest('GET', '/api/rss/arxiv-ai', async (url) => {
      requested.push(url)
      return { ok: true, status: 200, text: async () => '<rss><channel /></rss>' }
    })

    expect(requested).toEqual(['https://export.arxiv.org/rss/cs.AI'])
    expect(result).toEqual(expect.objectContaining({ status: 200, body: '<rss><channel /></rss>' }))
    expect(result?.headers['Content-Type']).toContain('application/rss+xml')
  })

  it('does not proxy arbitrary URLs or methods', async () => {
    let requests = 0
    const fetcher = async () => {
      requests += 1
      return { ok: true, status: 200, text: async () => '<rss />' }
    }

    expect(await handleRssBridgeRequest('GET', '/api/rss/https://example.com/private', fetcher)).toEqual(expect.objectContaining({ status: 404 }))
    expect(await handleRssBridgeRequest('POST', '/api/rss/arxiv-ai', fetcher)).toEqual(expect.objectContaining({ status: 405 }))
    expect(await handleRssBridgeRequest('GET', '/unrelated', fetcher)).toBeNull()
    expect(requests).toBe(0)
  })

  it('bounds a stalled upstream request', async () => {
    let signal: AbortSignal | undefined
    const result = await handleRssBridgeRequest('GET', '/api/rss/arxiv-ai', (_url, requestSignal) => {
      signal = requestSignal
      return new Promise<never>(() => undefined)
    }, 5)

    expect(result).toEqual(expect.objectContaining({ status: 504, body: 'RSS source timed out' }))
    expect(signal?.aborted).toBe(true)
  })
})
