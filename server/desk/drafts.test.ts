import { describe, expect, it } from 'vitest'
import { checkDraft, generateDraft, keepsTake, longestCopiedRun, xIntentUrl } from './drafts.ts'
import type { Digest } from './digest.ts'
import { recordedHeadlines, recordedRun } from './fixtures.ts'
import type { ModelClient } from './llm.ts'

const NOW = Date.UTC(2026, 11, 22, 12)
const run = recordedRun()
const story = (run.segments.Manufacturing.digest as Digest).stories[0]
const cited = story.sources.map((i) => recordedHeadlines('Manufacturing', NOW)[i])
const realDraft = run.draft.text

// Source: the goal's drafts - X under 270 characters ending in a question, LinkedIn 120-200 words, no more than 8 words copied in a row, the take leads and a draft that drops it is rewritten.
describe('draft checks on the recorded real draft', () => {
  it('passes the length and question rules the real draft met', () => {
    expect(realDraft.x_post.length).toBeLessThan(270)
    expect(realDraft.x_post.endsWith('?')).toBe(true)
    expect(checkDraft(realDraft, 'investment money is flowing into US manufacturing', cited)).toEqual([])
  })

  it('flags the real draft when the author\'s take was about pensions and the draft ignored it', () => {
    const problems = checkDraft(realDraft, 'Union negotiators should demand pension protection', cited)
    expect(problems.join(' ')).toContain('dropped the author')
  })

  it('flags a passage copied word for word from a headline', () => {
    const copied = `${cited[0].title} and so on. ${realDraft.x_post}`
    expect(longestCopiedRun(copied, cited)).toBeGreaterThan(8)
    expect(checkDraft({ x_post: copied.slice(0, 260) + '?', linkedin_post: realDraft.linkedin_post }, 'investment money', cited).join(' ')).toContain('copies more than 8 words')
  })

  it('flags an X post over 269 characters or not ending in a question', () => {
    const problems = checkDraft({ x_post: 'x'.repeat(280), linkedin_post: realDraft.linkedin_post }, '', cited)
    expect(problems.join(' ')).toMatch(/280 characters/)
    expect(problems.join(' ')).toMatch(/end with a question/)
  })
})

describe('take handling', () => {
  it('counts a take as kept when its key words appear in a draft', () => {
    expect(keepsTake('Reshoring money is flowing to investors', realDraft.x_post, realDraft.linkedin_post)).toBe(true)
  })

  it('rewrites a draft that drops the take, then returns the one that keeps it', async () => {
    const prompts: string[] = []
    const replies = [{ x_post: 'A bland post about markets?', linkedin_post: 'word '.repeat(150) }, realDraft]
    const model: ModelClient = { model: 'm', completeJson: async (messages) => { prompts.push(messages[1].content); return replies.shift() } }
    const result = await generateDraft(model, story, cited, 'skeptical', 'Investment money is flowing into reshoring', [])
    expect(result.xText).toBe(realDraft.x_post)
    expect(result.warnings).toEqual([])
    expect(prompts).toHaveLength(2)
    expect(prompts[0].indexOf('THE AUTHOR\'S TAKE')).toBeLessThan(prompts[0].indexOf('Story:'))
    expect(prompts[1]).toContain('dropped the author')
  })
})

describe('Open X filled in', () => {
  it('builds an x.com compose link carrying the whole post', () => {
    const url = new URL(xIntentUrl(realDraft.x_post))
    expect(url.origin + url.pathname).toBe('https://x.com/intent/tweet')
    expect(url.searchParams.get('text')).toBe(realDraft.x_post)
  })
})
