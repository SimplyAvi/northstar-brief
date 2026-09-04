import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { createRssBridgeMiddleware, handleRssBridgeRequest } from './rss-bridge'

describe('local RSS bridge', () => {
  it('fetches an allowlisted RSS source server-side', async () => {
    const requested: string[] = []
    let redirect: string | undefined
    const result = await handleRssBridgeRequest('GET', '/api/rss/arxiv-ai', async (url, options) => {
      requested.push(url)
      redirect = options.redirect
      return { ok: true, status: 200, text: async () => '<rss><channel /></rss>' }
    })

    expect(requested).toEqual(['https://export.arxiv.org/rss/cs.AI'])
    expect(redirect).toBe('manual')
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
    expect(await handleRssBridgeRequest('GET', 'http://[', fetcher)).toEqual(expect.objectContaining({ status: 400, body: 'Invalid RSS bridge request' }))
    expect(await handleRssBridgeRequest('GET', '/unrelated', fetcher)).toBeNull()
    expect(requests).toBe(0)
  })

  it('completes malformed requests with a bounded client error', async () => {
    let status = 0
    let body = ''

    await new Promise<void>((resolve, reject) => {
      const request = { method: 'GET', url: 'http://[' } as unknown as IncomingMessage
      const mockResponse: { headersSent: boolean; writeHead: (statusCode: number) => unknown; end: (chunk?: unknown) => unknown } = {
        headersSent: false,
        writeHead(statusCode) {
          status = statusCode
          mockResponse.headersSent = true
          return mockResponse
        },
        end(chunk) {
          body = String(chunk ?? '')
          resolve()
          return mockResponse
        },
      }
      createRssBridgeMiddleware()(request, mockResponse as unknown as ServerResponse, () => reject(new Error('Request unexpectedly reached the next middleware')))
    })

    expect(status).toBe(400)
    expect(body).toBe('Invalid RSS bridge request')
  })

  it('bounds a stalled upstream request', async () => {
    let signal: AbortSignal | undefined
    const result = await handleRssBridgeRequest('GET', '/api/rss/arxiv-ai', (_url, options) => {
      signal = options.signal
      return new Promise<never>(() => undefined)
    }, 5)

    expect(result).toEqual(expect.objectContaining({ status: 504, body: 'RSS source timed out' }))
    expect(signal?.aborted).toBe(true)
  })

  it('rejects upstream redirects instead of following an unvalidated destination', async () => {
    let redirect: string | undefined
    const result = await handleRssBridgeRequest('GET', '/api/rss/arxiv-ai', async (_url, options) => {
      redirect = options.redirect
      return { ok: false, status: 302, text: async () => '' }
    })

    expect(redirect).toBe('manual')
    expect(result).toEqual(expect.objectContaining({ status: 502, body: 'RSS source returned 302' }))
  })
})
