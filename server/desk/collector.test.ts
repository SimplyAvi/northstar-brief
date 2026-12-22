import { describe, expect, it } from 'vitest'
import { pollAll } from './collector.ts'
import { bundledFeeds } from './feeds.ts'
import { savedFeedFetcher } from './fixtures.ts'
import { DeskStore, RETENTION_MS } from './store.ts'

const NOW = Date.UTC(2026, 11, 22, 12)
const feeds = bundledFeeds('http://127.0.0.1:1200')

// Source: the goal's collector - polls every feed, removes duplicates by link and id, keeps 30 days, shows each source's last success or error.
describe('collector on saved real feeds', () => {
  it('stores items once across repeated polls and records each source as success or error', async () => {
    const store = new DeskStore(':memory:')
    await pollAll(store, feeds, savedFeedFetcher, NOW)
    const first = store.countItems()
    expect(first).toBeGreaterThan(100)
    await pollAll(store, feeds, savedFeedFetcher, NOW + 15 * 60_000)
    expect(store.countItems()).toBe(first)

    const status = new Map(store.listSourceStatus().map((s) => [s.name, s]))
    expect(status.get('Manufacturing Dive')).toMatchObject({ lastSuccessAt: NOW + 15 * 60_000, lastError: null, lastCount: 10 })
    expect(status.get('SEC press releases')?.lastError).toBe('Response is not an RSS or Atom feed')
    expect(status.get('NPR News')?.lastError).toBe('HTTP 404')
  })

  it('files each item under its feed segment so a headline reaches the right digest', async () => {
    const store = new DeskStore(':memory:')
    await pollAll(store, feeds, savedFeedFetcher, NOW)
    const manufacturing = store.recentItems(['Manufacturing'], 0, 500).map((i) => i.source)
    expect(new Set(manufacturing)).toEqual(new Set(['Manufacturing Dive', 'Supply Chain Dive', 'NAM news', 'Census economic indicators', 'NAM (X)']))
  })

  it('removes items older than 30 days when it polls', async () => {
    const store = new DeskStore(':memory:')
    await pollAll(store, feeds, savedFeedFetcher, NOW)
    const kept = store.countItems()
    await pollAll(store, [], savedFeedFetcher, NOW + RETENTION_MS + 40 * 86_400_000)
    expect(store.countItems()).toBeLessThan(kept)
    expect(store.countItems()).toBe(0)
  })

  it('drops a repeated link even when a different feed lists it under a new id', () => {
    const store = new DeskStore(':memory:')
    const feed = feeds[0]
    const item = { title: 'Same story', link: 'https://example.com/a', publishedAt: NOW, snippet: '' }
    expect(store.saveItems(feed, [{ ...item, id: 'one' }], NOW)).toBe(1)
    expect(store.saveItems(feeds[1], [{ ...item, id: 'two' }], NOW)).toBe(0)
  })
})
