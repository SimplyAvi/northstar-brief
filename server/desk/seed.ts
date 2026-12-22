import { bundledFeeds, SEGMENTS } from './feeds.ts'
import { runAllDigests } from './digest.ts'
import { recordedRun } from './fixtures.ts'
import type { ChatMessage, ModelClient } from './llm.ts'
import type { DeskStore } from './store.ts'

/** Replays the recorded qwen3.8:27b answers: the segment digest named in the prompt, or the recorded post draft. */
export const recordedModel: ModelClient = {
  model: 'qwen3.8:27b',
  async completeJson(messages: ChatMessage[], schemaName: string) {
    const run = recordedRun()
    if (schemaName === 'draft') return run.draft.text
    const segment = /Segment: (.+)/.exec(messages[1].content)![1]
    return run.segments[segment as keyof typeof run.segments].digest
  },
}

/**
 * Fills a store with the headlines the model was given in the recording, as if the feeds had just been collected.
 * Headlines of equal age get one millisecond apart so the store lists them in the recorded order; otherwise the recorded
 * citation numbers point at neighbouring headlines.
 */
export function seedRecordedHeadlines(store: DeskStore, now: number) {
  const run = recordedRun()
  // The store keeps one row per link, but the recording gave the same article to more than one segment; a repeat gets a
  // fragment so each segment still holds every headline it was shown and the numbers it cited stay in line.
  const taken = new Set<string>()
  const unique = (link: string, segment: string) => { const out = taken.has(link) ? `${link}#${segment.toLowerCase().replace(/\W+/g, '-')}` : link; taken.add(out); return out }
  for (const segment of SEGMENTS) {
    const feed = bundledFeeds('http://127.0.0.1:1200').find((f) => f.segment === segment)!
    store.saveItems(feed, run.segments[segment].input.map((h, i) => ({ id: h.link, title: h.title, link: unique(h.link, segment), snippet: h.desc, publishedAt: now - h.age_h * 3_600_000 - i })), now)
  }
}

/** Fills a store with the recorded headlines, then digests them with the recorded answers. */
export async function seedRecordedDigests(store: DeskStore, now: number) {
  seedRecordedHeadlines(store, now)
  return runAllDigests(store, recordedModel, { now })
}
