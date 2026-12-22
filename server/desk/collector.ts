import type { Feed } from './feeds.ts'
import { parseFeed } from './rss.ts'
import { DeskStore } from './store.ts'

export const POLL_INTERVAL_MS = 15 * 60_000
const FETCH_TIMEOUT_MS = 20_000

export type FeedFetcher = (url: string, signal: AbortSignal) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>

export const defaultFetcher: FeedFetcher = (url, signal) =>
  fetch(url, { signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; northstar-brief)', Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8' } })

export interface PollResult { feed: Feed; added: number; error: string | null }

async function pollFeed(store: DeskStore, feed: Feed, fetcher: FeedFetcher, now: number): Promise<PollResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await fetcher(feed.url, controller.signal)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const items = parseFeed(await response.text())
    const added = store.saveItems(feed, items, now)
    store.recordSuccess(feed, items.length, now)
    return { feed, added, error: null }
  } catch (error) {
    const message = controller.signal.aborted ? 'Timed out' : error instanceof Error ? error.message : String(error)
    store.recordError(feed, message, now)
    return { feed, added: 0, error: message }
  } finally {
    clearTimeout(timer)
  }
}

/** One failing feed is recorded and never stops the others. Feeds are fetched four at a time to stay polite to RSSHub's X guest reads. */
export async function pollAll(store: DeskStore, feeds: Feed[], fetcher: FeedFetcher = defaultFetcher, now = Date.now()): Promise<PollResult[]> {
  const results: PollResult[] = []
  const queue = [...feeds]
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let feed = queue.shift(); feed; feed = queue.shift()) results.push(await pollFeed(store, feed, fetcher, now))
  }))
  store.pruneItems(now)
  store.pruneDigests(now)
  return results
}
