import initSqlJs, { type Database } from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import { safeWebUrl } from './source-url'

export const BRIEF_DATABASE_KEY = 'northstar-brief-sqlite-v1'
export const MAX_STORED_LIVE_ARTICLES = 500

const INDEXED_DATABASE_NAME = 'northstar-brief'
const INDEXED_DATABASE_VERSION = 1
const SNAPSHOT_STORE_NAME = 'sqlite-snapshots'
const ACTIVE_SNAPSHOT_KEY = 'active-v1'

export const DATABASE_RECOVERY_NOTICE = 'Northstar set aside an unreadable saved database and started a fresh local history. The quarantined copy was kept for recovery.'
export const DATABASE_RECOVERY_SESSION_NOTICE = 'Northstar could not read the saved database, so it was left untouched and a fresh session-only history was started.'
const DATABASE_STORAGE_SESSION_NOTICE = 'Northstar could not access durable database storage. Existing saved data was left untouched, and history changes will stay in this session.'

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
  readonly recoveryNotice?: string | null
  upsertSource(source: StoredSource): void
  saveArticles(articles: StoredArticle[]): void
  listArticles(query?: string): StoredArticle[]
  countArticles(): number
  saveSourceHealth(health: SourceHealth): void
  listSourceHealth(): SourceHealth[]
  persist(): Promise<boolean>
}

export interface DatabaseSnapshotStore {
  load(): Promise<unknown | null>
  save(snapshot: Uint8Array): Promise<void>
  quarantine(snapshot: unknown, source: 'indexeddb' | 'legacy-localstorage'): Promise<string>
}

type LegacyDatabaseStorage = Pick<Storage, 'getItem'> & Partial<Pick<Storage, 'removeItem'>>
type DatabaseFactory = (data?: Uint8Array) => Database

function decode(value: string): Uint8Array | undefined {
  try {
    const binary = atob(value)
    return Uint8Array.from(binary, (character) => character.charCodeAt(0))
  } catch {
    return undefined
  }
}

function snapshotBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value.slice()
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0))
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
  return undefined
}

function snapshotFingerprint(value: unknown): string {
  const bytes = snapshotBytes(value) ?? new TextEncoder().encode(String(value))
  let hash = 2166136261
  for (const byte of bytes) {
    hash ^= byte
    hash = Math.imul(hash, 16777619)
  }
  return `${bytes.byteLength}-${(hash >>> 0).toString(16)}`
}

function rows<T>(database: Database, sql: string, params: (string | number)[] = []): T[] {
  const result = database.exec(sql, params)[0]
  if (!result) return []
  return result.values.map((values) => Object.fromEntries(result.columns.map((column, index) => [column, values[index]])) as T)
}

function openIndexedDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(INDEXED_DATABASE_NAME, INDEXED_DATABASE_VERSION)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(SNAPSHOT_STORE_NAME)) request.result.createObjectStore(SNAPSHOT_STORE_NAME)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB could not be opened'))
    request.onblocked = () => reject(new Error('IndexedDB upgrade was blocked'))
  })
}

export class IndexedDbSnapshotStore implements DatabaseSnapshotStore {
  private readonly database: Promise<IDBDatabase>

  constructor(factory: IDBFactory) {
    this.database = openIndexedDatabase(factory)
  }

  async load(): Promise<unknown | null> {
    const database = await this.database
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(SNAPSHOT_STORE_NAME, 'readonly')
      const request = transaction.objectStore(SNAPSHOT_STORE_NAME).get(ACTIVE_SNAPSHOT_KEY)
      let snapshot: unknown | null = null
      request.onsuccess = () => { snapshot = request.result ?? null }
      request.onerror = () => reject(request.error ?? new Error('IndexedDB snapshot could not be read'))
      transaction.oncomplete = () => resolve(snapshot)
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB snapshot could not be read'))
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB read was aborted'))
    })
  }

  async save(snapshot: Uint8Array): Promise<void> {
    const database = await this.database
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(SNAPSHOT_STORE_NAME, 'readwrite')
      transaction.objectStore(SNAPSHOT_STORE_NAME).put(snapshot.slice(), ACTIVE_SNAPSHOT_KEY)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB snapshot could not be saved'))
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB write was aborted'))
    })
  }

  async quarantine(snapshot: unknown, source: 'indexeddb' | 'legacy-localstorage'): Promise<string> {
    const database = await this.database
    const quarantinedAt = new Date().toISOString()
    const key = `quarantine:${quarantinedAt}:${snapshotFingerprint(snapshot)}`
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(SNAPSHOT_STORE_NAME, 'readwrite')
      const store = transaction.objectStore(SNAPSHOT_STORE_NAME)
      store.put({ quarantinedAt, source, snapshot }, key)
      if (source === 'indexeddb') store.delete(ACTIVE_SNAPSHOT_KEY)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB snapshot could not be quarantined'))
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB quarantine was aborted'))
    })
    return key
  }
}

export class SqliteBriefRepository implements BriefRepository {
  private persistenceQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly database: Database,
    private readonly snapshotStore?: DatabaseSnapshotStore,
    readonly recoveryNotice: string | null = null,
  ) {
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
    this.enforceArticleRetention()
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
    this.enforceArticleRetention()
  }

  private enforceArticleRetention() {
    this.database.run(`
      DELETE FROM articles
      WHERE origin = 'live' AND id NOT IN (
        SELECT id FROM articles WHERE origin = 'live'
        ORDER BY datetime(published_at) DESC, title ASC, id ASC
        LIMIT ?
      )
    `, [MAX_STORED_LIVE_ARTICLES])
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

  persist(): Promise<boolean> {
    const snapshotStore = this.snapshotStore
    if (!snapshotStore) return Promise.resolve(false)
    const snapshot = this.database.export()
    let persisted = false
    const write = this.persistenceQueue.then(async () => {
      try {
        await snapshotStore.save(snapshot)
        persisted = true
      } catch {
        persisted = false
      }
    })
    this.persistenceQueue = write.catch(() => undefined)
    return write.then(() => persisted)
  }
}

function removeLegacySnapshot(storage: LegacyDatabaseStorage | undefined) {
  try {
    storage?.removeItem?.(BRIEF_DATABASE_KEY)
  } catch {
    return
  }
}

async function recoverUnreadableSnapshot(
  createDatabase: DatabaseFactory,
  snapshotStore: DatabaseSnapshotStore | undefined,
  snapshot: unknown,
  source: 'indexeddb' | 'legacy-localstorage',
  legacyStorage?: LegacyDatabaseStorage,
): Promise<SqliteBriefRepository> {
  if (snapshotStore) {
    try {
      await snapshotStore.quarantine(snapshot, source)
      if (source === 'legacy-localstorage') removeLegacySnapshot(legacyStorage)
      return new SqliteBriefRepository(createDatabase(), snapshotStore, DATABASE_RECOVERY_NOTICE)
    } catch {
      return new SqliteBriefRepository(createDatabase(), undefined, DATABASE_RECOVERY_SESSION_NOTICE)
    }
  }
  return new SqliteBriefRepository(createDatabase(), undefined, DATABASE_RECOVERY_SESSION_NOTICE)
}

export async function restoreSqliteBriefRepository(
  createDatabase: DatabaseFactory,
  snapshotStore?: DatabaseSnapshotStore,
  legacyStorage?: LegacyDatabaseStorage,
): Promise<SqliteBriefRepository> {
  let availableSnapshotStore = snapshotStore
  let storageNotice: string | null = null
  if (snapshotStore) {
    let storedSnapshot: unknown | null
    try {
      storedSnapshot = await snapshotStore.load()
    } catch {
      storedSnapshot = null
      availableSnapshotStore = undefined
      storageNotice = DATABASE_STORAGE_SESSION_NOTICE
    }
    if (storedSnapshot !== null) {
      const data = snapshotBytes(storedSnapshot)
      if (!data) return recoverUnreadableSnapshot(createDatabase, snapshotStore, storedSnapshot, 'indexeddb')
      try {
        return new SqliteBriefRepository(createDatabase(data), snapshotStore)
      } catch {
        return recoverUnreadableSnapshot(createDatabase, snapshotStore, storedSnapshot, 'indexeddb')
      }
    }
  }

  let encoded: string | null = null
  try {
    encoded = legacyStorage?.getItem(BRIEF_DATABASE_KEY) ?? null
  } catch {
    encoded = null
  }
  if (!encoded) return new SqliteBriefRepository(createDatabase(), availableSnapshotStore, storageNotice)

  const data = decode(encoded)
  if (!data) {
    return recoverUnreadableSnapshot(createDatabase, availableSnapshotStore, new TextEncoder().encode(encoded), 'legacy-localstorage', legacyStorage)
  }
  try {
    const repository = new SqliteBriefRepository(createDatabase(data), availableSnapshotStore, storageNotice)
    if (availableSnapshotStore && await repository.persist()) removeLegacySnapshot(legacyStorage)
    return repository
  } catch {
    return recoverUnreadableSnapshot(createDatabase, availableSnapshotStore, data, 'legacy-localstorage', legacyStorage)
  }
}

export async function openSqliteBriefRepository(legacyStorage?: LegacyDatabaseStorage): Promise<SqliteBriefRepository> {
  const SQL = await initSqlJs({ locateFile: () => wasmUrl })
  const snapshotStore = typeof indexedDB === 'undefined' ? undefined : new IndexedDbSnapshotStore(indexedDB)
  return restoreSqliteBriefRepository((data) => new SQL.Database(data), snapshotStore, legacyStorage)
}
