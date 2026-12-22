import { describe, expect, it } from 'vitest'
import type { Digest } from './digest.ts'
import { recordedRun } from './fixtures.ts'
import { seedRecordedDigests } from './seed.ts'
import { DeskStore } from './store.ts'

// Source: the recorded-run replay bug where a replayed run cited the wrong headline for 18 of its 84 citations because equal-age headlines swapped places.
describe('recorded citations after replay', async () => {
  const store = new DeskStore(':memory:')
  await seedRecordedDigests(store, Date.UTC(2026, 11, 22, 12))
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
