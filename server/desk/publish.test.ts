import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BufferStandIn } from './buffer-standin.ts'
import { recordedRun } from './fixtures.ts'
import { macKeychain } from './keychain.ts'
import { Publisher } from './publish.ts'
import { approveDraft, DeskService } from './service.ts'
import { nextSlot, parseTimes } from './schedule.ts'
import { DeskStore } from './store.ts'

const standInSecurity = fileURLToPath(new URL('./fixtures/fake-security.mjs', import.meta.url))
const KEY = 'standin-buffer-key-not-real'
// Tuesday, December 22, 2026, 10:00 in the machine's own time zone, so the next slot is that day's 12:30.
const TUESDAY_10AM = new Date(2026, 11, 22, 10, 0).getTime()
const at = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute).getTime()

let standIn: BufferStandIn
let store: DeskStore
let publisher: Publisher
let draftId = 0
let standInUrl = ''

async function setup(now = TUESDAY_10AM) {
  process.env.FAKE_KEYCHAIN_FILE = join(mkdtempSync(join(tmpdir(), 'publish-')), 'keychain.json')
  standIn = new BufferStandIn(KEY)
  const bufferUrl = await standIn.start()
  standInUrl = bufferUrl
  store = new DeskStore(':memory:')
  publisher = new Publisher({ store, secrets: macKeychain({ securityPath: standInSecurity }), bufferUrl, now: () => now })
  const draft = recordedRun().draft.text as { x_post: string; linkedin_post: string }
  draftId = store.saveDraft({ digestId: 1, storyIndex: 0, storyTitle: 'Defense and Tech Investment Surge', stance: 'skeptical', take: 'Workers pay for the delays', xText: draft.x_post, linkedinText: draft.linkedin_post, warnings: [], status: 'draft', createdAt: now, updatedAt: now })
}

async function connected() {
  await publisher.saveKey(KEY)
  await publisher.connect()
}

beforeEach(() => setup())
afterEach(() => { standIn.stop(); delete process.env.FAKE_KEYCHAIN_FILE })

// Source: the requirement that nothing leaves without Approve, and that approved drafts are scheduled in Buffer at set times.
describe('publishing approved drafts to Buffer', () => {
  it('sends nothing to Buffer until Approve is pressed, then schedules each channel at the next 12:30 slot', async () => {
    await connected()
    await publisher.state()
    expect(standIn.requests.some((r) => r.operation === 'createPost')).toBe(false)

    const { published, problems } = await publisher.approve(draftId, ['x', 'linkedin'])
    expect(problems).toEqual([])
    expect(standIn.posts.map((p) => [p.channelId, p.dueAt])).toEqual([['ch-x', new Date(at(22, 12, 30)).toISOString()], ['ch-li', new Date(at(22, 12, 30)).toISOString()]])
    expect(standIn.posts[0].text).toBe(recordedRun().draft.text.x_post)
    expect(published.map((p) => [p.target, p.status])).toEqual([['x', 'scheduled'], ['linkedin', 'scheduled']])
    const create = standIn.requests.find((r) => r.operation === 'createPost')!
    expect(create.auth).toBe(`Bearer ${KEY}`)
    expect(create.variables.input).toMatchObject({ mode: 'customScheduled', schedulingType: 'automatic' })
  })

  it('refuses to send the same draft to the same channel twice', async () => {
    await connected()
    await publisher.approve(draftId, ['x'])
    const again = await publisher.approve(draftId, ['x'])
    expect(again.problems).toEqual(['X: Already sent to Buffer.'])
    expect(standIn.posts).toHaveLength(1)
  })

  it('puts a second approved draft in the next free slot instead of the same one', async () => {
    await connected()
    await publisher.approve(draftId, ['x'])
    const second = store.saveDraft({ ...store.getDraft(draftId)!, storyIndex: 1, createdAt: TUESDAY_10AM, updatedAt: TUESDAY_10AM })
    await publisher.approve(second, ['x'])
    expect(standIn.posts.map((p) => p.dueAt)).toEqual([new Date(at(22, 12, 30)).toISOString(), new Date(at(23, 8, 30)).toISOString()])
  })

  it('refuses at 10 queued posts on a channel and still sends the other channel', async () => {
    await connected()
    standIn.preloaded['ch-x'] = 10
    const { published, problems } = await publisher.approve(draftId, ['x', 'linkedin'])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^X: The X queue already holds 10 of 10 posts/)
    expect(published.map((p) => p.target)).toEqual(['linkedin'])
    expect(standIn.posts.map((p) => p.channelId)).toEqual(['ch-li'])
  })

  it('warns from 8 queued posts and says when a queue is full', async () => {
    await connected()
    standIn.preloaded['ch-x'] = 8
    standIn.preloaded['ch-li'] = 10
    const state = await publisher.state()
    expect(state.queues).toEqual({ x: 8, linkedin: 10 })
    expect(state.notices).toEqual(['X queue holds 8 of 10 posts.', 'LinkedIn queue is full (10 of 10). Posts cannot be added until one goes out.'])
  })

  it('keeps no record when Buffer rejects the post, so the draft can be approved again', async () => {
    await connected()
    standIn.rejectNext = 'The text is too long for this channel.'
    const first = await publisher.approve(draftId, ['x'])
    expect(first.problems).toEqual(['X: The text is too long for this channel.'])
    expect(store.listPublications()).toEqual([])
    expect((await publisher.approve(draftId, ['x'])).problems).toEqual([])
  })

  it('reads back status: a sent post shows sent and a post Buffer no longer has shows an error', async () => {
    await connected()
    await publisher.approve(draftId, ['x', 'linkedin'])
    standIn.posts[0].status = 'sent'
    standIn.posts.splice(1, 1)
    const rows = await publisher.refreshStatus()
    expect(rows.map((r) => [r.target, r.status]).sort()).toEqual([['linkedin', 'error'], ['x', 'sent']])
  })

  it('keeps every post scheduled when Buffer answers a refused key or an outage while reading status', async () => {
    await connected()
    await publisher.approve(draftId, ['x', 'linkedin'])
    for (const code of ['UNAUTHORIZED', 'UNEXPECTED']) {
      standIn.failWith = code
      await expect(publisher.refreshStatus()).rejects.toThrow()
      expect(store.listPublications().map((r) => r.status)).toEqual(['scheduled', 'scheduled'])
    }
    standIn.failWith = null
    standIn.posts[0].status = 'sent'
    expect((await publisher.refreshStatus()).map((r) => r.status).sort()).toEqual(['scheduled', 'sent'])
  })

  it('refuses a channel whose queue count cannot be read instead of guessing', async () => {
    await connected()
    standIn.failPosts = true
    const result = await publisher.approve(draftId, ['x'])
    expect(result.problems).toEqual(['X: Buffer: Something went wrong'])
    expect(standIn.posts).toEqual([])
  })

  it('schedules at the posting times the person saved, not the defaults', async () => {
    await connected()
    publisher.configure({ times: '09:15' })
    await publisher.approve(draftId, ['x'])
    expect(standIn.posts[0].dueAt).toBe(new Date(at(23, 9, 15)).toISOString())
  })

  it('does not mark a post as failed when Buffer cannot be reached', async () => {
    await connected()
    await publisher.approve(draftId, ['x'])
    standIn.stop()
    await expect(publisher.refreshStatus()).rejects.toThrow()
    expect(store.listPublications()[0].status).toBe('scheduled')
  })

  it('stops with a clear message when the key is missing or Buffer refuses it', async () => {
    await expect(publisher.approve(draftId, ['x'])).rejects.toThrow('Save a Buffer API key in Settings first.')
    await publisher.saveKey('wrong_key_value_123')
    await expect(publisher.connect()).rejects.toThrow('Buffer refused the key')
  })

  it('sends nothing for an empty post or a channel the person has not chosen', async () => {
    await connected()
    store.updateDraft(draftId, { xText: '   ' }, TUESDAY_10AM)
    expect((await publisher.approve(draftId, ['x'])).problems).toEqual(['X: The post is empty.'])
    publisher.configure({ channels: { linkedin: '' } })
    expect((await publisher.approve(draftId, ['linkedin'])).problems).toEqual(['LinkedIn: Choose your LinkedIn channel in Settings first.'])
    await expect(publisher.approve(draftId, [])).rejects.toThrow('Pick X, LinkedIn or both')
    expect(standIn.requests.some((r) => r.operation === 'createPost')).toBe(false)
  })

  it('refuses a channel that is not an X channel for the X target', async () => {
    await connected()
    expect(() => publisher.configure({ channels: { x: 'ch-li' } })).toThrow('not one of your X channels')
  })
})

describe('approving with the text on screen', () => {
  // Source: what is posted must equal what the person approved, even when the page's last edit has not been saved yet.
  it('sends the text given with Approve, not the older text stored with the draft', async () => {
    const service = new DeskService({ store, rsshub: '', secrets: macKeychain({ securityPath: standInSecurity }), bufferUrl: standInUrl })
    await service.publisher.saveKey(KEY)
    await service.publisher.connect()
    await approveDraft(service, draftId, { targets: ['x'], xText: 'Last-second edit before Approve?' })
    expect(standIn.posts.map((p) => p.text)).toEqual(['Last-second edit before Approve?'])
  })
})

describe('posting times', () => {
  it('skips the weekend: Friday after the last slot goes to Monday 8:30', () => {
    expect(nextSlot(at(25, 13, 0), ['08:30', '12:30'], new Set()).getTime()).toBe(at(28, 8, 30))
  })
  it('rejects a time that is not HH:MM', () => {
    expect(() => parseTimes('8:30, 25:00')).toThrow('"25:00" is not a time')
    expect(parseTimes('12:30, 8:30')).toEqual(['08:30', '12:30'])
  })
})
