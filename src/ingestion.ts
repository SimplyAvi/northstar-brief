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
export type Fetcher = (input: string) => Promise<FetchResponse>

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

export async function fetchHackerNews(source: StoredSource, fetcher: Fetcher, limit = 8): Promise<StoredArticle[]> {
  const response = await fetcher(source.endpoint ?? '')
  if (!response.ok) throw new Error(`Hacker News returned ${response.status}`)
  const ids = await response.json()
  if (!Array.isArray(ids)) throw new Error('Hacker News returned an invalid story list')
  const stories = await Promise.all(ids.slice(0, limit).map(async (id) => {
    const item = await fetcher(`https://hacker-news.firebaseio.com/v0/item/${id}.json`)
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

export async function refreshConfiguredSources(repository: BriefRepository, selectedNames: string[], fetcher: Fetcher = (input) => fetch(input) as Promise<FetchResponse>): Promise<SourceHealth[]> {
  const checkedAt = new Date().toISOString()
  const selected = new Set(selectedNames)
  const active = publicSources.filter((source) => selected.has(source.name))
  const health: SourceHealth[] = []
  for (const source of active) {
    repository.upsertSource(source)
    try {
      const articles = source.kind === 'hacker-news'
        ? await fetchHackerNews(source, fetcher)
        : parseRss(await fetchRss(source, fetcher), source)
      if (!articles.length) throw new Error('The source returned no usable articles')
      repository.replaceSourceArticles(source.id, articles)
      const sourceHealth = { sourceId: source.id, sourceName: source.name, state: 'live' as const, detail: `${articles.length} live article${articles.length === 1 ? '' : 's'} stored locally.`, articleCount: articles.length, checkedAt }
      repository.saveSourceHealth(sourceHealth)
      health.push(sourceHealth)
    } catch (error) {
      const fallback = sampleArticles.filter((article) => article.category === 'Technology').map((article) => ({ ...article, id: `${source.id}-fallback:${article.id}`, sourceId: source.id, sourceName: `${source.name} sample fallback` }))
      repository.replaceSourceArticles(source.id, fallback)
      const detail = error instanceof Error ? error.message : 'The source could not be reached'
      const sourceHealth = { sourceId: source.id, sourceName: source.name, state: 'fallback' as const, detail: `Live refresh failed: ${detail}. Showing local sample context instead.`, articleCount: fallback.length, checkedAt }
      repository.saveSourceHealth(sourceHealth)
      health.push(sourceHealth)
    }
  }
  repository.persist()
  return health
}

async function fetchRss(source: StoredSource, fetcher: Fetcher): Promise<string> {
  const response = await fetcher(source.endpoint ?? '')
  if (!response.ok) throw new Error(`${source.name} returned ${response.status}`)
  return response.text()
}
