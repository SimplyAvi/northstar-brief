import { describe, expect, it } from 'vitest'
import { buildConnections } from './connections.ts'
import { DeskStore, type DigestRow } from './store.ts'
import { seedRecordedDigests } from './seed.ts'
import { recordedRun } from './fixtures.ts'
import type { Digest } from './digest.ts'

const NOW = Date.UTC(2026, 11, 22, 12)

// Source: the request to summarize how one topic relates to another, drawn as a chart; checked on the recorded qwen3.8:27b run.
describe('topic connections from the recorded run', async () => {
  const store = new DeskStore(':memory:')
  await seedRecordedDigests(store, NOW)
  const connections = buildConnections(store.latestDigests())
  const names = (a: string, b: string) => connections.find((c) => c.a === a && c.b === b)?.shared.map((p) => p.name)

  it('links topics whose digests name the same company', () => {
    expect(names('AI and tech', 'Startups')).toEqual(expect.arrayContaining(['OpenAI', 'Anthropic', 'Microsoft']))
    expect(names('Startups', 'Cybersecurity')).toEqual(expect.arrayContaining(['Google']))
  })

  it('does not link topics that share no player', () => {
    expect(names('Startups', 'Government policy')).toBeUndefined()
  })

  it('never links topics only through the public or workers', () => {
    const digest = (segment: string, players: Array<{ name: string; kind: string }>) => ({ segment, digest: { big_picture: '', stories: [{ players }] } }) as unknown as DigestRow
    const linked = buildConnections([
      digest('News', [{ name: 'American workers', kind: 'workers' }, { name: 'The public', kind: 'public' }, { name: 'Exxon', kind: 'company' }]),
      digest('Startups', [{ name: 'American workers', kind: 'workers' }, { name: 'The public', kind: 'public' }, { name: 'Exxon', kind: 'company' }]),
      digest('Manufacturing', [{ name: 'American workers', kind: 'workers' }, { name: 'The public', kind: 'public' }]),
    ])
    expect(linked.map((c) => [c.a, c.b, c.shared.map((p) => p.name)])).toEqual([['News', 'Startups', ['Exxon']]])
  })

  it('lists the strongest link first', () => {
    const sizes = connections.map((c) => c.shared.length)
    expect(sizes).toEqual([...sizes].sort((x, y) => y - x))
  })
})

// Source: the recorded-run replay bug where a replayed run cited the wrong headline for 18 of its 84 citations because equal-age headlines swapped places.
describe('recorded citations after replay', async () => {
  const store = new DeskStore(':memory:')
  await seedRecordedDigests(store, NOW)
  it('resolve to the headline the model was shown at that number', () => {
    const run = recordedRun()
    let checked = 0
    for (const row of store.latestDigests()) {
      const recorded = run.segments[row.segment as keyof typeof run.segments]
      for (const story of (row.digest as Digest).stories) for (const i of story.sources) { expect(row.headlines[i].title).toBe(recorded.input[i].title); checked++ }
    }
    expect(checked).toBeGreaterThan(80)
  })
})
