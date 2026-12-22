import type { Digest } from './digest.ts'
import { SEGMENTS, type Segment } from './feeds.ts'
import type { DigestRow } from './store.ts'

/** A player two topics both name, with the story titles on each side that name it. */
export interface SharedPlayer { name: string; kind: string; a: string[]; b: string[] }
export interface Connection { a: Segment; b: Segment; shared: SharedPlayer[] }

/** "The public" and "US workers" appear in nearly every story, so they would link every topic to every other. */
const GENERIC_KINDS = new Set(['public', 'workers'])

/** "US Congress", "U.S. Congress" and "Congress" are one body; a leading US or The is not part of the name. */
const keyOf = (name: string) => name.trim().replace(/^(the|u\.?s\.?)\s+/i, '').toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Which topics feed into each other: two topics are linked when their digests name the same company, government body,
 * person, investor or hacking group, and each link lists the stories that name it. Computed from stored digests, so it
 * costs no model call.
 */
export function buildConnections(digests: DigestRow[]): Connection[] {
  const bySegment = new Map<Segment, Map<string, { name: string; kind: string; stories: Set<string> }>>()
  for (const row of digests) {
    const players = bySegment.get(row.segment as Segment) ?? new Map()
    for (const story of (row.digest as Digest).stories) {
      for (const p of story.players) {
        const key = keyOf(p.name)
        if (GENERIC_KINDS.has(p.kind) || !key) continue
        if (!players.has(key)) players.set(key, { name: p.name.trim(), kind: p.kind, stories: new Set() })
        players.get(key)!.stories.add(story.title)
      }
    }
    bySegment.set(row.segment as Segment, players)
  }
  const links: Connection[] = []
  SEGMENTS.forEach((a, i) => {
    for (const b of SEGMENTS.slice(i + 1)) {
      const left = bySegment.get(a)
      const right = bySegment.get(b)
      if (!left || !right) continue
      const shared = [...left].filter(([key]) => right.has(key)).map(([key, player]) => ({ name: player.name, kind: player.kind, a: [...player.stories], b: [...right.get(key)!.stories] }))
      if (shared.length) links.push({ a, b, shared })
    }
  })
  return links.sort((x, y) => y.shared.length - x.shared.length)
}
