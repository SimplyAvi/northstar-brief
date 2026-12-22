import type { Digest } from './digest.ts'
import { SEGMENTS, type Segment } from './feeds.ts'
import type { DigestRow } from './store.ts'

export interface Connection { a: Segment; b: Segment; shared: Array<{ name: string; kind: string }> }

/** "The public" and "US workers" appear in nearly every story, so they would link every topic to every other. */
const GENERIC_KINDS = new Set(['public', 'workers'])

const keyOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Which topics feed into each other: two topics are linked when their digests name the same company, government body,
 * person, investor or hacking group. Computed from stored digests, so it costs no model call.
 */
export function buildConnections(digests: DigestRow[]): Connection[] {
  const bySegment = new Map<Segment, Map<string, { name: string; kind: string }>>()
  for (const row of digests) {
    const players = bySegment.get(row.segment as Segment) ?? new Map()
    for (const story of (row.digest as Digest).stories) {
      for (const p of story.players) if (!GENERIC_KINDS.has(p.kind) && keyOf(p.name)) players.set(keyOf(p.name), players.get(keyOf(p.name)) ?? { name: p.name.trim(), kind: p.kind })
    }
    bySegment.set(row.segment as Segment, players)
  }
  const links: Connection[] = []
  SEGMENTS.forEach((a, i) => {
    for (const b of SEGMENTS.slice(i + 1)) {
      const left = bySegment.get(a)
      const right = bySegment.get(b)
      if (!left || !right) continue
      const shared = [...left].filter(([key]) => right.has(key)).map(([, player]) => player)
      if (shared.length) links.push({ a, b, shared })
    }
  })
  return links.sort((x, y) => y.shared.length - x.shared.length)
}
