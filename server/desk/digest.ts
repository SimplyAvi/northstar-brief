import { randomUUID } from 'node:crypto'
import type { ChatMessage, ModelClient } from './llm.ts'
import { SEGMENTS, type Segment } from './feeds.ts'
import type { DeskStore, Headline } from './store.ts'

export const PLAYER_KINDS = ['company', 'government', 'person', 'investor', 'workers', 'public'] as const
export type PlayerKind = (typeof PLAYER_KINDS)[number]

export interface Story {
  title: string
  what_happened: string
  players: Array<{ name: string; kind: PlayerKind; role: string }>
  money: Array<{ from: string; to: string; amount_usd: number | null; for: string }>
  worker: { pros: string[]; cons: string[] }
  wealthy: { pros: string[]; cons: string[] }
  what_it_means: string
  /** The model's tag for stories about factories, production or supply chains, whatever the segment; the Manufacturing recap selects on it. */
  manufacturing: boolean
  sources: number[]
}

export interface Digest { big_picture: string; stories: Story[] }

const HOUR = 3_600_000
/** Hours of headlines per segment; slower-moving segments look further back. */
export const SEGMENT_WINDOW_HOURS: Record<Segment, number> = {
  News: 24, 'Business and markets': 24, 'AI and tech': 24, 'Government policy': 48, 'Jobs and economy': 72, Startups: 24, Manufacturing: 168,
}
export const MAX_HEADLINES = 40
export const MAX_STORIES = 4

const strings = { type: 'array', items: { type: 'string' } }
const prosCons = { type: 'object', additionalProperties: false, required: ['pros', 'cons'], properties: { pros: strings, cons: strings } }
export const digestSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['big_picture', 'stories'],
  properties: {
    big_picture: { type: 'string' },
    stories: {
      type: 'array',
      maxItems: MAX_STORIES,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'what_happened', 'players', 'money', 'worker', 'wealthy', 'what_it_means', 'manufacturing', 'sources'],
        properties: {
          title: { type: 'string' },
          what_happened: { type: 'string' },
          players: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'kind', 'role'], properties: { name: { type: 'string' }, kind: { type: 'string', enum: [...PLAYER_KINDS] }, role: { type: 'string' } } } },
          money: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['from', 'to', 'amount_usd', 'for'], properties: { from: { type: 'string' }, to: { type: 'string' }, amount_usd: { type: ['number', 'null'] }, for: { type: 'string' } } } },
          worker: prosCons,
          wealthy: prosCons,
          what_it_means: { type: 'string' },
          manufacturing: { type: 'boolean' },
          sources: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
  },
}

export function buildDigestMessages(segment: Segment, headlines: Headline[]): ChatMessage[] {
  const list = headlines.map((h) => `[${h.index}] (${h.source}) ${h.title}${h.snippet && h.snippet !== h.title ? ` - ${h.snippet.slice(0, 160)}` : ''}`).join('\n')
  return [
    { role: 'system', content: 'You are a careful news analyst writing for an American reader. Use only facts that appear in the numbered headlines. Never invent figures, companies or consequences. Cite headline numbers in "sources". Put a dollar amount in amount_usd only when a cited headline states it, otherwise null. Pros and cons are your analysis of who gains and who pays: write plain sentences, and leave a list empty rather than writing "none stated". Answer with JSON only.' },
    { role: 'user', content: `Segment: ${segment}\nSummarize the big picture in two sentences, then up to ${MAX_STORIES} stories. For each story: what happened, the players by kind (${PLAYER_KINDS.join(', ')}), the money flows, the pros and cons for a common US worker and for wealthy people and investors, what it means, whether it concerns manufacturing (factories, production, supply chains or industrial policy) as the manufacturing flag, and the headline numbers used.\n\nHeadlines:\n${list}` },
  ]
}

export function selectHeadlines(store: DeskStore, segments: Segment[], hours: number, now: number): Headline[] {
  return store.recentItems(segments, now - hours * HOUR, MAX_HEADLINES).map((item, index) => ({ index, source: item.source, title: item.title, snippet: item.snippet, link: item.link, publishedAt: item.publishedAt }))
}

const multipliers: Record<string, number> = { trillion: 1e12, tn: 1e12, t: 1e12, billion: 1e9, bn: 1e9, b: 1e9, million: 1e6, mn: 1e6, m: 1e6, thousand: 1e3, k: 1e3 }

/** Dollar amounts a headline states, such as "$1.63B", "$475 million" or "1.1 trillion dollars". */
export function dollarAmounts(text: string): number[] {
  const amounts: number[] = []
  for (const m of text.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)\s*(trillion|billion|million|thousand|tn|bn|mn|[tbmk])?(?![a-z])/gi)) {
    amounts.push(Number(m[1].replace(/,/g, '')) * (m[2] ? multipliers[m[2].toLowerCase()] : 1))
  }
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(trillion|billion|million)\s+dollars/gi)) {
    amounts.push(Number(m[1].replace(/,/g, '')) * multipliers[m[2].toLowerCase()])
  }
  return amounts
}

export function amountStated(amount: number, cited: Headline[]): boolean {
  return cited.some((h) => dollarAmounts(`${h.title} ${h.snippet}`).some((found) => Math.abs(found - amount) <= Math.max(1, amount * 0.005)))
}

const EMPTY_PRO_CON = /^\s*(none|n\/a|nothing|no\b.*\b(stated|mentioned|provided|identified|specified|direct)|not\b.*\b(stated|mentioned|specified|applicable)|unclear)/i

const cleanList = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string' && s.trim().length > 3 && !EMPTY_PRO_CON.test(s)).map((s) => s.trim()) : []

function mentioned(name: string, cited: Headline[]): boolean {
  const token = name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2)[0]
  return !!token && cited.some((h) => `${h.title} ${h.snippet}`.toLowerCase().includes(token))
}

/**
 * Turns raw model output into a digest that can be shown. Citations to no headline are dropped, a story with no
 * citation is dropped, a money amount stays only when a cited headline states it (a flow whose amount is not found
 * stays as "amount not stated" only when both parties appear in a cited headline), and empty pros or cons are removed.
 */
export function validateDigest(raw: unknown, headlines: Headline[]): Digest {
  const input = (raw ?? {}) as Partial<Digest>
  const stories: Story[] = []
  for (const candidate of Array.isArray(input.stories) ? input.stories : []) {
    const sources = [...new Set((Array.isArray(candidate.sources) ? candidate.sources : []).filter((i): i is number => Number.isInteger(i) && i >= 0 && i < headlines.length))]
    if (!sources.length || typeof candidate.title !== 'string' || typeof candidate.what_happened !== 'string') continue
    const cited = sources.map((i) => headlines[i])
    const money: Story['money'] = []
    for (const flow of Array.isArray(candidate.money) ? candidate.money : []) {
      if (typeof flow?.from !== 'string' || typeof flow?.to !== 'string') continue
      const amount = typeof flow.amount_usd === 'number' && amountStated(flow.amount_usd, cited) ? flow.amount_usd : null
      if (amount === null && !(mentioned(flow.from, cited) && mentioned(flow.to, cited))) continue
      money.push({ from: flow.from, to: flow.to, amount_usd: amount, for: typeof flow.for === 'string' ? flow.for : '' })
    }
    stories.push({
      title: candidate.title,
      what_happened: candidate.what_happened,
      players: (Array.isArray(candidate.players) ? candidate.players : []).filter((p) => typeof p?.name === 'string' && PLAYER_KINDS.includes(p.kind)),
      money,
      worker: { pros: cleanList(candidate.worker?.pros), cons: cleanList(candidate.worker?.cons) },
      wealthy: { pros: cleanList(candidate.wealthy?.pros), cons: cleanList(candidate.wealthy?.cons) },
      what_it_means: typeof candidate.what_it_means === 'string' ? candidate.what_it_means : '',
      manufacturing: candidate.manufacturing === true,
      sources,
    })
    if (stories.length === MAX_STORIES) break
  }
  return { big_picture: typeof input.big_picture === 'string' ? input.big_picture : '', stories }
}

export interface RunOptions { now?: number; runId?: string; onProgress?: (segment: Segment, state: 'start' | 'done' | 'error', detail?: string) => void }

export async function runSegmentDigest(store: DeskStore, model: ModelClient, segment: Segment, options: RunOptions = {}): Promise<number | null> {
  const now = options.now ?? Date.now()
  const hours = SEGMENT_WINDOW_HOURS[segment]
  const headlines = selectHeadlines(store, [segment], hours, now)
  if (!headlines.length) return null
  const digest = validateDigest(await model.completeJson(buildDigestMessages(segment, headlines), 'digest', digestSchema), headlines)
  return store.saveDigest({ segment, generatedAt: now, runId: options.runId ?? randomUUID(), model: model.model, hours, digest, headlines })
}

/** Segments run one after another because the local model serves one request at a time; one failure does not stop the rest. */
export async function runAllDigests(store: DeskStore, model: ModelClient, options: RunOptions = {}): Promise<Array<{ segment: Segment; id: number | null; error?: string }>> {
  const runId = options.runId ?? randomUUID()
  const results: Array<{ segment: Segment; id: number | null; error?: string }> = []
  for (const segment of SEGMENTS) {
    options.onProgress?.(segment, 'start')
    try {
      const id = await runSegmentDigest(store, model, segment, { ...options, runId })
      results.push({ segment, id })
      options.onProgress?.(segment, 'done')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      results.push({ segment, id: null, error: message })
      options.onProgress?.(segment, 'error', message)
    }
  }
  return results
}
