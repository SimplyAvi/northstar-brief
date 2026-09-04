import { describe, expect, it } from 'vitest'
import { fetchHackerNews, parseRss, refreshConfiguredSources, sampleArticles } from './ingestion'
import { SqliteBriefRepository, type BriefRepository, type SourceHealth, type StoredArticle, type StoredSource } from './repository'
import { safeWebUrl } from './source-url'

const rssSource: StoredSource = { id: 'test-rss', name: 'Test RSS', kind: 'rss', endpoint: 'https://example.com/feed.xml' }

describe('safeWebUrl', () => {
  it('keeps only credential-free http and https links', () => {
    expect(safeWebUrl('https://example.com/report')).toBe('https://example.com/report')
    expect(safeWebUrl('http://example.com/report')).toBe('http://example.com/report')
    expect(safeWebUrl('javascript:alert(1)')).toBeNull()
    expect(safeWebUrl('data:text/html,hello')).toBeNull()
    expect(safeWebUrl('https://user:pass@example.com/report')).toBeNull()
  })
})

describe('source parsers', () => {
  it('parses complete RSS items and rejects unsafe or incomplete entries', () => {
    const articles = parseRss(`<?xml version="1.0"?><rss><channel>
      <item><title><![CDATA[Useful &amp; safe]]></title><link>https://example.com/story</link><description>Plain <b>summary</b></description><pubDate>Wed, 03 Sep 2026 09:00:00 GMT</pubDate></item>
      <item><title>Unsafe</title><link>javascript:alert(1)</link></item>
      <item><link>https://example.com/missing-title</link></item>
    </channel></rss>`, rssSource)
    expect(articles).toEqual([expect.objectContaining({ title: 'Useful & safe', url: 'https://example.com/story', origin: 'live' })])
  })

  it('uses the real Hacker News discussion URL only when an item has no outbound source', async () => {
    const requests: string[] = []
    const fetcher = async (url: string) => {
      requests.push(url)
      if (url.endsWith('topstories.json')) return { ok: true, status: 200, json: async () => [101], text: async () => '' }
      return { ok: true, status: 200, json: async () => ({ id: 101, type: 'story', title: 'A real HN story', time: 1_788_422_400 }), text: async () => '' }
    }
    const [article] = await fetchHackerNews({ id: 'hacker-news', name: 'Hacker News', kind: 'hacker-news', endpoint: 'https://hacker-news.firebaseio.com/v0/topstories.json' }, fetcher)
    expect(requests).toHaveLength(2)
    expect(article.url).toBe('https://news.ycombinator.com/item?id=101')
    expect(article.origin).toBe('live')
  })
})

class RecordingRepository implements BriefRepository {
  readonly articles: StoredArticle[] = []
  readonly health: SourceHealth[] = []
  upsertSource(_source: StoredSource) {}
  saveArticles(articles: StoredArticle[]) { this.articles.push(...articles) }
  replaceSourceArticles(sourceId: string, articles: StoredArticle[]) {
    const retained = this.articles.filter((article) => article.sourceId !== sourceId)
    this.articles.splice(0, this.articles.length, ...retained, ...articles)
  }
  listArticles() { return this.articles }
  countArticles() { return this.articles.length }
  saveSourceHealth(health: SourceHealth) { this.health.push(health) }
  listSourceHealth() { return this.health }
  persist() { return true }
}

describe('ingestion failure handling', () => {
  it('persists an explicit fallback state and local sample context when a live source fails', async () => {
    const repository = new RecordingRepository()
    const health = await refreshConfiguredSources(repository, ['Hacker News'], async () => ({ ok: false, status: 503, json: async () => null, text: async () => '' }))
    expect(health).toEqual([expect.objectContaining({ sourceName: 'Hacker News', state: 'fallback', detail: expect.stringContaining('Live refresh failed') })])
    expect(repository.articles).toHaveLength(sampleArticles.filter((article) => article.category === 'Technology').length)
    expect(repository.articles.every((article) => article.origin === 'sample' && article.url === null)).toBe(true)
  })
})

describe('SQLite repository', () => {
  it('persists source and article records, searches them, and strips unsafe URLs before rendering', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const repository = new SqliteBriefRepository(new SQL.Database())
    repository.upsertSource(rssSource)
    repository.saveArticles([{ id: 'article-1', sourceId: rssSource.id, sourceName: rssSource.name, title: 'Stored story', summary: 'A local record', url: 'javascript:alert(1)', publishedAt: '2026-09-03T09:00:00.000Z', category: 'Technology', origin: 'live' }])
    repository.saveSourceHealth({ sourceId: rssSource.id, sourceName: rssSource.name, state: 'live', detail: '1 live article stored locally.', articleCount: 1, checkedAt: '2026-09-03T09:01:00.000Z' })
    expect(repository.countArticles()).toBe(1)
    expect(repository.listArticles('stored')).toEqual([expect.objectContaining({ title: 'Stored story', url: null })])
    expect(repository.listSourceHealth()).toEqual([expect.objectContaining({ sourceName: 'Test RSS', state: 'live' })])
    repository.replaceSourceArticles(rssSource.id, [{ id: 'fallback-1', sourceId: rssSource.id, sourceName: rssSource.name, title: 'Fallback story', summary: 'Local context', url: null, publishedAt: '2026-09-03T09:02:00.000Z', category: 'Technology', origin: 'sample' }])
    expect(repository.listArticles()).toEqual([expect.objectContaining({ id: 'fallback-1', origin: 'sample' })])
  })
})
