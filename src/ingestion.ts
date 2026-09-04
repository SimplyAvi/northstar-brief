import { type BriefRepository, type SourceHealth, type StoredArticle, type StoredSource } from './repository'
import { safeWebUrl } from './source-url'

export const publicSources: StoredSource[] = [
  { id: 'hacker-news', name: 'Hacker News', kind: 'hacker-news', endpoint: 'https://hacker-news.firebaseio.com/v0/topstories.json' },
  { id: 'arxiv-ai', name: 'arXiv', kind: 'rss', endpoint: 'https://export.arxiv.org/rss/cs.AI' },
]

export const sampleArticles: StoredArticle[] = [
  { id: 'sample-tech-power', sourceId: 'sample-tech', sourceName: 'Northstar sample', title: 'Inference demand is shifting the bottleneck from chips to power', summary: 'Data-center power contracts are becoming a more useful lead indicator than GPU allocations.', url: null, publishedAt: '2026-09-03T08:05:00.000Z', category: 'Infrastructure', origin: 'sample' },
  { id: 'sample-open-weight', sourceId: 'sample-tech', sourceName: 'Northstar sample', title: 'Open-weight model releases sharpen enterprise build-versus-buy', summary: 'The important question is operating cost at production scale, not leaderboard position.', url: null, publishedAt: '2026-09-03T07:40:00.000Z', category: 'Models', origin: 'sample' },
  { id: 'sample-security', sourceId: 'sample-tech', sourceName: 'Northstar sample', title: 'Security teams are treating agent permissions as an identity problem', summary: 'Watch for policy tooling that verifies tool access before autonomous tasks run.', url: null, publishedAt: '2026-09-03T07:20:00.000Z', category: 'Cybersecurity', origin: 'sample' },
  { id: 'sample-policy', sourceId: 'sample-world', sourceName: 'Northstar sample', title: 'Trade language returns to the policy calendar', summary: 'No new action in this sample brief. Track affected chip and industrial supply chains.', url: null, publishedAt: '2026-09-03T06:50:00.000Z', category: 'Washington', origin: 'sample' },
  { id: 'sample-energy', sourceId: 'sample-world', sourceName: 'Northstar sample', title: 'Energy prices remain contained', summary: 'The energy complex is calm, lowering near-term inflation pressure.', url: null, publishedAt: '2026-09-03T06:25:00.000Z', category: 'Europe', origin: 'sample' },
]

export interface FetchResponse { ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }
export type Fetcher = (input: string, options?: { signal?: AbortSignal }) => Promise<FetchResponse>

export interface RefreshResult {
  health: SourceHealth[]
  persisted: boolean
}

export interface RefreshOptions {
  blockedNames?: string[]
  lowPriorityNames?: string[]
  fetcher?: Fetcher
  timeoutMs?: number
}

export const SOURCE_REFRESH_TIMEOUT_MS = 8_000

function normalizedSourceNames(names: string[]): Set<string> {
  return new Set(names.map((name) => name.trim().toLowerCase()).filter(Boolean))
}

export function hasSourceName(names: string[], sourceName: string): boolean {
  return normalizedSourceNames(names).has(sourceName.toLowerCase())
}

export function selectPublicSources(selectedNames: string[], blockedNames: string[] = [], lowPriorityNames: string[] = []): StoredSource[] {
  const selected = normalizedSourceNames(selectedNames)
  const blocked = normalizedSourceNames(blockedNames)
  const lowPriority = normalizedSourceNames(lowPriorityNames)
  return publicSources
    .filter((source) => selected.has(source.name.toLowerCase()) && !blocked.has(source.name.toLowerCase()))
    .sort((left, right) => Number(lowPriority.has(left.name.toLowerCase())) - Number(lowPriority.has(right.name.toLowerCase())))
}

function decodeText(value: string): string {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim()
}

function tag(block: string, name: string): string | undefined {
  return new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block)?.[1]
}

export function parseRss(xml: string, source: StoredSource): StoredArticle[] {
  const items = xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) ?? []
  return items.flatMap((item, index) => {
    const title = decodeText(tag(item, 'title') ?? '')
    const url = safeWebUrl(decodeText(tag(item, 'link') ?? tag(item, 'guid') ?? ''))
    if (!title || !url) return []
    const summary = decodeText(tag(item, 'description') ?? tag(item, 'content:encoded') ?? '')
    const date = new Date(decodeText(tag(item, 'pubDate') ?? tag(item, 'dc:date') ?? ''))
    return [{
      id: `${source.id}:${url}`,
      sourceId: source.id,
      sourceName: source.name,
      title,
      summary: summary || 'No summary was provided by this RSS item.',
      url,
      publishedAt: Number.isNaN(date.valueOf()) ? new Date(0).toISOString() : date.toISOString(),
      category: 'Research',
      origin: 'live' as const,
    }]
  })
}

type HackerNewsItem = { id?: number; title?: string; url?: string; time?: number; text?: string; type?: string }

export async function fetchHackerNews(source: StoredSource, fetcher: Fetcher, limit = 8, signal?: AbortSignal): Promise<StoredArticle[]> {
  const response = await fetcher(source.endpoint ?? '', { signal })
  if (!response.ok) throw new Error(`Hacker News returned ${response.status}`)
  const ids = await response.json()
  if (!Array.isArray(ids)) throw new Error('Hacker News returned an invalid story list')
  const stories = await Promise.all(ids.slice(0, limit).map(async (id) => {
    const item = await fetcher(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, { signal })
    if (!item.ok) throw new Error(`Hacker News item ${id} returned ${item.status}`)
    return item.json() as Promise<HackerNewsItem>
  }))
  return stories.flatMap((story) => {
    const title = story.type === 'story' ? story.title?.trim() : undefined
    const discussion = typeof story.id === 'number' ? `https://news.ycombinator.com/item?id=${story.id}` : undefined
    const url = safeWebUrl(story.url) ?? safeWebUrl(discussion)
    if (!title || !url || typeof story.id !== 'number') return []
    return [{
      id: `${source.id}:${story.id}`,
      sourceId: source.id,
      sourceName: source.name,
      title,
      summary: decodeText(story.text ?? '') || 'Hacker News discussion and source link.',
      url,
      publishedAt: new Date((story.time ?? 0) * 1000).toISOString(),
      category: 'Technology',
      origin: 'live' as const,
    }]
  })
}

export async function refreshConfiguredSources(
  repository: BriefRepository,
  selectedNames: string[],
  options: RefreshOptions = {},
): Promise<RefreshResult> {
  const fetcher = options.fetcher ?? ((input, fetchOptions) => fetch(input, fetchOptions) as Promise<FetchResponse>)
  const timeoutMs = options.timeoutMs ?? SOURCE_REFRESH_TIMEOUT_MS
  const checkedAt = new Date().toISOString()
  const active = selectPublicSources(selectedNames, options.blockedNames, options.lowPriorityNames)
  const health: SourceHealth[] = []
  const previousHealth = new Map(repository.listSourceHealth().map((entry) => [entry.sourceId, entry]))
  for (const source of active) {
    repository.upsertSource(source)
    try {
      const articles = await withSourceTimeout(source.name, timeoutMs, async (signal) => source.kind === 'hacker-news'
        ? fetchHackerNews(source, fetcher, 8, signal)
        : parseRss(await fetchRss(source, fetcher, signal), source))
      if (!articles.length) throw new Error('The source returned no usable articles')
      repository.saveArticles(articles)
      const sourceHealth = { sourceId: source.id, sourceName: source.name, state: 'live' as const, detail: `${articles.length} live article${articles.length === 1 ? '' : 's'} fetched and stored in local history.`, articleCount: articles.length, checkedAt, lastLiveAt: checkedAt }
      repository.saveSourceHealth(sourceHealth)
      health.push(sourceHealth)
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'The source could not be reached'
      const previous = previousHealth.get(source.id)
      const lastLiveAt = previous?.lastLiveAt ?? (previous?.state === 'live' ? previous.checkedAt : null)
      const sourceHealth = { sourceId: source.id, sourceName: source.name, state: 'fallback' as const, detail: `Live refresh unavailable: ${detail}. Local demo samples remain available and saved live history was kept.`, articleCount: 0, checkedAt, lastLiveAt }
      repository.saveSourceHealth(sourceHealth)
      health.push(sourceHealth)
    }
  }
  return { health, persisted: repository.persist() }
}

async function fetchRss(source: StoredSource, fetcher: Fetcher, signal?: AbortSignal): Promise<string> {
  const response = await fetcher(source.endpoint ?? '', { signal })
  if (!response.ok) throw new Error(`${source.name} returned ${response.status}`)
  return response.text()
}

async function withSourceTimeout<T>(sourceName: string, timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timeout: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      controller.abort()
      reject(new Error(`${sourceName} timed out after ${Math.ceil(timeoutMs / 1_000)} seconds`))
    }, timeoutMs)
  })
  try {
    return await Promise.race([operation(controller.signal), expired])
  } finally {
    if (timeout) clearTimeout(timeout)
    controller.abort()
  }
}
