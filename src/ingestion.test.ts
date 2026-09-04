import { describe, expect, it } from 'vitest'
import { fetchHackerNews, parseRss, refreshConfiguredSources, sampleArticles, sourceConfigurationFingerprint } from './ingestion'
import { BRIEF_DATABASE_KEY, restoreSqliteBriefRepository, SqliteBriefRepository, type BriefRepository, type SourceHealth, type StoredArticle, type StoredSource } from './repository'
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

  it('uses a separately validated guid when the RSS link is empty', () => {
    const articles = parseRss(`<rss><channel>
      <item><title>Guid story</title><link> </link><guid>https://example.com/from-guid</guid></item>
      <item><title>Unsafe guid</title><link> </link><guid>javascript:alert(1)</guid></item>
    </channel></rss>`, rssSource)

    expect(articles).toEqual([expect.objectContaining({ title: 'Guid story', url: 'https://example.com/from-guid' })])
  })

  it('uses valid RSS summary and date alternates when primary fields are unusable', () => {
    const [article] = parseRss(`<rss><channel><item>
      <title>Alternate fields</title><link>https://example.com/alternate</link>
      <description> </description><content:encoded><![CDATA[Detailed <b>alternate</b> summary]]></content:encoded>
      <pubDate>not a date</pubDate><dc:date>2026-09-04T12:30:00.000Z</dc:date>
    </item></channel></rss>`, rssSource)

    expect(article).toEqual(expect.objectContaining({
      summary: 'Detailed alternate summary',
      publishedAt: '2026-09-04T12:30:00.000Z',
    }))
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

  it('retains healthy Hacker News stories when another item is unavailable', async () => {
    const fetcher = async (url: string) => {
      if (url.endsWith('topstories.json')) return { ok: true, status: 200, json: async () => [101, 102], text: async () => '' }
      if (url.endsWith('/101.json')) return { ok: true, status: 200, json: async () => ({ id: 101, type: 'story', title: 'Healthy story', time: 1_788_422_400 }), text: async () => '' }
      return { ok: false, status: 404, json: async () => null, text: async () => '' }
    }

    const articles = await fetchHackerNews({ id: 'hacker-news', name: 'Hacker News', kind: 'hacker-news', endpoint: 'https://hacker-news.firebaseio.com/v0/topstories.json' }, fetcher)

    expect(articles).toEqual([expect.objectContaining({ id: 'hacker-news:101', title: 'Healthy story' })])
  })

  it('retains healthy Hacker News stories when another item decodes to null', async () => {
    const fetcher = async (url: string) => {
      if (url.endsWith('topstories.json')) return { ok: true, status: 200, json: async () => [101, 102], text: async () => '' }
      if (url.endsWith('/101.json')) return { ok: true, status: 200, json: async () => ({ id: 101, type: 'story', title: 'Healthy story', time: 1_788_422_400 }), text: async () => '' }
      return { ok: true, status: 200, json: async () => null, text: async () => '' }
    }

    const articles = await fetchHackerNews({ id: 'hacker-news', name: 'Hacker News', kind: 'hacker-news', endpoint: 'https://hacker-news.firebaseio.com/v0/topstories.json' }, fetcher)

    expect(articles).toEqual([expect.objectContaining({ id: 'hacker-news:101', title: 'Healthy story' })])
  })
})

class RecordingRepository implements BriefRepository {
  readonly articles: StoredArticle[] = []
  readonly health: SourceHealth[] = []
  persistCalls = 0
  constructor(private readonly persistResult = true) {}
  upsertSource(_source: StoredSource) {}
  saveArticles(articles: StoredArticle[]) {
    for (const article of articles) {
      const existing = this.articles.findIndex((candidate) => candidate.id === article.id)
      if (existing === -1) this.articles.push(article)
      else this.articles[existing] = article
    }
  }
  listArticles() { return this.articles }
  countArticles() { return this.articles.length }
  saveSourceHealth(health: SourceHealth) {
    const existing = this.health.findIndex((candidate) => candidate.sourceId === health.sourceId)
    if (existing === -1) this.health.push(health)
    else this.health[existing] = health
  }
  listSourceHealth() { return this.health }
  persist() { this.persistCalls += 1; return this.persistResult }
}

describe('ingestion failure handling', () => {
  it('uses canonical local samples and keeps saved live history when a source falls back', async () => {
    const repository = new RecordingRepository()
    const priorLive: StoredArticle = { id: 'hacker-news:99', sourceId: 'hacker-news', sourceName: 'Hacker News', title: 'Saved live story', summary: 'Still searchable', url: 'https://news.ycombinator.com/item?id=99', publishedAt: '2026-09-02T09:00:00.000Z', category: 'Technology', origin: 'live' }
    const configurationFingerprint = sourceConfigurationFingerprint(['Hacker News'], [], [], 'saved-configuration')
    repository.saveArticles([...sampleArticles, priorLive])
    repository.saveSourceHealth({ sourceId: 'hacker-news', sourceName: 'Hacker News', state: 'live', detail: 'Previously refreshed.', articleCount: 1, checkedAt: '2026-09-02T09:01:00.000Z', lastLiveAt: '2026-09-02T09:01:00.000Z', configurationFingerprint })
    const originalIds = repository.articles.map((article) => article.id)

    const result = await refreshConfiguredSources(repository, ['Hacker News'], { configurationFingerprint, fetcher: async () => ({ ok: false, status: 503, json: async () => null, text: async () => '' }) })

    expect(result.health).toEqual([expect.objectContaining({ sourceName: 'Hacker News', state: 'fallback', articleCount: 0, lastLiveAt: '2026-09-02T09:01:00.000Z', detail: expect.stringContaining('saved live history was kept') })])
    expect(result.health[0]?.configurationFingerprint).toBe(configurationFingerprint)
    expect(repository.articles.map((article) => article.id)).toEqual(originalIds)
    expect(repository.articles.filter((article) => article.origin === 'sample')).toEqual(sampleArticles)
    expect(repository.articles).toContainEqual(priorLive)
  })

  it('uses sample-only wording when a first refresh fails', async () => {
    const repository = new RecordingRepository()

    const result = await refreshConfiguredSources(repository, ['Hacker News'], { fetcher: async () => ({ ok: false, status: 503, json: async () => null, text: async () => '' }) })

    expect(result.health).toEqual([expect.objectContaining({
      sourceName: 'Hacker News',
      state: 'fallback',
      lastLiveAt: null,
      detail: expect.stringContaining('no prior live history yet'),
    })])
    expect(result.health[0]?.detail).not.toContain('saved live history')
  })

  it('does not claim live history from a different source configuration', async () => {
    const repository = new RecordingRepository()
    repository.saveSourceHealth({
      sourceId: 'hacker-news',
      sourceName: 'Hacker News',
      state: 'live',
      detail: 'Previously refreshed.',
      articleCount: 1,
      checkedAt: '2026-09-02T09:01:00.000Z',
      lastLiveAt: '2026-09-02T09:01:00.000Z',
      configurationFingerprint: sourceConfigurationFingerprint(['Hacker News'], [], [], 'earlier-configuration'),
    })
    const currentFingerprint = sourceConfigurationFingerprint(['Hacker News'], [], [], 'current-configuration')

    const result = await refreshConfiguredSources(repository, ['Hacker News'], { configurationFingerprint: currentFingerprint, fetcher: async () => ({ ok: false, status: 503, json: async () => null, text: async () => '' }) })

    expect(result.health[0]).toEqual(expect.objectContaining({ lastLiveAt: null, detail: expect.stringContaining('no prior live history yet') }))
  })

  it('times out a stalled source and aborts its in-flight request', async () => {
    const repository = new RecordingRepository()
    let signal: AbortSignal | undefined
    const result = await refreshConfiguredSources(repository, ['Hacker News'], {
      fetcher: (_input, fetchOptions) => {
        signal = fetchOptions?.signal
        return new Promise<never>(() => {})
      },
      timeoutMs: 5,
    })

    expect(result.health).toEqual([expect.objectContaining({ state: 'fallback', detail: expect.stringContaining('timed out') })])
    expect(signal?.aborted).toBe(true)
  })

  it('reports when refreshed state could only be kept for the current session', async () => {
    const repository = new RecordingRepository(false)
    const result = await refreshConfiguredSources(repository, [])
    expect(result.persisted).toBe(false)
  })

  it('cancels an invalidated refresh before later requests or repository writes', async () => {
    const repository = new RecordingRepository()
    const controller = new AbortController()
    const requests: string[] = []
    let requestSignal: AbortSignal | undefined
    const result = await refreshConfiguredSources(repository, ['Hacker News', 'arXiv'], {
      lowPriorityNames: ['Hacker News'],
      signal: controller.signal,
      fetcher: async (url, fetchOptions) => {
        requests.push(url)
        requestSignal = fetchOptions?.signal
        return {
          ok: true,
          status: 200,
          json: async () => null,
          text: async () => {
            controller.abort()
            return '<rss><channel><item><title>Stale story</title><link>https://example.com/stale</link></item></channel></rss>'
          },
        }
      },
    })

    expect(result.cancelled).toBe(true)
    expect(requests).toEqual(['/api/rss/arxiv-ai'])
    expect(requestSignal?.aborted).toBe(true)
    expect(repository.articles).toEqual([])
    expect(repository.health).toEqual([])
    expect(repository.persistCalls).toBe(0)
  })
})

describe('article history refresh', () => {
  it('upserts repeated items and retains live articles omitted by later refreshes', async () => {
    const repository = new RecordingRepository()
    const feeds = [
      '<rss><channel><item><title>First version</title><link>https://example.com/one</link><description>Initial summary</description></item></channel></rss>',
      '<rss><channel><item><title>Updated first version</title><link>https://example.com/one</link><description>Updated summary</description></item><item><title>Second story</title><link>https://example.com/two</link><description>New summary</description></item></channel></rss>',
    ]
    let refresh = 0
    const fetcher = async () => ({ ok: true, status: 200, json: async () => null, text: async () => feeds[refresh++] })

    await refreshConfiguredSources(repository, ['arXiv'], { fetcher })
    const result = await refreshConfiguredSources(repository, ['arXiv'], { fetcher })

    expect(repository.articles.map((article) => article.title)).toEqual(['Updated first version', 'Second story'])
    expect(new Set(repository.articles.map((article) => article.id)).size).toBe(2)
    expect(result.health[0]?.detail).toContain('fetched and stored')
    expect(result.health[0]?.detail).not.toContain('added')
  })
})

describe('source eligibility', () => {
  it('does not request or report a selected blocked source', async () => {
    const repository = new RecordingRepository()
    let requests = 0
    const result = await refreshConfiguredSources(repository, ['Hacker News'], {
      blockedNames: [' hacker news '],
      fetcher: async () => {
        requests += 1
        return { ok: true, status: 200, json: async () => [], text: async () => '' }
      },
    })

    expect(requests).toBe(0)
    expect(result.health).toEqual([])
  })

  it('keeps lower-priority sources eligible and refreshes them last', async () => {
    const repository = new RecordingRepository()
    const requests: string[] = []
    const result = await refreshConfiguredSources(repository, ['Hacker News', 'arXiv'], {
      lowPriorityNames: ['HACKER NEWS'],
      fetcher: async (url) => {
        requests.push(url)
        if (url.endsWith('topstories.json')) return { ok: true, status: 200, json: async () => [101], text: async () => '' }
        if (url.includes('/item/')) return { ok: true, status: 200, json: async () => ({ id: 101, type: 'story', title: 'HN story', time: 1_788_422_400 }), text: async () => '' }
        return { ok: true, status: 200, json: async () => null, text: async () => '<rss><channel><item><title>Research story</title><link>https://example.com/research</link></item></channel></rss>' }
      },
    })

    expect(requests[0]).toBe('/api/rss/arxiv-ai')
    expect(requests[1]).toBe('https://hacker-news.firebaseio.com/v0/topstories.json')
    expect(result.health.map((entry) => entry.sourceName)).toEqual(['arXiv', 'Hacker News'])
  })
})

describe('SQLite repository', () => {
  it('persists source and article records, searches them, and strips unsafe URLs before rendering', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const repository = new SqliteBriefRepository(new SQL.Database())
    repository.upsertSource(rssSource)
    repository.saveArticles([{ id: 'article-1', sourceId: rssSource.id, sourceName: rssSource.name, title: 'Stored story', summary: 'A local record', url: 'javascript:alert(1)', publishedAt: '2026-09-03T09:00:00.000Z', category: 'Technology', origin: 'live' }])
    repository.saveSourceHealth({ sourceId: rssSource.id, sourceName: rssSource.name, state: 'live', detail: '1 live article stored locally.', articleCount: 1, checkedAt: '2026-09-03T09:01:00.000Z', lastLiveAt: '2026-09-03T09:01:00.000Z', configurationFingerprint: 'test-source-configuration' })
    expect(repository.countArticles()).toBe(1)
    expect(repository.listArticles('stored')).toEqual([expect.objectContaining({ title: 'Stored story', url: null })])
    expect(repository.listSourceHealth()).toEqual([expect.objectContaining({ sourceName: 'Test RSS', state: 'live', lastLiveAt: '2026-09-03T09:01:00.000Z', configurationFingerprint: 'test-source-configuration' })])
    repository.saveArticles([{ id: 'article-2', sourceId: rssSource.id, sourceName: rssSource.name, title: 'Later story', summary: 'New local record', url: 'https://example.com/later', publishedAt: '2026-09-03T10:00:00.000Z', category: 'Technology', origin: 'live' }])
    expect(repository.listArticles()).toHaveLength(2)
  })

  it('recovers corrupt persisted bytes without overwriting them', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const corrupt = btoa('not a sqlite database')
    let stored = corrupt
    let writes = 0
    const storage = {
      getItem: (key: string) => key === BRIEF_DATABASE_KEY ? stored : null,
      setItem: (_key: string, value: string) => { writes += 1; stored = value },
    }

    const repository = restoreSqliteBriefRepository((data) => new SQL.Database(data), storage)
    repository.saveArticles([sampleArticles[0]])

    expect(repository.listArticles()).toHaveLength(1)
    expect(repository.persist()).toBe(false)
    expect(writes).toBe(0)
    expect(stored).toBe(corrupt)
  })
})
