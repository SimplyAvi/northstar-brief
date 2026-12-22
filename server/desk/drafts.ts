import type { ChatMessage, ModelClient } from './llm.ts'
import type { Story } from './digest.ts'
import type { Headline } from './store.ts'

export const STANCES = ['agree', 'skeptical', 'explain'] as const
export type Stance = (typeof STANCES)[number]
export const X_MAX_CHARS = 269
export const LINKEDIN_MIN_WORDS = 120
export const LINKEDIN_MAX_WORDS = 200
export const MAX_COPIED_WORDS = 8
const MAX_ATTEMPTS = 3

export const draftSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['x_post', 'linkedin_post'],
  properties: { x_post: { type: 'string' }, linkedin_post: { type: 'string' } },
}

const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9$%.\s'-]/g, ' ').split(/\s+/).filter(Boolean)
export const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length

/** Longest run of words a draft copies in a row from any cited headline. */
export function longestCopiedRun(text: string, headlines: Headline[]): number {
  const draft = words(text)
  let longest = 0
  for (const headline of headlines) {
    const source = words(headline.title)
    for (let i = 0; i < draft.length; i++) {
      for (let j = 0; j < source.length; j++) {
        let run = 0
        while (i + run < draft.length && j + run < source.length && draft[i + run] === source[j + run]) run++
        if (run > longest) longest = run
      }
    }
  }
  return longest
}

const STOP = new Set('this that with from have will would could should their there about which these those been being than then they them what when where while into over under more most also just like only your ours'.split(' '))

/** A draft keeps the take when at least half of the take's key words appear in it. */
export function keepsTake(take: string, ...drafts: string[]): boolean {
  const key = [...new Set(words(take).filter((w) => w.length > 3 && !STOP.has(w)))]
  if (!key.length) return true
  const draftWords = new Set(drafts.flatMap(words))
  return key.filter((w) => draftWords.has(w) || [...draftWords].some((d) => d.length > 4 && w.length > 4 && d.slice(0, 5) === w.slice(0, 5))).length >= Math.ceil(key.length / 2)
}

export function checkDraft(draft: { x_post: string; linkedin_post: string }, take: string, cited: Headline[]): string[] {
  const problems: string[] = []
  if (draft.x_post.length > X_MAX_CHARS) problems.push(`The X post is ${draft.x_post.length} characters; it must be under 270.`)
  if (!draft.x_post.trim().endsWith('?')) problems.push('The X post must end with a question.')
  const count = wordCount(draft.linkedin_post)
  if (count < LINKEDIN_MIN_WORDS || count > LINKEDIN_MAX_WORDS) problems.push(`The LinkedIn post has ${count} words; it must have 120 to 200.`)
  if (!keepsTake(take, draft.x_post, draft.linkedin_post)) problems.push('The drafts dropped the author\'s take; build both posts around it.')
  if (Math.max(longestCopiedRun(draft.x_post, cited), longestCopiedRun(draft.linkedin_post, cited)) > MAX_COPIED_WORDS) problems.push(`A passage copies more than ${MAX_COPIED_WORDS} words in a row from a headline; reword it.`)
  return problems
}

export function buildDraftMessages(story: Story, cited: Headline[], stance: Stance, take: string, voiceSamples: string[], problems: string[] = []): ChatMessage[] {
  const facts = cited.map((h) => `- ${h.title} (${h.source})`).join('\n')
  const voice = voiceSamples.length ? `\nWrite in the author's voice. Their past posts:\n${voiceSamples.map((s) => `> ${s}`).join('\n')}\n` : ''
  const user = `THE AUTHOR'S TAKE (build both posts around it, first and above everything else): "${take}"\nStance: ${stance}.\n${voice}\nStory: ${story.title}\n${story.what_happened}\nWhat it means: ${story.what_it_means}\nFacts you may use (state nothing beyond them):\n${facts}\n\nWrite two posts. X: under 270 characters, ends with a question. LinkedIn: 120 to 200 words with a hook, three points, who wins and who pays, and a closing question. Do not copy more than ${MAX_COPIED_WORDS} words in a row from a headline. Claim no consequence that the facts do not state.${problems.length ? `\n\nYour last attempt had these faults; fix them:\n${problems.map((p) => `- ${p}`).join('\n')}` : ''}`
  return [{ role: 'system', content: 'You help an author write social posts about the news. The author\'s own take leads. Answer with JSON only.' }, { role: 'user', content: user }]
}

export async function generateDraft(model: ModelClient, story: Story, cited: Headline[], stance: Stance, take: string, voiceSamples: string[]): Promise<{ xText: string; linkedinText: string; warnings: string[] }> {
  let problems: string[] = []
  let last = { x_post: '', linkedin_post: '' }
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const reply = (await model.completeJson(buildDraftMessages(story, cited, stance, take, voiceSamples, problems), 'draft', draftSchema)) as typeof last
    last = { x_post: String(reply?.x_post ?? '').trim(), linkedin_post: String(reply?.linkedin_post ?? '').trim() }
    problems = checkDraft(last, take, cited)
    if (!problems.length) break
  }
  return { xText: last.x_post, linkedinText: last.linkedin_post, warnings: problems }
}

export const xIntentUrl = (text: string) => `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`
