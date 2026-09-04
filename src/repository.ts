import initSqlJs, { type Database } from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import { safeWebUrl } from './source-url'

export const BRIEF_DATABASE_KEY = 'northstar-brief-sqlite-v1'

export type ArticleOrigin = 'live' | 'sample'
export type SourceKind = 'hacker-news' | 'rss' | 'sample'
export type SourceState = 'live' | 'sample' | 'fallback' | 'unavailable'

export interface StoredArticle {
  id: string
  sourceId: string
  sourceName: string
  title: string
  summary: string
  url: string | null
  publishedAt: string
  category: string
  origin: ArticleOrigin
}

export interface StoredSource {
  id: string
  name: string
  kind: SourceKind
  endpoint: string | null
}

export interface SourceHealth {
  sourceId: string
  sourceName: string
  state: SourceState
  detail: string
  articleCount: number
  checkedAt: string
  lastLiveAt: string | null
  configurationFingerprint: string | null
}

export interface BriefRepository {
  upsertSource(source: StoredSource): void
  saveArticles(articles: StoredArticle[]): void
  listArticles(query?: string): StoredArticle[]
  countArticles(): number
  saveSourceHealth(health: SourceHealth): void
  listSourceHealth(): SourceHealth[]
  persist(): boolean
}

type PersistableStorage = Pick<Storage, 'getItem' | 'setItem'>
type DatabaseFactory = (data?: Uint8Array) => Database

function encode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function decode(value: string): Uint8Array | undefined {
  try {
    const binary = atob(value)
    return Uint8Array.from(binary, (character) => character.charCodeAt(0))
  } catch {
    return undefined
  }
}

function rows<T>(database: Database, sql: string, params: (string | number)[] = []): T[] {
  const result = database.exec(sql, params)[0]
  if (!result) return []
  return result.values.map((values) => Object.fromEntries(result.columns.map((column, index) => [column, values[index]])) as T)
}

export class SqliteBriefRepository implements BriefRepository {
  constructor(private readonly database: Database, private readonly storage?: PersistableStorage) {
    this.database.run(`
      CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, endpoint TEXT
      );
      CREATE TABLE IF NOT EXISTS articles (
        id TEXT PRIMARY KEY, source_id TEXT NOT NULL, source_name TEXT NOT NULL,
        title TEXT NOT NULL, summary TEXT NOT NULL, url TEXT, published_at TEXT NOT NULL,
        category TEXT NOT NULL, origin TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS articles_published_at ON articles(published_at DESC);
      CREATE TABLE IF NOT EXISTS source_health (
        source_id TEXT PRIMARY KEY, source_name TEXT NOT NULL, state TEXT NOT NULL,
        detail TEXT NOT NULL, article_count INTEGER NOT NULL, checked_at TEXT NOT NULL,
        last_live_at TEXT, configuration_fingerprint TEXT
      );
    `)
    const healthColumns = rows<{ name: string }>(this.database, 'PRAGMA table_info(source_health)')
    if (!healthColumns.some((column) => column.name === 'last_live_at')) {
      this.database.run('ALTER TABLE source_health ADD COLUMN last_live_at TEXT')
    }
    if (!healthColumns.some((column) => column.name === 'configuration_fingerprint')) {
      this.database.run('ALTER TABLE source_health ADD COLUMN configuration_fingerprint TEXT')
    }
    this.database.run("UPDATE source_health SET last_live_at = checked_at WHERE state = 'live' AND last_live_at IS NULL")
  }

  upsertSource(source: StoredSource) {
    this.database.run(
      'INSERT INTO sources (id, name, kind, endpoint) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, endpoint = excluded.endpoint',
      [source.id, source.name, source.kind, source.endpoint],
    )
  }

  saveArticles(articles: StoredArticle[]) {
    for (const article of articles) {
      const url = safeWebUrl(article.url)
      this.database.run(
        `INSERT INTO articles (id, source_id, source_name, title, summary, url, published_at, category, origin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, summary = excluded.summary, url = excluded.url,
           published_at = excluded.published_at, category = excluded.category, origin = excluded.origin`,
        [article.id, article.sourceId, article.sourceName, article.title.trim(), article.summary.trim(), url, article.publishedAt, article.category, article.origin],
      )
    }
  }

  listArticles(query = ''): StoredArticle[] {
    const needle = `%${query.trim().toLowerCase()}%`
    return rows<Record<string, unknown>>(this.database, `
      SELECT id, source_id AS sourceId, source_name AS sourceName, title, summary, url,
        published_at AS publishedAt, category, origin
      FROM articles
      WHERE lower(title || ' ' || summary || ' ' || source_name || ' ' || category) LIKE ?
      ORDER BY datetime(published_at) DESC, title ASC
    `, [needle]).map((article) => ({
      id: String(article.id),
      sourceId: String(article.sourceId),
      sourceName: String(article.sourceName),
      title: String(article.title),
      summary: String(article.summary),
      url: safeWebUrl(article.url),
      publishedAt: String(article.publishedAt),
      category: String(article.category),
      origin: article.origin === 'live' ? 'live' : 'sample',
    }))
  }

  countArticles() {
    return Number(rows<{ count: number }>(this.database, 'SELECT count(*) AS count FROM articles')[0]?.count ?? 0)
  }

  saveSourceHealth(health: SourceHealth) {
    this.database.run(
      `INSERT INTO source_health (source_id, source_name, state, detail, article_count, checked_at, last_live_at, configuration_fingerprint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id) DO UPDATE SET source_name = excluded.source_name, state = excluded.state,
         detail = excluded.detail, article_count = excluded.article_count, checked_at = excluded.checked_at,
         last_live_at = excluded.last_live_at, configuration_fingerprint = excluded.configuration_fingerprint`,
      [health.sourceId, health.sourceName, health.state, health.detail, health.articleCount, health.checkedAt, health.lastLiveAt, health.configurationFingerprint],
    )
  }

  listSourceHealth(): SourceHealth[] {
    return rows<Record<string, unknown>>(this.database, `
      SELECT source_id AS sourceId, source_name AS sourceName, state, detail,
        article_count AS articleCount, checked_at AS checkedAt, last_live_at AS lastLiveAt,
        configuration_fingerprint AS configurationFingerprint FROM source_health
      ORDER BY source_name ASC
    `).map((health) => ({
      sourceId: String(health.sourceId),
      sourceName: String(health.sourceName),
      state: health.state === 'live' || health.state === 'fallback' || health.state === 'unavailable' ? health.state : 'sample',
      detail: String(health.detail),
      articleCount: Number(health.articleCount),
      checkedAt: String(health.checkedAt),
      lastLiveAt: health.lastLiveAt ? String(health.lastLiveAt) : null,
      configurationFingerprint: health.configurationFingerprint ? String(health.configurationFingerprint) : null,
    }))
  }

  persist(): boolean {
    if (!this.storage) return false
    try {
      this.storage.setItem(BRIEF_DATABASE_KEY, encode(this.database.export()))
      return true
    } catch {
      return false
    }
  }
}

export function restoreSqliteBriefRepository(createDatabase: DatabaseFactory, storage?: PersistableStorage): SqliteBriefRepository {
  if (!storage) return new SqliteBriefRepository(createDatabase())
  let encoded: string | null
  try {
    encoded = storage.getItem(BRIEF_DATABASE_KEY)
  } catch {
    return new SqliteBriefRepository(createDatabase())
  }
  if (!encoded) return new SqliteBriefRepository(createDatabase(), storage)
  const data = decode(encoded)
  if (!data) return new SqliteBriefRepository(createDatabase())
  try {
    return new SqliteBriefRepository(createDatabase(data), storage)
  } catch {
    return new SqliteBriefRepository(createDatabase())
  }
}

export async function openSqliteBriefRepository(storage?: PersistableStorage): Promise<SqliteBriefRepository> {
  const SQL = await initSqlJs({ locateFile: () => wasmUrl })
  return restoreSqliteBriefRepository((data) => new SQL.Database(data), storage)
}
