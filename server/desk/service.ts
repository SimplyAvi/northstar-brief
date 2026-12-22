import { bundledFeeds, feedId, SEGMENTS, type Feed, type Segment } from './feeds.ts'
import { pollAll, POLL_INTERVAL_MS, type FeedFetcher, defaultFetcher } from './collector.ts'
import { runAllDigests, runSegmentDigest, type Digest } from './digest.ts'
import { generateDraft, STANCES, type Stance } from './drafts.ts'
import { defaultModelConfig, openAiCompatibleClient, type ModelClient, type ModelConfig } from './llm.ts'
import { buildRecap, RECAPS, type RecapName } from './recaps.ts'
import { macKeychain, type SecretStore } from './keychain.ts'
import { Publisher } from './publish.ts'
import type { DeskStore, PublishTarget } from './store.ts'

export interface JobState { running: boolean; step: string; startedAt: number | null; finishedAt: number | null; errors: string[] }

export interface DeskOptions {
  store: DeskStore
  rsshub: string
  fetcher?: FeedFetcher
  model?: ModelClient
  now?: () => number
  secrets?: SecretStore
  bufferUrl?: string
  bufferFetch?: typeof fetch
}

const DAY = 86_400_000
const VOICE_KEY = 'voice-samples'
const REMOVED_KEY = 'removed-feeds'
const CUSTOM_KEY = 'custom-feeds'
const MODEL_KEY = 'model-config'

export class DeskService {
  readonly store: DeskStore
  private readonly options: DeskOptions
  private timer: NodeJS.Timeout | null = null
  job: JobState = { running: false, step: 'idle', startedAt: null, finishedAt: null, errors: [] }

  constructor(options: DeskOptions) {
    this.options = options
    this.store = options.store
    this.publisher = new Publisher({ store: options.store, secrets: options.secrets ?? macKeychain(), bufferUrl: options.bufferUrl, fetcher: options.bufferFetch, now: () => this.now() })
  }

  readonly publisher: Publisher

  private now() { return this.options.now?.() ?? Date.now() }

  modelConfig(): ModelConfig { return { ...defaultModelConfig(), ...this.store.getSetting<Partial<ModelConfig>>(MODEL_KEY, {}) } }
  setModelConfig(config: Partial<ModelConfig>) {
    const clean: Partial<ModelConfig> = {}
    for (const key of ['baseUrl', 'model', 'apiKey'] as const) if (typeof config[key] === 'string' && config[key]!.trim()) clean[key] = config[key]!.trim()
    this.store.setSetting(MODEL_KEY, clean)
  }
  private model(): ModelClient { return this.options.model ?? openAiCompatibleClient(this.modelConfig()) }

  feeds(): Feed[] {
    const removed = new Set(this.store.getSetting<string[]>(REMOVED_KEY, []))
    const custom = this.store.getSetting<Feed[]>(CUSTOM_KEY, [])
    return [...bundledFeeds(this.options.rsshub), ...custom].filter((f) => !removed.has(f.id))
  }

  addFeed(name: string, url: string, segment: string): Feed {
    if (!/^https?:\/\//.test(url)) throw new Error('A feed address must start with http:// or https://')
    if (!(SEGMENTS as readonly string[]).includes(segment)) throw new Error('Unknown segment')
    const feed: Feed = { id: feedId(url), name: name.trim() || url, url, segment: segment as Segment, custom: true }
    const custom = this.store.getSetting<Feed[]>(CUSTOM_KEY, []).filter((f) => f.id !== feed.id)
    this.store.setSetting(CUSTOM_KEY, [...custom, feed])
    this.store.setSetting(REMOVED_KEY, this.store.getSetting<string[]>(REMOVED_KEY, []).filter((id) => id !== feed.id))
    return feed
  }

  removeFeed(id: string) {
    const custom = this.store.getSetting<Feed[]>(CUSTOM_KEY, [])
    if (custom.some((f) => f.id === id)) this.store.setSetting(CUSTOM_KEY, custom.filter((f) => f.id !== id))
    else this.store.setSetting(REMOVED_KEY, [...new Set([...this.store.getSetting<string[]>(REMOVED_KEY, []), id])])
    this.store.removeSourceStatus(id)
  }

  voiceSamples(): string[] { return this.store.getSetting<string[]>(VOICE_KEY, []) }
  setVoiceSamples(samples: string[]) { this.store.setSetting(VOICE_KEY, samples.map((s) => s.trim()).filter(Boolean).slice(0, 10)) }

  collect() { return pollAll(this.store, this.feeds(), this.options.fetcher ?? defaultFetcher, this.now()) }

  startCollecting() {
    if (this.timer) return
    void this.collect().catch(() => {})
    this.timer = setInterval(() => void this.collect().catch(() => {}), POLL_INTERVAL_MS)
    this.timer.unref()
  }

  stopCollecting() { if (this.timer) clearInterval(this.timer); this.timer = null }

  /** Polls feeds, then summarizes one segment or all of them; only one such job runs at a time. */
  startRefresh(segment?: Segment): boolean {
    if (this.job.running) return false
    this.job = { running: true, step: 'Collecting feeds', startedAt: this.now(), finishedAt: null, errors: [] }
    void (async () => {
      try {
        await this.collect()
        if (segment) {
          this.job.step = `Summarizing ${segment}`
          if ((await runSegmentDigest(this.store, this.model(), segment, { now: this.now() })) === null) this.job.errors.push(`No recent headlines for ${segment}`)
        } else {
          const results = await runAllDigests(this.store, this.model(), { now: this.now(), onProgress: (s, state, detail) => { this.job.step = state === 'start' ? `Summarizing ${s}` : this.job.step; if (state === 'error') this.job.errors.push(`${s}: ${detail}`) } })
          for (const r of results) if (r.id === null && !r.error) this.job.errors.push(`No recent headlines for ${r.segment}`)
        }
      } catch (error) {
        this.job.errors.push(error instanceof Error ? error.message : String(error))
      } finally {
        this.job = { ...this.job, running: false, step: 'idle', finishedAt: this.now() }
      }
    })()
    return true
  }

  recaps() {
    const now = this.now()
    const friday = new Date(now).getDay() === 5
    const rows = friday ? this.store.digestsBetween(now - 7 * DAY, now + 1) : this.store.latestDigests()
    const recent = friday ? rows : rows.filter((r) => r.generatedAt >= now - DAY)
    return { weekly: friday, recaps: (Object.keys(RECAPS) as RecapName[]).map((name) => ({ name, stories: buildRecap(name, recent) })) }
  }

  async draft(digestId: number, storyIndex: number, stance: string, take: string) {
    if (!take.trim()) throw new Error('Write your one-line take first')
    if (!(STANCES as readonly string[]).includes(stance)) throw new Error('Unknown stance')
    const row = this.store.getDigest(digestId)
    const story = (row?.digest as Digest | undefined)?.stories[storyIndex]
    if (!row || !story) throw new Error('Story not found')
    const cited = story.sources.map((i) => row.headlines[i])
    const result = await generateDraft(this.model(), story, cited, stance as Stance, take.trim(), this.voiceSamples())
    const now = this.now()
    const id = this.store.saveDraft({ digestId, storyIndex, storyTitle: story.title, stance, take: take.trim(), ...result, status: 'draft', createdAt: now, updatedAt: now })
    return this.store.listDrafts().find((d) => d.id === id)!
  }
}

export async function approveDraft(service: DeskService, draftId: number, body: { targets: PublishTarget[]; xText?: string; linkedinText?: string }) {
  // The text on screen is what the person approved, so it is saved first and then sent from the saved draft.
  const patch = { ...(typeof body.xText === 'string' ? { xText: body.xText } : {}), ...(typeof body.linkedinText === 'string' ? { linkedinText: body.linkedinText } : {}) }
  if (Object.keys(patch).length) service.store.updateDraft(draftId, patch, Date.now())
  return service.publisher.approve(draftId, body.targets)
}
