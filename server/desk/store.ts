import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import type { FeedItem } from './rss.ts'
import type { Feed, Segment } from './feeds.ts'

export const RETENTION_MS = 30 * 24 * 3_600_000

export interface StoredItem {
  id: string
  sourceId: string
  source: string
  segment: Segment
  title: string
  link: string
  snippet: string
  publishedAt: number
}

export interface SourceStatus {
  sourceId: string
  name: string
  url: string
  segment: Segment
  lastSuccessAt: number | null
  lastErrorAt: number | null
  lastError: string | null
  lastCount: number
}

export interface Headline {
  index: number
  source: string
  title: string
  snippet: string
  link: string
  publishedAt: number
}

export interface DigestRow {
  id: number
  segment: string
  generatedAt: number
  runId: string
  model: string
  hours: number
  digest: unknown
  headlines: Headline[]
}

export interface DraftRow {
  id: number
  digestId: number
  storyIndex: number
  storyTitle: string
  stance: string
  take: string
  xText: string
  linkedinText: string
  warnings: string[]
  status: 'draft' | 'opened-x' | 'copied-linkedin' | 'posted'
  createdAt: number
  updatedAt: number
}

export type PublishTarget = 'x' | 'linkedin'

export interface PublicationRow {
  id: number
  draftId: number
  target: PublishTarget
  channelId: string
  text: string
  postId: string
  dueAt: number
  status: string
  createdAt: number
  updatedAt: number
}

const schema = `
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL, source TEXT NOT NULL, segment TEXT NOT NULL,
  title TEXT NOT NULL, link TEXT NOT NULL UNIQUE, snippet TEXT NOT NULL, published_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS items_segment_time ON items (segment, published_at DESC);
CREATE TABLE IF NOT EXISTS source_status (
  source_id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, segment TEXT NOT NULL,
  last_success_at INTEGER, last_error_at INTEGER, last_error TEXT, last_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS digests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, segment TEXT NOT NULL, generated_at INTEGER NOT NULL,
  run_id TEXT NOT NULL, model TEXT NOT NULL, hours INTEGER NOT NULL, digest TEXT NOT NULL, headlines TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS digests_time ON digests (generated_at DESC);
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, digest_id INTEGER NOT NULL, story_index INTEGER NOT NULL, story_title TEXT NOT NULL,
  stance TEXT NOT NULL, take TEXT NOT NULL, x_text TEXT NOT NULL, linkedin_text TEXT NOT NULL, warnings TEXT NOT NULL,
  status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS publications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id INTEGER NOT NULL, target TEXT NOT NULL, channel_id TEXT NOT NULL, text TEXT NOT NULL,
  post_id TEXT NOT NULL, due_at INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE (draft_id, target)
);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

export class DeskStore {
  readonly db: DatabaseSync

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec(schema)
  }

  close() { this.db.close() }

  /** Inserts new items; an item whose link or id is already stored is skipped, so repeat polls add nothing. */
  saveItems(feed: Feed, items: FeedItem[], fetchedAt: number): number {
    const insert = this.db.prepare('INSERT OR IGNORE INTO items (id, source_id, source, segment, title, link, snippet, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    let added = 0
    this.db.exec('BEGIN')
    try {
      for (const item of items) {
        const id = createHash('sha1').update(`${feed.id}\n${item.id}`).digest('hex')
        const result = insert.run(id, feed.id, feed.name, feed.segment, item.title, item.link, item.snippet, item.publishedAt ?? fetchedAt)
        added += Number(result.changes)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return added
  }

  pruneItems(now: number): number {
    return Number(this.db.prepare('DELETE FROM items WHERE published_at < ?').run(now - RETENTION_MS).changes)
  }

  countItems(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM items').get() as { n: number }).n)
  }

  recordSuccess(feed: Feed, count: number, at: number) {
    this.db.prepare(`INSERT INTO source_status (source_id, name, url, segment, last_success_at, last_count) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_id) DO UPDATE SET name = excluded.name, url = excluded.url, segment = excluded.segment, last_success_at = excluded.last_success_at, last_count = excluded.last_count, last_error = NULL`)
      .run(feed.id, feed.name, feed.url, feed.segment, at, count)
  }

  recordError(feed: Feed, message: string, at: number) {
    this.db.prepare(`INSERT INTO source_status (source_id, name, url, segment, last_error_at, last_error) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_id) DO UPDATE SET name = excluded.name, url = excluded.url, segment = excluded.segment, last_error_at = excluded.last_error_at, last_error = excluded.last_error`)
      .run(feed.id, feed.name, feed.url, feed.segment, at, message)
  }

  removeSourceStatus(sourceId: string) {
    this.db.prepare('DELETE FROM source_status WHERE source_id = ?').run(sourceId)
  }

  listSourceStatus(): SourceStatus[] {
    const rows = this.db.prepare('SELECT * FROM source_status ORDER BY segment, name').all() as Array<Record<string, string | number | null>>
    return rows.map((r) => ({ sourceId: String(r.source_id), name: String(r.name), url: String(r.url), segment: r.segment as Segment, lastSuccessAt: r.last_success_at as number | null, lastErrorAt: r.last_error_at as number | null, lastError: r.last_error as string | null, lastCount: Number(r.last_count) }))
  }

  recentItems(segments: Segment[], sinceMs: number, limit: number): StoredItem[] {
    const marks = segments.map(() => '?').join(',')
    const rows = this.db.prepare(`SELECT * FROM items WHERE segment IN (${marks}) AND published_at >= ? ORDER BY published_at DESC LIMIT ?`).all(...segments, sinceMs, limit) as Array<Record<string, string | number>>
    return rows.map((r) => ({ id: String(r.id), sourceId: String(r.source_id), source: String(r.source), segment: r.segment as Segment, title: String(r.title), link: String(r.link), snippet: String(r.snippet), publishedAt: Number(r.published_at) }))
  }

  saveDigest(row: Omit<DigestRow, 'id'>): number {
    const result = this.db.prepare('INSERT INTO digests (segment, generated_at, run_id, model, hours, digest, headlines) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(row.segment, row.generatedAt, row.runId, row.model, row.hours, JSON.stringify(row.digest), JSON.stringify(row.headlines))
    return Number(result.lastInsertRowid)
  }

  private digestFrom(r: Record<string, string | number>): DigestRow {
    return { id: Number(r.id), segment: String(r.segment), generatedAt: Number(r.generated_at), runId: String(r.run_id), model: String(r.model), hours: Number(r.hours), digest: JSON.parse(String(r.digest)), headlines: JSON.parse(String(r.headlines)) }
  }

  getDigest(id: number): DigestRow | null {
    const row = this.db.prepare('SELECT * FROM digests WHERE id = ?').get(id) as Record<string, string | number> | undefined
    return row ? this.digestFrom(row) : null
  }

  latestDigests(before = Number.MAX_SAFE_INTEGER): DigestRow[] {
    const rows = this.db.prepare('SELECT * FROM digests WHERE id IN (SELECT MAX(id) FROM digests WHERE generated_at < ? GROUP BY segment)').all(before) as Array<Record<string, string | number>>
    return rows.map((r) => this.digestFrom(r))
  }

  digestsBetween(from: number, to: number): DigestRow[] {
    const rows = this.db.prepare('SELECT * FROM digests WHERE generated_at >= ? AND generated_at < ? ORDER BY generated_at DESC').all(from, to) as Array<Record<string, string | number>>
    return rows.map((r) => this.digestFrom(r))
  }

  digestTimes(since: number): number[] {
    return (this.db.prepare('SELECT generated_at FROM digests WHERE generated_at >= ? ORDER BY generated_at DESC').all(since) as Array<{ generated_at: number }>).map((r) => r.generated_at)
  }

  pruneDigests(now: number): number {
    return Number(this.db.prepare('DELETE FROM digests WHERE generated_at < ?').run(now - RETENTION_MS).changes)
  }

  saveDraft(row: Omit<DraftRow, 'id'>): number {
    const result = this.db.prepare('INSERT INTO drafts (digest_id, story_index, story_title, stance, take, x_text, linkedin_text, warnings, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.digestId, row.storyIndex, row.storyTitle, row.stance, row.take, row.xText, row.linkedinText, JSON.stringify(row.warnings), row.status, row.createdAt, row.updatedAt)
    return Number(result.lastInsertRowid)
  }

  private draftFrom(r: Record<string, string | number>): DraftRow {
    return { id: Number(r.id), digestId: Number(r.digest_id), storyIndex: Number(r.story_index), storyTitle: String(r.story_title), stance: String(r.stance), take: String(r.take), xText: String(r.x_text), linkedinText: String(r.linkedin_text), warnings: JSON.parse(String(r.warnings)), status: r.status as DraftRow['status'], createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) }
  }

  listDrafts(): DraftRow[] {
    return (this.db.prepare('SELECT * FROM drafts ORDER BY id DESC LIMIT 100').all() as Array<Record<string, string | number>>).map((r) => this.draftFrom(r))
  }

  updateDraft(id: number, patch: Partial<Pick<DraftRow, 'xText' | 'linkedinText' | 'status'>>, now: number): DraftRow | null {
    const current = (this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(id) as Record<string, string | number> | undefined)
    if (!current) return null
    const next = { ...this.draftFrom(current), ...patch }
    this.db.prepare('UPDATE drafts SET x_text = ?, linkedin_text = ?, status = ?, updated_at = ? WHERE id = ?').run(next.xText, next.linkedinText, next.status, now, id)
    return { ...next, updatedAt: now }
  }

  private publicationFrom(r: Record<string, string | number>): PublicationRow {
    return { id: Number(r.id), draftId: Number(r.draft_id), target: r.target as PublishTarget, channelId: String(r.channel_id), text: String(r.text), postId: String(r.post_id), dueAt: Number(r.due_at), status: String(r.status), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) }
  }

  /** The unique (draft, target) pair means a draft can reach a channel once, however many times Approve is pressed. */
  savePublication(row: Omit<PublicationRow, 'id'>): PublicationRow | null {
    const result = this.db.prepare('INSERT OR IGNORE INTO publications (draft_id, target, channel_id, text, post_id, due_at, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.draftId, row.target, row.channelId, row.text, row.postId, row.dueAt, row.status, row.createdAt, row.updatedAt)
    return Number(result.changes) ? { ...row, id: Number(result.lastInsertRowid) } : null
  }

  listPublications(draftId?: number): PublicationRow[] {
    const rows = (draftId === undefined ? this.db.prepare('SELECT * FROM publications ORDER BY id DESC LIMIT 200').all() : this.db.prepare('SELECT * FROM publications WHERE draft_id = ? ORDER BY id').all(draftId)) as Array<Record<string, string | number>>
    return rows.map((r) => this.publicationFrom(r))
  }

  /** Due times already held on a channel, so two approved posts never take the same slot. */
  takenSlots(channelId: string): Set<number> {
    return new Set((this.db.prepare("SELECT due_at FROM publications WHERE channel_id = ? AND status IN ('scheduled', 'sending')").all(channelId) as Array<{ due_at: number }>).map((r) => r.due_at))
  }

  updatePublication(id: number, status: string, dueAt: number | null, now: number) {
    this.db.prepare('UPDATE publications SET status = ?, due_at = COALESCE(?, due_at), updated_at = ? WHERE id = ?').run(status, dueAt, now, id)
  }

  getDraft(id: number): DraftRow | null {
    const row = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(id) as Record<string, string | number> | undefined
    return row ? this.draftFrom(row) : null
  }

  getSetting<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined
    return row ? (JSON.parse(row.value) as T) : fallback
  }

  setSetting(key: string, value: unknown) {
    this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))
  }
}
