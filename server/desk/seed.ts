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

/** Fills a store with the headlines the model was given in the recording, as if the feeds had just been collected. */
export function seedRecordedHeadlines(store: DeskStore, now: number) {
  const run = recordedRun()
  for (const segment of SEGMENTS) {
    const feed = bundledFeeds('http://127.0.0.1:1200').find((f) => f.segment === segment)!
    store.saveItems(feed, run.segments[segment].input.map((h) => ({ id: h.link, title: h.title, link: h.link, snippet: h.desc, publishedAt: now - h.age_h * 3_600_000 })), now)
  }
}

/** Fills a store with the recorded headlines, then digests them with the recorded answers. */
export async function seedRecordedDigests(store: DeskStore, now: number) {
  seedRecordedHeadlines(store, now)
  return runAllDigests(store, recordedModel, { now })
}
