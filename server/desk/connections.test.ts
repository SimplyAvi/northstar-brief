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

  it('matches a body named with or without a leading US, so Manufacturing joins the Congress topics', () => {
    for (const other of ['News', 'Business and markets', 'AI and tech']) expect(names(other, 'Manufacturing')).toEqual(['US Congress'])
  })

  it('lists the stories on each side that name a shared player', () => {
    const link = connections.find((c) => c.a === 'AI and tech' && c.b === 'Startups')!
    const openai = link.shared.find((p) => p.name === 'OpenAI')!
    expect(openai.a.length).toBeGreaterThan(0)
    expect(openai.b.length).toBeGreaterThan(0)
    const titles = (segment: string) => (store.latestDigests().find((r) => r.segment === segment)!.digest as Digest).stories.filter((st) => st.players.some((p) => p.name === 'OpenAI')).map((st) => st.title)
    expect(openai.a).toEqual(titles('AI and tech'))
    expect(openai.b).toEqual(titles('Startups'))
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
