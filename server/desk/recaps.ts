import type { Digest, Story } from './digest.ts'
import type { DigestRow, Headline } from './store.ts'

export const RECAPS = {
  Tech: ['AI and tech', 'Startups'],
  Finance: ['Business and markets', 'Jobs and economy'],
  Manufacturing: ['Manufacturing'],
} as const
export type RecapName = keyof typeof RECAPS

const MANUFACTURING_WORDS = /\b(manufactur\w*|factory|factories|plant|reshor\w*|supply chain|steel|tariffs?|industrial|semiconductor|fab)\b/i

export interface RecapStory { story: Story; segment: string; digestId: number; storyIndex: number; headlines: Headline[]; generatedAt: number }

const score = (story: Story) => story.sources.length * 2 + story.money.filter((m) => m.amount_usd !== null).length + story.players.length * 0.1

/** Daily top 3 (or a 7-day top 3 on Fridays) chosen from stored segment digests without another model call. */
export function buildRecap(name: RecapName, digests: DigestRow[], limit = 3): RecapStory[] {
  const members: readonly string[] = RECAPS[name]
  const candidates: RecapStory[] = []
  for (const row of digests) {
    const digest = row.digest as Digest
    digest.stories.forEach((story, storyIndex) => {
      const inSector = members.includes(row.segment) || (name === 'Manufacturing' && MANUFACTURING_WORDS.test(`${story.title} ${story.what_happened}`))
      if (inSector) candidates.push({ story, segment: row.segment, digestId: row.id, storyIndex, headlines: row.headlines, generatedAt: row.generatedAt })
    })
  }
  const seen = new Set<string>()
  return candidates
    .sort((a, b) => score(b.story) - score(a.story) || b.generatedAt - a.generatedAt)
    .filter((c) => { const key = c.story.title.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true })
    .slice(0, limit)
}
