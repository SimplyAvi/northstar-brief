import { describe, expect, it } from 'vitest'
import { fetchHackerNews, parseRss, refreshConfiguredSources, sampleArticles, sourceConfigurationFingerprint } from './ingestion'
import { BRIEF_DATABASE_KEY, DATABASE_CONFLICT_NOTICE, DATABASE_RECOVERY_NOTICE, DATABASE_RECOVERY_SESSION_NOTICE, MAX_STORED_LIVE_ARTICLES, restoreSqliteBriefRepository, snapshotsMatch, SqliteBriefRepository, type BriefRepository, type DatabaseSnapshotLoadResult, type DatabaseSnapshotRecord, type DatabaseSnapshotSaveResult, type DatabaseSnapshotStore, type SourceHealth, type StoredArticle, type StoredSource } from './repository'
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

  it('retains settled Hacker News stories when another item stalls', async () => {
    let stalledSignal: AbortSignal | undefined
    const fetcher = async (url: string, options?: { signal?: AbortSignal }) => {
      if (url.endsWith('topstories.json')) return { ok: true, status: 200, json: async () => [101, 102], text: async () => '' }
      if (url.endsWith('/101.json')) return { ok: true, status: 200, json: async () => ({ id: 101, type: 'story', title: 'Healthy story', time: 1_788_422_400 }), text: async () => '' }
      stalledSignal = options?.signal
      return new Promise<never>(() => {})
    }

    const articles = await fetchHackerNews({ id: 'hacker-news', name: 'Hacker News', kind: 'hacker-news', endpoint: 'https://hacker-news.firebaseio.com/v0/topstories.json' }, fetcher, 8, undefined, 20)

    expect(articles).toEqual([expect.objectContaining({ id: 'hacker-news:101', title: 'Healthy story' })])
    expect(stalledSignal?.aborted).toBe(true)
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
  countRetainedLiveArticles(sourceId: string, configurationFingerprint: string) {
    return this.articles.filter((article) => article.sourceId === sourceId && article.origin === 'live' && article.configurationFingerprint === configurationFingerprint).length
  }
  saveSourceHealth(health: SourceHealth) {
    const existing = this.health.findIndex((candidate) => candidate.sourceId === health.sourceId)
    if (existing === -1) this.health.push(health)
    else this.health[existing] = health
  }
  listSourceHealth() { return this.health }
  async persist() { this.persistCalls += 1; return this.persistResult }
}

describe('ingestion failure handling', () => {
  it('uses canonical local samples and keeps saved live history when a source falls back', async () => {
    const repository = new RecordingRepository()
    const configurationFingerprint = sourceConfigurationFingerprint(['Hacker News'], [], [], 'saved-configuration')
    const priorLive: StoredArticle = { id: 'hacker-news:99', sourceId: 'hacker-news', sourceName: 'Hacker News', title: 'Saved live story', summary: 'Still searchable', url: 'https://news.ycombinator.com/item?id=99', publishedAt: '2026-09-02T09:00:00.000Z', category: 'Technology', origin: 'live', configurationFingerprint }
    repository.saveArticles([...sampleArticles, priorLive])
    repository.saveSourceHealth({ sourceId: 'hacker-news', sourceName: 'Hacker News', state: 'live', detail: 'Previously refreshed.', articleCount: 1, checkedAt: '2026-09-02T09:01:00.000Z', lastLiveAt: '2026-09-02T09:01:00.000Z', retainedArticleCount: 1, configurationFingerprint })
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
      detail: expect.stringContaining('no saved live history is currently retained'),
    })])
    expect(result.health[0]?.detail).not.toContain('saved live history was kept')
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
      retainedArticleCount: 1,
      configurationFingerprint: sourceConfigurationFingerprint(['Hacker News'], [], [], 'earlier-configuration'),
    })
    const currentFingerprint = sourceConfigurationFingerprint(['Hacker News'], [], [], 'current-configuration')

    const result = await refreshConfiguredSources(repository, ['Hacker News'], { configurationFingerprint: currentFingerprint, fetcher: async () => ({ ok: false, status: 503, json: async () => null, text: async () => '' }) })

    expect(result.health[0]).toEqual(expect.objectContaining({ lastLiveAt: null, detail: expect.stringContaining('no saved live history is currently retained') }))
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

  it('counts duplicate feed entries once before storing source health', async () => {
    const repository = new RecordingRepository()
    const fetcher = async () => ({
      ok: true,
      status: 200,
      json: async () => null,
      text: async () => '<rss><channel><item><title>First duplicate</title><link>https://example.com/same</link></item><item><title>Updated duplicate</title><link>https://example.com/same</link></item></channel></rss>',
    })

    const result = await refreshConfiguredSources(repository, ['arXiv'], { fetcher })

    expect(repository.articles).toEqual([expect.objectContaining({ title: 'Updated duplicate' })])
    expect(result.health[0]).toEqual(expect.objectContaining({ articleCount: 1, retainedArticleCount: 1 }))
    expect(result.health[0]?.detail).toContain('1 live article fetched and stored')
    expect(result.health[0]?.detail).not.toContain('2 live articles')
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
  const missingSnapshot = Symbol('missing snapshot')

  class MemorySnapshotStore implements DatabaseSnapshotStore {
    readonly quarantined: Array<{ snapshot: unknown; source: 'indexeddb' | 'legacy-localstorage' }> = []
    saveCalls = 0

    constructor(public snapshot: unknown | typeof missingSnapshot = missingSnapshot, private readonly beforeQuarantine?: () => void, private readonly beforeSave?: () => void) {}

    async load(): Promise<DatabaseSnapshotLoadResult> {
      return this.snapshot === missingSnapshot
        ? { status: 'missing' }
        : { status: 'found', snapshot: structuredClone(this.snapshot) }
    }
    async save(snapshot: Uint8Array, expectedGeneration: number | null): Promise<DatabaseSnapshotSaveResult> {
      this.saveCalls += 1
      this.beforeSave?.()
      const hasCurrentSnapshot = this.snapshot !== missingSnapshot
      const currentGeneration = this.snapshot instanceof Uint8Array
        ? 0
        : this.snapshot && typeof this.snapshot === 'object' && Number.isSafeInteger((this.snapshot as DatabaseSnapshotRecord).generation) && (this.snapshot as DatabaseSnapshotRecord).data instanceof Uint8Array
          ? (this.snapshot as DatabaseSnapshotRecord).generation
          : null
      if ((hasCurrentSnapshot && currentGeneration === null) || currentGeneration !== expectedGeneration) return { status: 'conflict', generation: currentGeneration }
      const generation = (currentGeneration ?? 0) + 1
      this.snapshot = { generation, data: snapshot.slice() } satisfies DatabaseSnapshotRecord
      return { status: 'saved', generation }
    }
    async quarantine(snapshot: unknown, source: 'indexeddb' | 'legacy-localstorage') {
      this.quarantined.push({ snapshot, source })
      this.beforeQuarantine?.()
      if (source === 'indexeddb' && snapshotsMatch(this.snapshot, snapshot)) this.snapshot = missingSnapshot
      return `quarantine-${this.quarantined.length}`
    }
  }

  it('persists source and article records, searches them, and strips unsafe URLs before rendering', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const repository = new SqliteBriefRepository(new SQL.Database())
    repository.upsertSource(rssSource)
    repository.saveArticles([{ id: 'article-1', sourceId: rssSource.id, sourceName: rssSource.name, title: 'Stored story', summary: 'A local record', url: 'javascript:alert(1)', publishedAt: '2026-09-03T09:00:00.000Z', category: 'Technology', origin: 'live', configurationFingerprint: 'test-source-configuration' }])
    repository.saveSourceHealth({ sourceId: rssSource.id, sourceName: rssSource.name, state: 'live', detail: '1 live article stored locally.', articleCount: 1, checkedAt: '2026-09-03T09:01:00.000Z', lastLiveAt: '2026-09-03T09:01:00.000Z', retainedArticleCount: 1, configurationFingerprint: 'test-source-configuration' })
    expect(repository.countArticles()).toBe(1)
    expect(repository.listArticles('stored')).toEqual([expect.objectContaining({ title: 'Stored story', url: null })])
    expect(repository.listSourceHealth()).toEqual([expect.objectContaining({ sourceName: 'Test RSS', state: 'live', lastLiveAt: '2026-09-03T09:01:00.000Z', configurationFingerprint: 'test-source-configuration' })])
    repository.saveArticles([{ id: 'article-2', sourceId: rssSource.id, sourceName: rssSource.name, title: 'Later story', summary: 'New local record', url: 'https://example.com/later', publishedAt: '2026-09-03T10:00:00.000Z', category: 'Technology', origin: 'live', configurationFingerprint: 'test-source-configuration' }])
    expect(repository.listArticles()).toHaveLength(2)
  })

  it('bounds live history while preserving local samples', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const repository = new SqliteBriefRepository(new SQL.Database())
    const liveArticles = Array.from({ length: MAX_STORED_LIVE_ARTICLES + 2 }, (_, index): StoredArticle => ({
      id: `live-${index}`,
      sourceId: rssSource.id,
      sourceName: rssSource.name,
      title: `Live story ${index}`,
      summary: 'Retained local history',
      url: `https://example.com/${index}`,
      publishedAt: new Date(Date.UTC(2026, 0, 1) + index * 1_000).toISOString(),
      category: 'Technology',
      origin: 'live',
      configurationFingerprint: 'retention-test-configuration',
    }))

    repository.saveArticles([sampleArticles[0], ...liveArticles])

    const stored = repository.listArticles()
    expect(stored.filter((article) => article.origin === 'live')).toHaveLength(MAX_STORED_LIVE_ARTICLES)
    expect(stored).toContainEqual(sampleArticles[0])
    expect(stored.some((article) => article.id === 'live-0')).toBe(false)
    expect(stored.some((article) => article.id === `live-${MAX_STORED_LIVE_ARTICLES + 1}`)).toBe(true)
  })

  it('drops saved-history claims when retention evicts a source configuration', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const repository = new SqliteBriefRepository(new SQL.Database())
    const configurationFingerprint = sourceConfigurationFingerprint(['Hacker News', 'arXiv'], [], [], 'retention-config')
    const hackerNewsArticle: StoredArticle = { id: 'hacker-news:old', sourceId: 'hacker-news', sourceName: 'Hacker News', title: 'Old HN story', summary: 'Was retained', url: 'https://news.ycombinator.com/item?id=1', publishedAt: '2026-01-01T00:00:00.000Z', category: 'Technology', origin: 'live', configurationFingerprint }
    repository.saveArticles([hackerNewsArticle])
    repository.saveSourceHealth({ sourceId: 'hacker-news', sourceName: 'Hacker News', state: 'live', detail: 'Previously refreshed.', articleCount: 1, checkedAt: '2026-01-01T00:00:00.000Z', lastLiveAt: '2026-01-01T00:00:00.000Z', retainedArticleCount: 1, configurationFingerprint })
    repository.saveArticles(Array.from({ length: MAX_STORED_LIVE_ARTICLES }, (_, index): StoredArticle => ({
      id: `arxiv:${index}`,
      sourceId: 'arxiv-ai',
      sourceName: 'arXiv',
      title: `Newer research ${index}`,
      summary: 'Newer retained research',
      url: `https://example.com/research/${index}`,
      publishedAt: new Date(Date.UTC(2026, 1, 1) + index * 1_000).toISOString(),
      category: 'Research',
      origin: 'live',
      configurationFingerprint,
    })))

    expect(repository.countRetainedLiveArticles('hacker-news', configurationFingerprint)).toBe(0)
    expect(repository.listSourceHealth()[0]?.retainedArticleCount).toBe(0)

    const result = await refreshConfiguredSources(repository, ['Hacker News', 'arXiv'], {
      configurationFingerprint,
      fetcher: async (url) => url.endsWith('topstories.json')
        ? { ok: false, status: 503, json: async () => null, text: async () => '' }
        : { ok: true, status: 200, json: async () => null, text: async () => '<rss><channel><item><title>Newest research</title><link>https://example.com/newest</link><pubDate>2027-01-01T00:00:00.000Z</pubDate></item></channel></rss>' },
    })
    const hackerNewsHealth = result.health.find((entry) => entry.sourceId === 'hacker-news')

    expect(hackerNewsHealth).toEqual(expect.objectContaining({ state: 'fallback', retainedArticleCount: 0 }))
    expect(hackerNewsHealth?.detail).toContain('no saved live history is currently retained')
    expect(hackerNewsHealth?.detail).not.toContain('saved live history was kept')
  })

  it('treats SQL LIKE metacharacters as literal search text', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const repository = new SqliteBriefRepository(new SQL.Database())
    const base: StoredArticle = { id: 'percent', sourceId: rssSource.id, sourceName: rssSource.name, title: 'Coverage is 100%', summary: 'Literal symbol', url: 'https://example.com/percent', publishedAt: '2026-09-03T09:00:00.000Z', category: 'Technology', origin: 'live', configurationFingerprint: 'search-config' }
    repository.saveArticles([
      base,
      { ...base, id: 'plain', title: 'Coverage is complete', url: 'https://example.com/plain' },
      { ...base, id: 'underscore', title: 'release_candidate', url: 'https://example.com/underscore' },
    ])

    expect(repository.listArticles('%').map((article) => article.id)).toEqual(['percent'])
    expect(repository.listArticles('_').map((article) => article.id)).toEqual(['underscore'])
  })

  it('quarantines corrupt IndexedDB bytes and resumes durable persistence', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const corrupt = new TextEncoder().encode('not a sqlite database')
    const store = new MemorySnapshotStore(corrupt)

    const repository = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    repository.saveArticles([sampleArticles[0]])

    expect(repository.recoveryNotice).toBe(DATABASE_RECOVERY_NOTICE)
    expect(store.quarantined).toEqual([{ snapshot: corrupt, source: 'indexeddb' }])
    expect(await repository.persist()).toBe(true)

    const reopened = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    expect(reopened.listArticles()).toEqual([sampleArticles[0]])
    expect(reopened.recoveryNotice).toBeNull()
  })

  it.each([
    ['scalar data', 'broken'],
    ['object data', { data: 'broken' }],
    ['structured-clone Blob data', { generation: 4, data: new Blob(['broken']) }],
  ])('uses honest session-only recovery for malformed active snapshot %s', async (_label, malformed) => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const store = new MemorySnapshotStore(malformed)

    const repository = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    repository.saveArticles([sampleArticles[0]])

    expect(repository.recoveryNotice).toBe(DATABASE_RECOVERY_SESSION_NOTICE)
    expect(store.quarantined).toEqual([])
    expect(await repository.persist()).toBe(false)
    expect(store.snapshot).toEqual(malformed)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
  ])('treats a present %s IndexedDB value as malformed', async (_label, malformed) => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const store = new MemorySnapshotStore()
    store.snapshot = malformed

    const repository = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    repository.saveArticles([sampleArticles[0]])

    expect(repository.recoveryNotice).toBe(DATABASE_RECOVERY_SESSION_NOTICE)
    expect(store.quarantined).toEqual([])
    expect(await repository.persist()).toBe(false)
    expect(store.snapshot).toBe(malformed)
  })

  it('does not let delayed quarantine delete or replace a newer snapshot', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const newerDatabase = new SQL.Database()
    const newerRepository = new SqliteBriefRepository(newerDatabase)
    newerRepository.saveArticles([sampleArticles[0]])
    const newerSnapshot: DatabaseSnapshotRecord = { generation: 7, data: newerDatabase.export() }
    const corrupt = new TextEncoder().encode('not a sqlite database')
    let store: MemorySnapshotStore
    store = new MemorySnapshotStore(corrupt, () => { store.snapshot = newerSnapshot })

    const recovered = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)

    expect(store.snapshot).toBe(newerSnapshot)
    expect(await recovered.persist()).toBe(false)
    expect(store.snapshot).toBe(newerSnapshot)
    const reopened = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    expect(reopened.listArticles()).toEqual([sampleArticles[0]])
  })

  it('leaves corrupt durable bytes untouched when quarantine fails', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const corrupt = new TextEncoder().encode('not a sqlite database')
    let saveCalls = 0
    const store: DatabaseSnapshotStore = {
      load: async () => ({ status: 'found', snapshot: corrupt }),
      save: async () => { saveCalls += 1; return { status: 'saved', generation: 1 } },
      quarantine: async () => { throw new Error('storage unavailable') },
    }

    const repository = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)

    expect(repository.recoveryNotice).toBe(DATABASE_RECOVERY_SESSION_NOTICE)
    expect(await repository.persist()).toBe(false)
    expect(saveCalls).toBe(0)
    expect(await store.load()).toEqual({ status: 'found', snapshot: corrupt })
  })

  it('quarantines a corrupt legacy snapshot while preserving the original copy', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const corrupt = btoa('not a sqlite database')
    const store = new MemorySnapshotStore()
    let stored: string | null = corrupt
    const legacyStorage = {
      getItem: (key: string) => key === BRIEF_DATABASE_KEY ? stored : null,
      removeItem: (key: string) => { if (key === BRIEF_DATABASE_KEY) stored = null },
    }

    const repository = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store, legacyStorage)
    repository.saveArticles([sampleArticles[0]])

    expect(repository.recoveryNotice).toBe(DATABASE_RECOVERY_NOTICE)
    expect(store.quarantined).toEqual([expect.objectContaining({ source: 'legacy-localstorage' })])
    expect(stored).toBe(corrupt)
    expect(await repository.persist()).toBe(true)
    const reopened = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store, legacyStorage)
    expect(reopened.recoveryNotice).toBeNull()
  })

  it('preserves a newer legacy snapshot written during corrupt snapshot quarantine', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const corrupt = btoa('not a sqlite database')
    const newerSnapshot = btoa('newer legacy snapshot')
    let stored: string | null = corrupt
    const store = new MemorySnapshotStore(missingSnapshot, () => { stored = newerSnapshot })
    const legacyStorage = {
      getItem: (key: string) => key === BRIEF_DATABASE_KEY ? stored : null,
      removeItem: (key: string) => { if (key === BRIEF_DATABASE_KEY) stored = null },
    }

    const repository = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store, legacyStorage)

    expect(repository.recoveryNotice).toBe(DATABASE_RECOVERY_NOTICE)
    expect(store.quarantined).toEqual([expect.objectContaining({ source: 'legacy-localstorage' })])
    expect(stored).toBe(newerSnapshot)
  })

  it('migrates a valid legacy snapshot into the durable snapshot store', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const sourceStore = new MemorySnapshotStore()
    const sourceRepository = new SqliteBriefRepository(new SQL.Database(), sourceStore)
    sourceRepository.saveArticles([sampleArticles[0]])
    await sourceRepository.persist()
    let binary = ''
    for (const byte of (sourceStore.snapshot as DatabaseSnapshotRecord).data) binary += String.fromCharCode(byte)
    let legacySnapshot: string | null = btoa(binary)
    const originalLegacySnapshot = legacySnapshot
    const destinationStore = new MemorySnapshotStore()
    const legacyStorage = {
      getItem: (key: string) => key === BRIEF_DATABASE_KEY ? legacySnapshot : null,
      removeItem: (key: string) => { if (key === BRIEF_DATABASE_KEY) legacySnapshot = null },
    }

    const migrated = await restoreSqliteBriefRepository((data) => new SQL.Database(data), destinationStore, legacyStorage)

    expect(migrated.listArticles()).toEqual([sampleArticles[0]])
    expect((destinationStore.snapshot as DatabaseSnapshotRecord).data).toBeInstanceOf(Uint8Array)
    expect(legacySnapshot).toBe(originalLegacySnapshot)
  })

  it('preserves a newer legacy snapshot written during migration', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const sourceStore = new MemorySnapshotStore()
    const sourceRepository = new SqliteBriefRepository(new SQL.Database(), sourceStore)
    sourceRepository.saveArticles([sampleArticles[0]])
    await sourceRepository.persist()
    let binary = ''
    for (const byte of (sourceStore.snapshot as DatabaseSnapshotRecord).data) binary += String.fromCharCode(byte)
    let legacySnapshot: string | null = btoa(binary)
    const newerSnapshot = btoa('newer legacy snapshot')
    const destinationStore = new MemorySnapshotStore(missingSnapshot, undefined, () => { legacySnapshot = newerSnapshot })
    const legacyStorage = {
      getItem: (key: string) => key === BRIEF_DATABASE_KEY ? legacySnapshot : null,
      removeItem: (key: string) => { if (key === BRIEF_DATABASE_KEY) legacySnapshot = null },
    }

    const migrated = await restoreSqliteBriefRepository((data) => new SQL.Database(data), destinationStore, legacyStorage)

    expect(migrated.listArticles()).toEqual([sampleArticles[0]])
    expect((destinationStore.snapshot as DatabaseSnapshotRecord).data).toBeInstanceOf(Uint8Array)
    expect(legacySnapshot).toBe(newerSnapshot)
  })

  it('detects a newer tab snapshot without overwriting it', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const store = new MemorySnapshotStore()
    const seed = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    seed.saveArticles([sampleArticles[0]])
    await seed.persist()
    const firstTab = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    const secondTab = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    const firstArticle: StoredArticle = { id: 'first-tab', sourceId: rssSource.id, sourceName: rssSource.name, title: 'First tab story', summary: 'Saved first', url: 'https://example.com/first', publishedAt: '2026-09-04T12:00:00.000Z', category: 'Technology', origin: 'live', configurationFingerprint: 'shared-config' }
    const secondArticle: StoredArticle = { ...firstArticle, id: 'second-tab', title: 'Second tab story', url: 'https://example.com/second' }
    firstTab.saveArticles([firstArticle])
    secondTab.saveArticles([secondArticle])

    expect(await firstTab.persist()).toBe(true)
    expect(await secondTab.persist()).toBe(false)
    expect(secondTab.persistenceNotice).toBe(DATABASE_CONFLICT_NOTICE)

    const reopened = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    expect(reopened.listArticles().map((article) => article.id)).toContain('first-tab')
    expect(reopened.listArticles().map((article) => article.id)).not.toContain('second-tab')
  })

  it('does not advance snapshot generations for no-op persistence', async () => {
    const initSqlJs = (await import('sql.js')).default
    const SQL = await initSqlJs()
    const store = new MemorySnapshotStore()
    const seed = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    seed.saveArticles([sampleArticles[0]])
    expect(await seed.persist()).toBe(true)
    const firstTab = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    const secondTab = await restoreSqliteBriefRepository((data) => new SQL.Database(data), store)
    const saveCalls = store.saveCalls

    expect(await secondTab.persist()).toBe(true)
    expect(store.saveCalls).toBe(saveCalls)
    firstTab.saveArticles([{ ...sampleArticles[0], id: 'first-tab-update', title: 'First tab update' }])
    expect(await firstTab.persist()).toBe(true)
  })
})
