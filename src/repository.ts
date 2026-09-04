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
export const DATABASE_CONFLICT_NOTICE = 'A newer local database update was saved in another tab. This tab kept its session changes without overwriting that history; reload to use the newer saved copy.'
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
  configurationFingerprint: string | null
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
  retainedArticleCount: number
  configurationFingerprint: string | null
}

export interface BriefRepository {
  readonly recoveryNotice?: string | null
  readonly persistenceNotice?: string | null
  upsertSource(source: StoredSource): void
  saveArticles(articles: StoredArticle[]): void
  listArticles(query?: string): StoredArticle[]
  countArticles(): number
  countRetainedLiveArticles(sourceId: string, configurationFingerprint: string): number
  saveSourceHealth(health: SourceHealth): void
  listSourceHealth(): SourceHealth[]
  persist(): Promise<boolean>
}

export interface DatabaseSnapshotStore {
  load(): Promise<unknown | null>
  save(snapshot: Uint8Array, expectedGeneration: number | null): Promise<DatabaseSnapshotSaveResult>
  quarantine(snapshot: unknown, source: 'indexeddb' | 'legacy-localstorage'): Promise<string>
}

export interface DatabaseSnapshotRecord {
  generation: number
  data: Uint8Array
}

export type DatabaseSnapshotSaveResult =
  | { status: 'saved'; generation: number }
  | { status: 'conflict'; generation: number | null }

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

function databaseSnapshot(value: unknown): DatabaseSnapshotRecord | undefined {
  const legacyData = snapshotBytes(value)
  if (legacyData) return { generation: 0, data: legacyData }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const data = snapshotBytes(record.data)
  return Number.isSafeInteger(record.generation) && Number(record.generation) >= 0 && data
    ? { generation: Number(record.generation), data }
    : undefined
}

function structuredCloneKey(value: unknown): string | undefined {
  const seen = new Map<object, number>()
  let supported = true
  const frame = (tag: string, payload: string) => `${tag.length}:${tag}:${payload.length}:${payload}`
  const encode = (candidate: unknown): string => {
    if (candidate === null) return 'null'
    if (candidate === undefined) return 'undefined'
    if (typeof candidate === 'string') return frame('string', candidate)
    if (typeof candidate === 'boolean') return candidate ? 'boolean:1' : 'boolean:0'
    if (typeof candidate === 'number') {
      if (Number.isNaN(candidate)) return 'number:nan'
      if (Object.is(candidate, -0)) return 'number:-0'
      return `number:${candidate}`
    }
    if (typeof candidate === 'bigint') return `bigint:${candidate}`
    if (typeof candidate !== 'object') {
      supported = false
      return ''
    }
    const knownReference = seen.get(candidate)
    if (knownReference !== undefined) return `reference:${knownReference}`
    seen.set(candidate, seen.size)
    const bytes = snapshotBytes(candidate)
    if (bytes) return frame(Object.prototype.toString.call(candidate), Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''))
    if (candidate instanceof Date) return `date:${candidate.valueOf()}`
    if (candidate instanceof RegExp) return frame('regexp', `${candidate.source}/${candidate.flags}`)
    if (candidate instanceof Map) return frame('map', Array.from(candidate, ([key, entry]) => frame('entry', encode(key) + encode(entry))).join(''))
    if (candidate instanceof Set) return frame('set', Array.from(candidate, encode).join(''))
    const tag = Object.prototype.toString.call(candidate)
    if (tag !== '[object Object]' && tag !== '[object Array]') {
      supported = false
      return ''
    }
    const record = candidate as Record<string, unknown>
    const entries = Object.keys(record).sort().map((key) => frame('property', frame('key', key) + encode(record[key]))).join('')
    return frame(tag === '[object Array]' ? `array:${(candidate as unknown[]).length}` : 'object', entries)
  }
  const key = encode(value)
  return supported ? key : undefined
}

function snapshotFingerprint(value: unknown): string {
  const snapshot = databaseSnapshot(value)
  const bytes = snapshot?.data ?? new TextEncoder().encode(structuredCloneKey(value) ?? String(value))
  let hash = 2166136261
  for (const byte of bytes) {
    hash ^= byte
    hash = Math.imul(hash, 16777619)
  }
  return `${snapshot?.generation ?? 'unknown'}:${bytes.byteLength}-${(hash >>> 0).toString(16)}`
}

export function snapshotsMatch(left: unknown, right: unknown): boolean {
  const leftSnapshot = databaseSnapshot(left)
  const rightSnapshot = databaseSnapshot(right)
  if (leftSnapshot || rightSnapshot) {
    if (!leftSnapshot || !rightSnapshot || leftSnapshot.generation !== rightSnapshot.generation || leftSnapshot.data.byteLength !== rightSnapshot.data.byteLength) return false
    return leftSnapshot.data.every((byte, index) => byte === rightSnapshot.data[index])
  }
  const leftKey = structuredCloneKey(left)
  return leftKey !== undefined && leftKey === structuredCloneKey(right)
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

  async save(snapshot: Uint8Array, expectedGeneration: number | null): Promise<DatabaseSnapshotSaveResult> {
    const database = await this.database
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(SNAPSHOT_STORE_NAME, 'readwrite')
      const store = transaction.objectStore(SNAPSHOT_STORE_NAME)
      const request = store.get(ACTIVE_SNAPSHOT_KEY)
      let result: DatabaseSnapshotSaveResult = { status: 'conflict', generation: null }
      request.onsuccess = () => {
        const hasCurrentSnapshot = request.result != null
        const current = hasCurrentSnapshot ? databaseSnapshot(request.result) : null
        const currentGeneration = current?.generation ?? null
        if ((hasCurrentSnapshot && !current) || currentGeneration !== expectedGeneration) {
          result = { status: 'conflict', generation: currentGeneration }
          return
        }
        const generation = (currentGeneration ?? 0) + 1
        store.put({ generation, data: snapshot.slice() } satisfies DatabaseSnapshotRecord, ACTIVE_SNAPSHOT_KEY)
        result = { status: 'saved', generation }
      }
      request.onerror = () => reject(request.error ?? new Error('IndexedDB snapshot generation could not be read'))
      transaction.oncomplete = () => resolve(result)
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
      if (source === 'indexeddb') {
        const activeRequest = store.get(ACTIVE_SNAPSHOT_KEY)
        activeRequest.onsuccess = () => {
          if (snapshotsMatch(activeRequest.result, snapshot)) store.delete(ACTIVE_SNAPSHOT_KEY)
        }
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB snapshot could not be quarantined'))
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB quarantine was aborted'))
    })
    return key
  }
}

export class SqliteBriefRepository implements BriefRepository {
  private persistenceQueue: Promise<void> = Promise.resolve()
  private persistenceMessage: string | null = null
  private mutationVersion = 0
  private persistedMutationVersion = 0

  constructor(
    private readonly database: Database,
    private readonly snapshotStore?: DatabaseSnapshotStore,
    readonly recoveryNotice: string | null = null,
    private snapshotGeneration: number | null = null,
    needsInitialPersistence = false,
  ) {
    const existingSchemaObjects = new Set(rows<{ name: string }>(this.database, "SELECT name FROM sqlite_master WHERE type IN ('table', 'index')").map((entry) => entry.name))
    let initializationChanged = ['sources', 'articles', 'source_health', 'articles_published_at'].some((name) => !existingSchemaObjects.has(name))
    this.database.run(`
      CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, endpoint TEXT
      );
      CREATE TABLE IF NOT EXISTS articles (
        id TEXT PRIMARY KEY, source_id TEXT NOT NULL, source_name TEXT NOT NULL,
        title TEXT NOT NULL, summary TEXT NOT NULL, url TEXT, published_at TEXT NOT NULL,
        category TEXT NOT NULL, origin TEXT NOT NULL, configuration_fingerprint TEXT
      );
      CREATE INDEX IF NOT EXISTS articles_published_at ON articles(published_at DESC);
      CREATE TABLE IF NOT EXISTS source_health (
        source_id TEXT PRIMARY KEY, source_name TEXT NOT NULL, state TEXT NOT NULL,
        detail TEXT NOT NULL, article_count INTEGER NOT NULL, checked_at TEXT NOT NULL,
        last_live_at TEXT, retained_article_count INTEGER NOT NULL DEFAULT 0,
        configuration_fingerprint TEXT
      );
    `)
    const articleColumns = rows<{ name: string }>(this.database, 'PRAGMA table_info(articles)')
    if (!articleColumns.some((column) => column.name === 'configuration_fingerprint')) {
      this.database.run('ALTER TABLE articles ADD COLUMN configuration_fingerprint TEXT')
      initializationChanged = true
    }
    const healthColumns = rows<{ name: string }>(this.database, 'PRAGMA table_info(source_health)')
    if (!healthColumns.some((column) => column.name === 'last_live_at')) {
      this.database.run('ALTER TABLE source_health ADD COLUMN last_live_at TEXT')
      initializationChanged = true
    }
    if (!healthColumns.some((column) => column.name === 'configuration_fingerprint')) {
      this.database.run('ALTER TABLE source_health ADD COLUMN configuration_fingerprint TEXT')
      initializationChanged = true
    }
    if (!healthColumns.some((column) => column.name === 'retained_article_count')) {
      this.database.run('ALTER TABLE source_health ADD COLUMN retained_article_count INTEGER NOT NULL DEFAULT 0')
      initializationChanged = true
    }
    const missingLiveTimestamps = Number(rows<{ count: number }>(this.database, "SELECT count(*) AS count FROM source_health WHERE state = 'live' AND last_live_at IS NULL")[0]?.count ?? 0)
    if (missingLiveTimestamps) {
      this.database.run("UPDATE source_health SET last_live_at = checked_at WHERE state = 'live' AND last_live_at IS NULL")
      initializationChanged = true
    }
    const liveArticleCount = Number(rows<{ count: number }>(this.database, "SELECT count(*) AS count FROM articles WHERE origin = 'live'")[0]?.count ?? 0)
    const inaccurateRetainedCounts = Number(rows<{ count: number }>(this.database, `
      SELECT count(*) AS count FROM source_health
      WHERE retained_article_count != (
        SELECT count(*) FROM articles
        WHERE articles.source_id = source_health.source_id
          AND articles.origin = 'live'
          AND articles.configuration_fingerprint = source_health.configuration_fingerprint
      )
    `)[0]?.count ?? 0)
    if (liveArticleCount > MAX_STORED_LIVE_ARTICLES || inaccurateRetainedCounts) {
      this.enforceArticleRetention()
      initializationChanged = true
    }
    if (initializationChanged || needsInitialPersistence) this.mutationVersion = 1
  }

  get persistenceNotice() {
    return this.persistenceMessage
  }

  upsertSource(source: StoredSource) {
    this.database.run(
      'INSERT INTO sources (id, name, kind, endpoint) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, endpoint = excluded.endpoint',
      [source.id, source.name, source.kind, source.endpoint],
    )
    this.mutationVersion += 1
  }

  saveArticles(articles: StoredArticle[]) {
    if (!articles.length) return
    this.database.run('BEGIN')
    try {
      for (const article of articles) {
        const url = safeWebUrl(article.url)
        this.database.run(
          `INSERT INTO articles (id, source_id, source_name, title, summary, url, published_at, category, origin, configuration_fingerprint)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET source_id = excluded.source_id, source_name = excluded.source_name,
             title = excluded.title, summary = excluded.summary, url = excluded.url,
             published_at = excluded.published_at, category = excluded.category, origin = excluded.origin,
             configuration_fingerprint = excluded.configuration_fingerprint`,
          [article.id, article.sourceId, article.sourceName, article.title.trim(), article.summary.trim(), url, article.publishedAt, article.category, article.origin, article.configurationFingerprint],
        )
      }
      this.enforceArticleRetention()
      this.database.run('COMMIT')
      this.mutationVersion += 1
    } catch (error) {
      this.database.run('ROLLBACK')
      throw error
    }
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
    this.database.run(`
      UPDATE source_health
      SET retained_article_count = (
        SELECT count(*) FROM articles
        WHERE articles.source_id = source_health.source_id
          AND articles.origin = 'live'
          AND articles.configuration_fingerprint = source_health.configuration_fingerprint
      )
    `)
  }

  listArticles(query = ''): StoredArticle[] {
    const needle = `%${query.trim().toLowerCase().replace(/[\\%_]/g, '\\$&')}%`
    return rows<Record<string, unknown>>(this.database, `
      SELECT id, source_id AS sourceId, source_name AS sourceName, title, summary, url,
        published_at AS publishedAt, category, origin, configuration_fingerprint AS configurationFingerprint
      FROM articles
      WHERE lower(title || ' ' || summary || ' ' || source_name || ' ' || category) LIKE ? ESCAPE '\\'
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
      configurationFingerprint: article.configurationFingerprint ? String(article.configurationFingerprint) : null,
    }))
  }

  countArticles() {
    return Number(rows<{ count: number }>(this.database, 'SELECT count(*) AS count FROM articles')[0]?.count ?? 0)
  }

  countRetainedLiveArticles(sourceId: string, configurationFingerprint: string) {
    return Number(rows<{ count: number }>(this.database, `
      SELECT count(*) AS count FROM articles
      WHERE source_id = ? AND origin = 'live' AND configuration_fingerprint = ?
    `, [sourceId, configurationFingerprint])[0]?.count ?? 0)
  }

  saveSourceHealth(health: SourceHealth) {
    const retainedArticleCount = this.countRetainedLiveArticles(health.sourceId, health.configurationFingerprint ?? '')
    this.database.run(
      `INSERT INTO source_health (source_id, source_name, state, detail, article_count, checked_at, last_live_at, retained_article_count, configuration_fingerprint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id) DO UPDATE SET source_name = excluded.source_name, state = excluded.state,
         detail = excluded.detail, article_count = excluded.article_count, checked_at = excluded.checked_at,
         last_live_at = excluded.last_live_at, retained_article_count = excluded.retained_article_count,
         configuration_fingerprint = excluded.configuration_fingerprint`,
      [health.sourceId, health.sourceName, health.state, health.detail, health.articleCount, health.checkedAt, health.lastLiveAt, retainedArticleCount, health.configurationFingerprint],
    )
    this.mutationVersion += 1
  }

  listSourceHealth(): SourceHealth[] {
    return rows<Record<string, unknown>>(this.database, `
      SELECT source_id AS sourceId, source_name AS sourceName, state, detail,
        article_count AS articleCount, checked_at AS checkedAt, last_live_at AS lastLiveAt,
        retained_article_count AS retainedArticleCount,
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
      retainedArticleCount: Number(health.retainedArticleCount),
      configurationFingerprint: health.configurationFingerprint ? String(health.configurationFingerprint) : null,
    }))
  }

  persist(): Promise<boolean> {
    const snapshotStore = this.snapshotStore
    if (!snapshotStore) return Promise.resolve(false)
    if (this.mutationVersion === this.persistedMutationVersion) return Promise.resolve(true)
    const snapshot = this.database.export()
    const snapshotMutationVersion = this.mutationVersion
    let persisted = false
    const write = this.persistenceQueue.then(async () => {
      if (snapshotMutationVersion <= this.persistedMutationVersion) {
        persisted = true
        return
      }
      try {
        const result = await snapshotStore.save(snapshot, this.snapshotGeneration)
        if (result.status === 'saved') {
          this.snapshotGeneration = result.generation
          this.persistedMutationVersion = Math.max(this.persistedMutationVersion, snapshotMutationVersion)
          this.persistenceMessage = null
          persisted = true
        } else {
          this.persistenceMessage = DATABASE_CONFLICT_NOTICE
          persisted = false
        }
      } catch {
        this.persistenceMessage = null
        persisted = false
      }
    })
    this.persistenceQueue = write.catch(() => undefined)
    return write.then(() => persisted)
  }
}

function removeLegacySnapshot(storage: LegacyDatabaseStorage | undefined, expectedSnapshot: string) {
  try {
    if (storage?.getItem(BRIEF_DATABASE_KEY) === expectedSnapshot) storage.removeItem?.(BRIEF_DATABASE_KEY)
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
  expectedLegacySnapshot?: string,
): Promise<SqliteBriefRepository> {
  if (snapshotStore) {
    try {
      await snapshotStore.quarantine(snapshot, source)
      if (source === 'legacy-localstorage' && expectedLegacySnapshot !== undefined) removeLegacySnapshot(legacyStorage, expectedLegacySnapshot)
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
      const snapshot = databaseSnapshot(storedSnapshot)
      if (!snapshot) return recoverUnreadableSnapshot(createDatabase, snapshotStore, storedSnapshot, 'indexeddb')
      try {
        return new SqliteBriefRepository(createDatabase(snapshot.data), snapshotStore, null, snapshot.generation)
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
    return recoverUnreadableSnapshot(createDatabase, availableSnapshotStore, new TextEncoder().encode(encoded), 'legacy-localstorage', legacyStorage, encoded)
  }
  try {
    const repository = new SqliteBriefRepository(createDatabase(data), availableSnapshotStore, storageNotice, null, true)
    if (availableSnapshotStore && await repository.persist()) removeLegacySnapshot(legacyStorage, encoded)
    return repository
  } catch {
    return recoverUnreadableSnapshot(createDatabase, availableSnapshotStore, data, 'legacy-localstorage', legacyStorage, encoded)
  }
}

export async function openSqliteBriefRepository(legacyStorage?: LegacyDatabaseStorage): Promise<SqliteBriefRepository> {
  const SQL = await initSqlJs({ locateFile: () => wasmUrl })
  const snapshotStore = typeof indexedDB === 'undefined' ? undefined : new IndexedDbSnapshotStore(indexedDB)
  return restoreSqliteBriefRepository((data) => new SQL.Database(data), snapshotStore, legacyStorage)
}
