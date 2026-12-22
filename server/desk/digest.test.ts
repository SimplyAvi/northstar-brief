import { describe, expect, it } from 'vitest'
import { amountStated, dollarAmounts, validateDigest, runSegmentDigest, runAllDigests, type Digest } from './digest.ts'
import { recordedHeadlines, recordedRun } from './fixtures.ts'
import type { ModelClient } from './llm.ts'
import { DeskStore } from './store.ts'
import { bundledFeeds } from './feeds.ts'

const NOW = Date.UTC(2026, 11, 22, 12)
const manufacturing = recordedRun().segments.Manufacturing
const headlines = recordedHeadlines('Manufacturing', NOW)

// Source: the goal's checks - amount only when a cited headline states it, drop citations to no headline, stories with no sources, and empty pros or cons.
describe('dollar amounts in headlines', () => {
  it('reads the amount styles real headlines use', () => {
    expect(dollarAmounts('DuPont acquiring Nelipak in $1.63B all-cash healthcare packaging deal')).toEqual([1.63e9])
    expect(dollarAmounts('US Steel invests $475 million; a $1.1 trillion defense bill stalls')).toEqual([475e6, 1.1e12])
    expect(dollarAmounts('Musk gives 20 billion dollars')).toEqual([20e9])
    expect(dollarAmounts('Imports rose 0.8% in November')).toEqual([])
  })
})

describe('validating recorded qwen3.8:27b output for Manufacturing', () => {
  const digest = validateDigest(manufacturing.digest, headlines)
  const story = digest.stories[0]

  it('keeps the amounts the cited headlines state', () => {
    const flows = story.money.map((m) => [m.from, m.to, m.amount_usd])
    expect(flows).toContainEqual(['DuPont', 'Nelipak', 1_630_000_000])
    expect(amountStated(1_630_000_000, [headlines[0]])).toBe(true)
  })

  it('drops a money flow whose amount no cited headline states', () => {
    const invented = JSON.parse(JSON.stringify(manufacturing.digest)) as Digest
    invented.stories[0].money[0].amount_usd = 9_900_000_000
    const checked = validateDigest(invented, headlines)
    expect(checked.stories[0].money.find((m) => m.from === 'DuPont')).toBeUndefined()
    expect(checked.stories[0].money.find((m) => m.from === 'US Steel')?.amount_usd).toBe(475_000_000)
  })

  it('drops every flow the model gave without an amount, such as an export rule', () => {
    const raw = JSON.parse(JSON.stringify(manufacturing.digest)) as Digest
    raw.stories[0].money.push({ from: 'Pentagon', to: 'Atomic Industries', amount_usd: null, for: 'loan terms' })
    const checked = validateDigest(raw, headlines)
    expect(checked.stories.flatMap((s) => s.money).every((m) => typeof m.amount_usd === 'number')).toBe(true)
    expect(checked.stories[0].money.map((m) => m.for)).not.toContain('loan terms')
    expect(headlines[raw.stories[0].sources.find((i) => /Atomic/.test(headlines[i].title))!].title).toMatch(/Pentagon/)
  })

  it('drops citations to headlines that do not exist and a story left with no source', () => {
    const raw = JSON.parse(JSON.stringify(manufacturing.digest)) as Digest
    raw.stories[0].sources = [0, 9999, -1]
    raw.stories[1].sources = [500]
    const checked = validateDigest(raw, headlines)
    expect(checked.stories[0].sources).toEqual([0])
    expect(checked.stories.map((s) => s.title)).not.toContain(raw.stories[1].title)
  })

  it('removes pros and cons that only say nothing was stated', () => {
    const raw = JSON.parse(JSON.stringify(manufacturing.digest)) as Digest
    raw.stories[0].worker.pros = ['None explicitly stated.', 'New jobs may be created, such as 750 at Path Robotics.']
    raw.stories[0].wealthy.cons = ['None stated']
    const checked = validateDigest(raw, headlines)
    expect(checked.stories[0].worker.pros).toEqual(['New jobs may be created, such as 750 at Path Robotics.'])
    expect(checked.stories[0].wealthy.cons).toEqual([])
  })

  it('keeps at most four stories and the big-picture line', () => {
    expect(digest.stories.length).toBeLessThanOrEqual(4)
    expect(digest.big_picture).toMatch(/^Manufacturing faces mixed signals/)
  })
})

describe('running a segment digest', () => {
  const seeded = () => {
    const store = new DeskStore(':memory:')
    const feed = bundledFeeds('http://127.0.0.1:1200').find((f) => f.segment === 'Manufacturing')!
    store.saveItems(feed, manufacturing.input.map((h) => ({ id: h.link, title: h.title, link: h.link, snippet: h.desc, publishedAt: NOW - h.age_h * 3_600_000 })), NOW)
    return store
  }
  const replay: ModelClient = { model: 'qwen3.8:27b', completeJson: async () => manufacturing.digest }

  it('saves a validated digest with the headlines it cited, and skips a segment with no recent headlines', async () => {
    const store = seeded()
    const id = await runSegmentDigest(store, replay, 'Manufacturing', { now: NOW })
    const row = store.getDigest(id!)!
    expect(row.model).toBe('qwen3.8:27b')
    expect(row.headlines.length).toBe(manufacturing.input.length)
    expect(await runSegmentDigest(store, replay, 'Startups', { now: NOW })).toBeNull()
  })

  it('keeps going when the model fails on one segment and reports the error', async () => {
    const store = seeded()
    const failing: ModelClient = { model: 'm', completeJson: async () => { throw new Error('Model endpoint answered 500') } }
    const results = await runAllDigests(store, failing, { now: NOW })
    expect(results.find((r) => r.segment === 'Manufacturing')?.error).toBe('Model endpoint answered 500')
    expect(results).toHaveLength(8)
  })
})

// Source: the plan's analysis fix - a worker_call and a wealthy_call per story, each with a reason.
describe('who gains and who pays calls', () => {
  const raw = () => JSON.parse(JSON.stringify(manufacturing.digest)) as Digest

  it('keeps a call with a known verdict and a reason', () => {
    const input = raw()
    input.stories[0].worker_call = { verdict: 'pays', reason: '  Plant closures cost local jobs.  ' }
    expect(validateDigest(input, headlines).stories[0].worker_call).toEqual({ verdict: 'pays', reason: 'Plant closures cost local jobs.' })
  })

  it('drops a call with an unknown verdict or no reason, and still shows digests recorded before calls existed', () => {
    const input = raw()
    ;(input.stories[0] as unknown as Record<string, unknown>).worker_call = { verdict: 'thrives', reason: 'x' }
    ;(input.stories[0] as unknown as Record<string, unknown>).wealthy_call = { verdict: 'gains', reason: ' ' }
    const story = validateDigest(input, headlines).stories[0]
    expect(story.worker_call).toBeUndefined()
    expect(story.wealthy_call).toBeUndefined()
    expect(story.title).toBe((manufacturing.digest as Digest).stories[0].title)
  })
})
