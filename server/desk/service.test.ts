import { describe, expect, it } from 'vitest'
import { bundledFeeds } from './feeds.ts'
import { savedFeedFetcher } from './fixtures.ts'
import { recordedModel, seedRecordedDigests } from './seed.ts'
import { DeskService } from './service.ts'
import { DeskStore } from './store.ts'

const NOW = Date.UTC(2026, 11, 22, 12)
const FRIDAY = Date.UTC(2026, 11, 25, 12)

// Source: the goal's Refresh button, sector recaps (daily top 3, Friday 7-day recap) and drafts that need the author's required take.
describe('desk service', () => {
  it('Refresh collects the saved feeds and then summarizes a segment', async () => {
    const store = new DeskStore(':memory:')
    const service = new DeskService({ store, rsshub: 'http://127.0.0.1:1200', fetcher: savedFeedFetcher, now: () => NOW + 3 * 3_600_000, model: { model: 'm', completeJson: async () => ({ big_picture: 'Hello', stories: [{ title: 'S', what_happened: 'W', players: [], money: [], worker: { pros: [], cons: [] }, wealthy: { pros: [], cons: [] }, what_it_means: 'M', sources: [0] }] }) } })
    expect(service.startRefresh('Manufacturing')).toBe(true)
    expect(service.startRefresh('Manufacturing')).toBe(false)
    await new Promise<void>((resolve) => { const t = setInterval(() => { if (!service.job.running) { clearInterval(t); resolve() } }, 10) })
    expect(store.listSourceStatus().length).toBe(bundledFeeds('http://127.0.0.1:1200').length)
    expect(store.latestDigests().map((d) => d.segment)).toEqual(['Manufacturing'])
    expect(service.job.errors).toEqual([])
  })

  it('builds the three sector recaps with at most three stories, and the Manufacturing recap includes tagged stories from other segments', async () => {
    const store = new DeskStore(':memory:')
    await seedRecordedDigests(store, NOW)
    const service = new DeskService({ store, rsshub: '', now: () => NOW + 3_600_000 })
    const { weekly, recaps } = service.recaps()
    expect(weekly).toBe(false)
    expect(recaps.map((r) => r.name)).toEqual(['Tech', 'Finance', 'Manufacturing'])
    for (const recap of recaps) expect(recap.stories.length).toBeGreaterThan(0), expect(recap.stories.length).toBeLessThanOrEqual(3)
    expect(recaps[1].stories.every((s) => ['Business and markets', 'Jobs and economy'].includes(s.segment))).toBe(true)
  })

  it('switches to a seven-day recap on Fridays', async () => {
    const store = new DeskStore(':memory:')
    await seedRecordedDigests(store, NOW)
    expect(new DeskService({ store, rsshub: '', now: () => FRIDAY }).recaps().weekly).toBe(true)
  })

  it('refuses a draft without the required one-line take', async () => {
    const store = new DeskStore(':memory:')
    await seedRecordedDigests(store, NOW)
    const service = new DeskService({ store, rsshub: '', model: recordedModel })
    await expect(service.draft(1, 0, 'agree', '   ')).rejects.toThrow('Write your one-line take first')
  })

  it('saves a draft with its status and the voice samples it was written from', async () => {
    const store = new DeskStore(':memory:')
    await seedRecordedDigests(store, NOW)
    const service = new DeskService({ store, rsshub: '', model: recordedModel })
    service.setVoiceSamples(['One', ' ', 'Two'])
    expect(service.voiceSamples()).toEqual(['One', 'Two'])
    const draft = await service.draft(store.latestDigests().find((d) => d.segment === 'Manufacturing')!.id, 0, 'explain', 'Investment money is flowing into reshoring')
    expect(draft.status).toBe('draft')
    expect(store.updateDraft(draft.id, { status: 'opened-x' }, NOW)?.status).toBe('opened-x')
  })
})
