import type { IncomingMessage, ServerResponse } from 'node:http'

const RSS_BRIDGE_PREFIX = '/api/rss/'
const RSS_BRIDGE_TIMEOUT_MS = 8_000
const rssFeeds = new Map([
  ['/api/rss/arxiv-ai', 'https://export.arxiv.org/rss/cs.AI'],
])

export interface RssBridgeFetchResponse {
  ok: boolean
  status: number
  text(): Promise<string>
}

export interface RssBridgeFetchOptions {
  signal: AbortSignal
  redirect: 'manual'
}

export type RssBridgeFetcher = (url: string, options: RssBridgeFetchOptions) => Promise<RssBridgeFetchResponse>

export interface RssBridgeResponse {
  status: number
  headers: Record<string, string>
  body: string
}

const responseHeaders = {
  'Cache-Control': 'no-store',
  'Content-Type': 'application/rss+xml; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
}

async function defaultFetcher(url: string, options: RssBridgeFetchOptions): Promise<RssBridgeFetchResponse> {
  return fetch(url, { headers: { Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8' }, ...options })
}

export async function handleRssBridgeRequest(
  method: string,
  requestUrl: string,
  fetcher: RssBridgeFetcher = defaultFetcher,
  timeoutMs = RSS_BRIDGE_TIMEOUT_MS,
): Promise<RssBridgeResponse | null> {
  let pathname: string
  try {
    pathname = new URL(requestUrl, 'http://localhost').pathname
  } catch {
    return { status: 400, headers: responseHeaders, body: 'Invalid RSS bridge request' }
  }
  if (!pathname.startsWith(RSS_BRIDGE_PREFIX)) return null
  if (method !== 'GET') return { status: 405, headers: { ...responseHeaders, Allow: 'GET' }, body: 'Method not allowed' }
  const upstreamUrl = rssFeeds.get(pathname)
  if (!upstreamUrl) return { status: 404, headers: responseHeaders, body: 'RSS source not found' }

  const controller = new AbortController()
  let timeout: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      controller.abort()
      reject(new Error('RSS source timed out'))
    }, timeoutMs)
  })
  try {
    return await Promise.race([(async () => {
      const upstream = await fetcher(upstreamUrl, { signal: controller.signal, redirect: 'manual' })
      if (!upstream.ok) return { status: 502, headers: responseHeaders, body: `RSS source returned ${upstream.status}` }
      const body = await upstream.text()
      if (!body.trim()) return { status: 502, headers: responseHeaders, body: 'RSS source returned an empty response' }
      return { status: 200, headers: responseHeaders, body }
    })(), expired])
  } catch {
    return { status: controller.signal.aborted ? 504 : 502, headers: responseHeaders, body: controller.signal.aborted ? 'RSS source timed out' : 'RSS source could not be reached' }
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

export function createRssBridgeMiddleware() {
  return (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    void handleRssBridgeRequest(request.method ?? 'GET', request.url ?? '/').then((result) => {
      if (!result) {
        next()
        return
      }
      response.writeHead(result.status, result.headers)
      response.end(result.body)
    }).catch(() => {
      if (response.headersSent) {
        response.end()
        return
      }
      response.writeHead(400, responseHeaders)
      response.end('Invalid RSS bridge request')
    })
  }
}
