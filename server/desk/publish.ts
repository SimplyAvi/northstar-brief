import { BufferClient, BufferError, FREE_QUEUE_LIMIT, type BufferChannel, type BufferStatus } from './buffer.ts'
import type { SecretStore } from './keychain.ts'
import { DEFAULT_TIMES, nextSlot, parseTimes } from './schedule.ts'
import type { DeskStore, PublicationRow, PublishTarget } from './store.ts'

export const KEY_NAME = 'buffer-api-key'
const SETTINGS_KEY = 'publishing'
const SERVICE_OF: Record<PublishTarget, string> = { x: 'twitter', linkedin: 'linkedin' }
export const TARGET_LABEL: Record<PublishTarget, string> = { x: 'X', linkedin: 'LinkedIn' }
/** Buffer accepts 280 characters on X; the draft check already holds drafts under 270. */
const X_LIMIT = 280
const LINKEDIN_LIMIT = 3000
const WARN_AT = FREE_QUEUE_LIMIT - 2

export interface PublishingSettings {
  organizationId: string
  channels: Partial<Record<PublishTarget, string>>
  times: string[]
  available: BufferChannel[]
}

export interface PublishingState extends PublishingSettings {
  keySaved: boolean
  queues: Partial<Record<PublishTarget, number>>
  limit: number
  notices: string[]
  publications: PublicationRow[]
}

export interface PublisherOptions {
  store: DeskStore
  secrets: SecretStore
  bufferUrl?: string
  fetcher?: typeof fetch
  now: () => number
}

/**
 * Sends approved drafts to Buffer's queue. The only path to Buffer's createPost is approve(), which a person triggers
 * for one draft; no schedule or timer sends anything on its own, so nothing leaves without Approve.
 */
export class Publisher {
  private readonly inFlight = new Set<string>()
  private readonly options: PublisherOptions
  constructor(options: PublisherOptions) { this.options = options }

  private get store() { return this.options.store }

  settings(): PublishingSettings {
    return { organizationId: '', channels: {}, times: DEFAULT_TIMES, available: [], ...this.store.getSetting<Partial<PublishingSettings>>(SETTINGS_KEY, {}) }
  }

  private save(patch: Partial<PublishingSettings>) { this.store.setSetting(SETTINGS_KEY, { ...this.settings(), ...patch }) }

  async saveKey(key: string) { await this.options.secrets.set(KEY_NAME, key.trim()) }
  async removeKey() { await this.options.secrets.remove(KEY_NAME) }

  private async client(): Promise<BufferClient> {
    const key = await this.options.secrets.get(KEY_NAME)
    if (!key) throw new BufferError('Save a Buffer API key in Settings first.')
    return new BufferClient(key, this.options.bufferUrl, this.options.fetcher)
  }

  /** Reads the account's channels and picks the X and LinkedIn ones when each appears once; otherwise the person chooses. */
  async connect(): Promise<PublishingSettings> {
    const client = await this.client()
    const [organization] = await client.organizations()
    if (!organization) throw new BufferError('This Buffer account has no organization.')
    const available = (await client.channels(organization.id)).filter((c) => !c.disconnected)
    const channels: PublishingSettings['channels'] = {}
    for (const target of ['x', 'linkedin'] as const) {
      const matches = available.filter((c) => c.service === SERVICE_OF[target])
      if (matches.length === 1) channels[target] = matches[0].id
    }
    this.save({ organizationId: organization.id, available, channels })
    return this.settings()
  }

  configure(patch: { channels?: Partial<Record<PublishTarget, string>>; times?: unknown }) {
    const current = this.settings()
    const channels = { ...current.channels }
    for (const target of ['x', 'linkedin'] as const) {
      const id = patch.channels?.[target]
      if (id === undefined) continue
      if (id && !current.available.some((c) => c.id === id && c.service === SERVICE_OF[target])) throw new Error(`That is not one of your ${TARGET_LABEL[target]} channels in Buffer.`)
      if (id) channels[target] = id; else delete channels[target]
    }
    this.save({ channels, ...(patch.times !== undefined ? { times: parseTimes(patch.times) } : {}) })
  }

  async state(): Promise<PublishingState> {
    const settings = this.settings()
    const keySaved = !!(await this.options.secrets.get(KEY_NAME))
    const state: PublishingState = { ...settings, keySaved, queues: {}, limit: FREE_QUEUE_LIMIT, notices: [], publications: this.store.listPublications() }
    if (!keySaved || !settings.organizationId) return state
    try {
      const client = await this.client()
      for (const target of ['x', 'linkedin'] as const) {
        const id = settings.channels[target]
        if (!id) continue
        const count = await client.scheduledCount(settings.organizationId, id)
        state.queues[target] = count
        const note = queueNotice(TARGET_LABEL[target], count, state.limit)
        if (note) state.notices.push(note)
      }
    } catch (error) {
      state.notices.push(`Could not read Buffer's queue: ${error instanceof Error ? error.message : String(error)}`)
    }
    return state
  }

  /**
   * Approves one draft for the chosen channels. The posts are scheduled at the next free weekday slot of each channel.
   * Each target is independent: one that fails (full queue, Buffer error) is reported and the others still go.
   */
  async approve(draftId: number, targets: PublishTarget[]): Promise<{ published: PublicationRow[]; problems: string[] }> {
    const draft = this.store.getDraft(draftId)
    if (!draft) throw new Error('Draft not found')
    if (!targets.length) throw new Error('Pick X, LinkedIn or both')
    const settings = this.settings()
    const client = await this.client()
    const published: PublicationRow[] = []
    const problems: string[] = []
    for (const target of new Set(targets)) {
      const label = TARGET_LABEL[target]
      const lock = `${draftId}/${target}`
      if (this.inFlight.has(lock)) { problems.push(`${label}: already being sent`); continue }
      this.inFlight.add(lock)
      try {
        const channelId = settings.channels[target]
        const text = (target === 'x' ? draft.xText : draft.linkedinText).trim()
        if (!channelId || !settings.organizationId) throw new Error(`Choose your ${label} channel in Settings first.`)
        if (!text) throw new Error('The post is empty.')
        if (text.length > (target === 'x' ? X_LIMIT : LINKEDIN_LIMIT)) throw new Error('The post is too long for the channel.')
        if (this.store.listPublications(draftId).some((p) => p.target === target)) throw new Error('Already sent to Buffer.')
        const queued = await client.scheduledCount(settings.organizationId, channelId)
        if (queued >= FREE_QUEUE_LIMIT) throw new Error(`The ${label} queue already holds ${queued} of ${FREE_QUEUE_LIMIT} posts (Buffer Free's limit). Wait for one to go out or remove one in Buffer.`)
        const due = nextSlot(this.options.now(), settings.times, this.store.takenSlots(channelId))
        const post = await client.createScheduledPost(channelId, text, due)
        const now = this.options.now()
        const row = this.store.savePublication({ draftId, target, channelId, text, postId: post.id, dueAt: due.getTime(), status: post.status, createdAt: now, updatedAt: now })
        if (row) published.push(row)
      } catch (error) {
        problems.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        this.inFlight.delete(lock)
      }
    }
    return { published, problems }
  }

  /** Reads each unfinished post back from Buffer; only a post Buffer reports as NOT_FOUND is shown as an error; a refused key or a Buffer outage leaves every post as it was. */
  async refreshStatus(): Promise<PublicationRow[]> {
    const open = this.store.listPublications().filter((p) => p.status === 'scheduled' || p.status === 'sending')
    if (!open.length) return []
    const client = await this.client()
    for (const row of open) {
      let status: BufferStatus | 'missing' = 'missing'
      let due: number | null = null
      try {
        const post = await client.post(row.postId)
        status = post.status
        due = post.dueAt ? Date.parse(post.dueAt) : null
      } catch (error) {
        if (!(error instanceof BufferError && error.code === 'NOT_FOUND')) throw error
      }
      this.store.updatePublication(row.id, status === 'missing' ? 'error' : status, Number.isFinite(due) ? due : null, this.options.now())
    }
    return this.store.listPublications()
  }
}

export function queueNotice(label: string, count: number, limit: number): string | null {
  if (count >= limit) return `${label} queue is full (${count} of ${limit}). Posts cannot be added until one goes out.`
  if (count >= WARN_AT) return `${label} queue holds ${count} of ${limit} posts.`
  return null
}
