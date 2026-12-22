/** One page per NetNewsWire folder; the page address is the topic, so each topic keeps its own content when you move between them. */
export const TOPICS = [
  { slug: 'world', segment: 'News', label: 'World' },
  { slug: 'business', segment: 'Business and markets', label: 'Business and markets' },
  { slug: 'ai-and-tech', segment: 'AI and tech', label: 'AI and tech' },
  { slug: 'government', segment: 'Government policy', label: 'Government policy' },
  { slug: 'jobs', segment: 'Jobs and economy', label: 'Jobs and economy' },
  { slug: 'startups', segment: 'Startups', label: 'Startups' },
  { slug: 'manufacturing', segment: 'Manufacturing', label: 'Manufacturing' },
  { slug: 'cybersecurity', segment: 'Cybersecurity', label: 'Cybersecurity' },
] as const
export const SEGMENT_TABS = TOPICS.map((t) => t.segment)
export const topicLabel = (segment: string) => TOPICS.find((t) => t.segment === segment)?.label ?? segment
export const BIG_PICTURE_BASE = '#/big-picture'
export const RECAP_TABS = ['Tech', 'Finance', 'Manufacturing'] as const
export const PLAYER_KIND_LABELS: Record<string, string> = { company: 'Companies', government: 'Government', person: 'People', investor: 'Investors', workers: 'Workers', public: 'The public', hackers: 'Hackers' }
export const STANCES = ['agree', 'skeptical', 'explain'] as const

export interface DeskStory {
  index: number
  title: string
  what_happened: string
  players: Array<{ name: string; kind: string; role: string }>
  money: Array<{ from: string; to: string; amount_usd: number; for: string }>
  worker: { pros: string[]; cons: string[] }
  wealthy: { pros: string[]; cons: string[] }
  what_it_means: string
  worker_call?: DeskCall
  wealthy_call?: DeskCall
  links: Array<{ title: string; source: string; link: string }>
  digestId?: number
  segment?: string
}
export interface DeskCall { verdict: 'gains' | 'pays' | 'mixed' | 'neutral'; reason: string }
export interface DeskHeadline { title: string; source: string; link: string; publishedAt: number }
export interface DeskConnection { a: string; b: string; shared: Array<{ name: string; kind: string; a: string[]; b: string[] }> }
export interface DeskDigest { id: number; segment: string; generatedAt: number; model: string; bigPicture: string; stories: DeskStory[] }
export interface DeskRecap { name: string; stories: Array<DeskStory & { digestId: number; segment: string }> }
export interface DeskDraft { id: number; digestId: number; storyIndex: number; storyTitle: string; stance: string; take: string; xText: string; linkedinText: string; warnings: string[]; status: string }
export interface DeskSource { sourceId: string; name: string; url: string; segment: string; lastSuccessAt: number | null; lastErrorAt: number | null; lastError: string | null; lastCount: number }
export interface DeskStatus { job: { running: boolean; step: string; errors: string[]; finishedAt: number | null }; sources: DeskSource[]; items: number; model: string; site: { error: string | null } | null }
export interface DeskSettings { voiceSamples: string[]; model: { baseUrl: string; model: string }; feeds: Array<{ id: string; name: string; url: string; segment: string; custom?: boolean }>; agents: { site: boolean; schedule: boolean } }

export interface DeskPublication { id: number; draftId: number; target: 'x' | 'linkedin'; channelId: string; postId: string; dueAt: number; status: string }
export interface DeskPublishing {
  keySaved: boolean; organizationId: string; times: string[]; limit: number; notices: string[]
  channels: { x?: string; linkedin?: string }
  available: Array<{ id: string; name: string; service: string }>
  queues: { x?: number; linkedin?: number }
  publications: DeskPublication[]
}
export const TARGET_LABELS = { x: 'X', linkedin: 'LinkedIn' } as const

export async function deskFetch<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(`/api/desk/${path}`, { method: init?.method ?? 'GET', headers: init?.method && init.method !== 'GET' ? { 'Content-Type': 'application/json' } : undefined, body: init?.body ? JSON.stringify(init.body) : undefined })
  const data = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`)
  return data
}

export const xIntentUrl = (text: string) => `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`
export const LINKEDIN_COMPOSE_URL = 'https://www.linkedin.com/feed/?shareActive=true'
export const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length

export function formatAmount(amount: number): string {
  const units: Array<[number, string]> = [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million']]
  for (const [size, name] of units) if (amount >= size) return `$${Number((amount / size).toFixed(2))} ${name}`
  return `$${amount.toLocaleString('en-US')}`
}

export function groupPlayers(players: DeskStory['players']): Array<[string, DeskStory['players']]> {
  const groups = new Map<string, DeskStory['players']>()
  for (const player of players) groups.set(player.kind, [...(groups.get(player.kind) ?? []), player])
  return [...groups.entries()]
}
