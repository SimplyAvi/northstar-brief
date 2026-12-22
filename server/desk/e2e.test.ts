import { mkdtempSync, readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright-core'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { recordedModel, seedRecordedDigests } from './seed.ts'
import { createDeskServer } from './http.ts'
import { DeskService } from './service.ts'
import { DeskStore } from './store.ts'
import type { AgentEnvironment } from './agents.ts'
import { BufferStandIn } from './buffer-standin.ts'
import { macKeychain } from './keychain.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const NOW = Date.now()
let browser: Browser
let baseUrl = ''
let closeServer = () => {}
const BUFFER_KEY = 'standin-buffer-key-not-real'
const buffer = new BufferStandIn(BUFFER_KEY)
let keychainFile = ''
let deskStore: DeskStore

async function launch(): Promise<Browser> {
  try { return await chromium.launch({ channel: 'chrome' }) } catch { return chromium.launch() }
}

beforeAll(async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'desk-dist-'))
  await build({ root, logLevel: 'silent', build: { outDir, emptyOutDir: true } })
  const store = new DeskStore(':memory:')
  deskStore = store
  await seedRecordedDigests(store, NOW)
  // The key goes through the real keychain code into a stand-in `security` program; the developer's own keychain is never touched.
  keychainFile = join(outDir, 'keychain.json')
  process.env.FAKE_KEYCHAIN_FILE = keychainFile
  const secrets = macKeychain({ securityPath: fileURLToPath(new URL('./fixtures/fake-security.mjs', import.meta.url)) })
  const service = new DeskService({ store, rsshub: '', model: recordedModel, now: () => NOW, secrets, bufferUrl: await buffer.start() })
  const agents: AgentEnvironment = { launchAgentsDir: join(outDir, 'agents'), logsDir: join(outDir, 'logs'), nodePath: 'node', projectDir: root, uid: 501, port: 0, launchctl: async () => ({ ok: true, output: '' }) }
  const server = createDeskServer({ service, staticDir: outDir, agents })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  closeServer = () => server.close()
  browser = await launch()
}, 180_000)

afterAll(async () => { await browser?.close(); closeServer(); buffer.stop() })

// Source: the goal's end-to-end test - from Big picture to a filled-in X link, on a recorded model reply.
describe('Big picture in a real browser', () => {
  it('opens Manufacturing, shows a story card, drafts from a take and offers an X link carrying the draft', async () => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } })
    await page.goto(`${baseUrl}/#/big-picture/manufacturing`)
    await page.getByText('Manufacturing faces mixed signals').waitFor()
    await page.getByRole('button', { name: /Defense and Tech Investment Surge/ }).click()

    const card = page.getByRole('article', { name: 'Defense and Tech Investment Surge' })
    await card.getByText('DuPont', { exact: true }).first().waitFor()
    expect(await card.getByText('Where the money goes').count()).toBe(1)
    expect(await card.locator('.bp-money em', { hasText: '$1.63 billion' }).count()).toBe(1)
    expect(await card.getByRole('heading', { name: 'Common worker' }).count()).toBe(1)
    expect(await card.getByRole('heading', { name: 'Wealthy and investors' }).count()).toBe(1)
    const firstSource = card.locator('.bp-sources a').first()
    expect(await firstSource.getAttribute('href')).toMatch(/^https:\/\/www\.manufacturingdive\.com\//)

    const write = page.getByRole('button', { name: 'Write drafts' })
    expect(await write.isDisabled()).toBe(true)
    await page.getByLabel('Your one-line take (required)').fill('Investment money is flowing into reshoring but workers pay for the delays')
    await page.getByRole('radio', { name: 'Skeptical' }).check()
    await write.click()

    const xBox = page.getByLabel(/^X post/)
    await xBox.waitFor()
    const post = await xBox.inputValue()
    expect(post.length).toBeLessThan(270)
    expect(post.endsWith('?')).toBe(true)

    const link = page.getByRole('link', { name: 'Open X filled in' })
    const href = new URL((await link.getAttribute('href'))!)
    expect(href.origin + href.pathname).toBe('https://x.com/intent/tweet')
    expect(href.searchParams.get('text')).toBe(post)
    expect(await link.getAttribute('target')).toBe('_blank')

    await xBox.fill('My edited post about reshoring?')
    expect(new URL((await link.getAttribute('href'))!).searchParams.get('text')).toBe('My edited post about reshoring?')
    await page.close()
  }, 60_000)

  // Source: the request to cover cybersecurity in the Big picture summary with players and impacts like the other segments.
  // The recorded model run filed hacking groups as people or companies until the hackers kind existed.
  it('opens Cybersecurity and shows a story card with the hackers among its players, worker and wealthy columns and its security sources', async () => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } })
    await page.goto(`${baseUrl}/#/big-picture/cybersecurity`)
    await page.getByText(/^AI-powered cyberattacks are hitting critical US infrastructure/).waitFor()
    await page.getByRole('button', { name: /US Unseals ShinyHunters Indictment/ }).click()

    const card = page.getByRole('article', { name: 'US Unseals ShinyHunters Indictment Covering 60+ Companies and Murder-for-Hire Plot' })
    const hackers = card.locator('.bp-players > div', { has: page.getByText('Hackers', { exact: true }) })
    await hackers.waitFor()
    expect(await hackers.locator('li').allInnerTexts()).toEqual([expect.stringMatching(/^ShinyHunters\b/)])
    expect(await card.locator('.bp-players > div', { has: page.getByText('Government', { exact: true }) }).locator('li', { hasText: 'US Department of Justice' }).count()).toBe(1)
    expect(await card.getByRole('heading', { name: 'Common worker' }).count()).toBe(1)
    expect(await card.getByRole('heading', { name: 'Wealthy and investors' }).count()).toBe(1)
    expect(await Promise.all((await card.locator('.bp-sources a').all()).map((link) => link.getAttribute('href')))).toEqual([
      'https://www.securityweek.com/us-charges-two-suspected-shinyhunters-hackers-held-in-france/',
      'https://www.bleepingcomputer.com/news/security/us-charges-shinyhunters-members-over-breachforums-operation/',
      'https://thehackernews.com/2026/12/us-unseals-shinyhunters-indictment-over.html',
      'https://krebsonsecurity.com/2026/12/alleged-shinyhunters-members-indicted-as-murder-for-hire-details-emerge/',
      'https://thehackernews.com/2026/12/shinyhunters-suspect-accused-of.html',
    ])
    await page.close()
  }, 60_000)

  // Source: "when I go from different pages, like from world to another page, it's the same information on both pages ... it should be based off of the folders".
  it('gives each topic page its own address and only its own folder headlines and stories', async () => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } })
    const seen: Record<string, { headlines: string[]; stories: string[] }> = {}
    for (const [slug, label] of [['world', 'World'], ['cybersecurity', 'Cybersecurity'], ['manufacturing', 'Manufacturing']] as const) {
      await page.goto(`${baseUrl}/#/big-picture`)
      await page.getByRole('group', { name: 'Topics' }).getByRole('link', { name: label, exact: true }).click()
      await page.waitForURL(`**/#/big-picture/${slug}`)
      await page.getByRole('region', { name: `${label} headlines` }).waitFor()
      seen[slug] = {
        headlines: await page.locator('.bp-headlines li a').allInnerTexts(),
        stories: await page.locator('.bp-list button').evaluateAll((els) => els.map((el) => el.textContent ?? '')),
      }
      expect(await page.getByRole('group', { name: 'Topics' }).getByRole('link', { name: label, exact: true }).getAttribute('aria-current')).toBe('page')
    }
    const lists = Object.values(seen)
    for (const one of lists) { expect(one.headlines.length).toBeGreaterThan(0); expect(one.stories.length).toBeGreaterThan(0) }
    const all = lists.flatMap((l) => [...l.headlines, ...l.stories])
    expect(new Set(all).size).toBe(all.length)
    // Moving between pages by the browser's own back button returns to the earlier topic.
    await page.goBack()
    await page.waitForURL('**/#/big-picture')
    await page.close()
  }, 60_000)

  // Source: "summarize how one relates to another, making a chart in order to see what is relevant to one another".
  it('draws a chart of the topics that share players and lists the shared names', async () => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } })
    await page.goto(`${baseUrl}/#/big-picture`)
    await page.getByRole('img', { name: /Chart of \d+ links between topics/ }).waitFor()
    const rows = await page.locator('.bp-links li').allInnerTexts()
    expect(rows.some((r) => r.includes('AI and tech ↔ Startups') && r.includes('Anthropic') && r.includes('OpenAI'))).toBe(true)
    expect(rows.some((r) => r.includes('AI and tech ↔ Manufacturing'))).toBe(false)
    expect(await page.locator('line[data-link]').count()).toBe(rows.length)
    await page.close()
  }, 60_000)

  it('shows Settings with the voice samples, login switches and every feed with its status', async () => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } })
    await page.goto(`${baseUrl}/#/big-picture`)
    await page.getByRole('group', { name: 'Recaps and tools' }).getByRole('link', { name: 'Settings', exact: true }).click()
    await page.getByRole('heading', { name: 'Your voice' }).waitFor()
    await page.getByRole('checkbox', { name: /Digests at 6 AM, noon and 6 PM/ }).click()
    await page.getByText('Digests will run at 6 AM, noon and 6 PM.').waitFor()
    expect(await page.getByRole('heading', { name: /^Feeds \(47\)/ }).count()).toBe(1)
    await page.close()
  }, 60_000)

  // Source: the goal's end-to-end test - approve a draft and see it land in a local stand-in for the Buffer API.
  it('saves a Buffer key, approves a draft and finds both posts queued in the Buffer stand-in, then reads back Sent', async () => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } })
    await page.goto(`${baseUrl}/#/big-picture`)

    await page.getByRole('group', { name: 'Recaps and tools' }).getByRole('link', { name: 'Settings', exact: true }).click()
    await page.getByLabel('Buffer API key').fill(BUFFER_KEY)
    await page.getByRole('button', { name: 'Save key' }).click()
    await page.getByText('Buffer key saved in the Keychain.').waitFor()
    await page.getByRole('button', { name: 'Find my channels' }).click()
    await page.getByText('Channels loaded from Buffer.').waitFor()
    expect(await page.getByLabel('Posting times').inputValue()).toBe('08:30, 12:30')
    await page.getByLabel('Posting times').fill('09:15')
    await page.getByRole('button', { name: 'Save times' }).click()
    await page.getByText('Posting times saved.').waitFor()
    expect(JSON.parse(readFileSync(keychainFile, 'utf8'))).toEqual({ 'northstar-brief/buffer-api-key': BUFFER_KEY })
    const settingsReply = await (await fetch(`${baseUrl}/api/desk/settings`)).text()
    const publishingReply = await (await fetch(`${baseUrl}/api/desk/publishing`)).text()
    expect(settingsReply + publishingReply).not.toContain(BUFFER_KEY)
    const stored = ['kv', 'drafts', 'publications'].map((table) => JSON.stringify(deskStore.db.prepare(`SELECT * FROM ${table}`).all())).join('')
    expect(stored).not.toContain(BUFFER_KEY)

    await page.getByRole('group', { name: 'Topics' }).getByRole('link', { name: 'Manufacturing', exact: true }).click()
    await page.getByRole('button', { name: /Defense and Tech Investment Surge/ }).click()
    await page.getByLabel('Your one-line take (required)').fill('Investment money is flowing into reshoring but workers pay for the delays')
    await page.getByRole('button', { name: 'Write drafts' }).click()
    const xBox = page.getByLabel(/^X post/)
    await xBox.waitFor()
    const approve = page.getByRole('button', { name: 'Approve and schedule' })
    await approve.waitFor()
    expect(buffer.posts).toHaveLength(0)

    await xBox.fill('Reshoring money is moving, but who pays for the delays?')
    await approve.click()
    await page.getByText('Scheduled', { exact: true }).first().waitFor()
    expect(buffer.posts.map((p) => p.channelId)).toEqual(['ch-x', 'ch-li'])
    expect(buffer.posts[0].text).toBe('Reshoring money is moving, but who pays for the delays?')
    for (const post of buffer.posts) { const due = new Date(post.dueAt); expect(due.getDay() >= 1 && due.getDay() <= 5).toBe(true); expect([due.getHours(), due.getMinutes()]).toEqual([9, 15]) }
    expect(await page.getByText('Scheduled', { exact: true }).count()).toBe(2)
    expect(await approve.count()).toBe(0)

    for (const post of buffer.posts) post.status = 'sent'
    await page.getByRole('button', { name: 'Refresh status' }).click()
    await page.getByText('Sent', { exact: true }).first().waitFor()
    expect(await page.getByText('Sent', { exact: true }).count()).toBe(2)
    await page.close()
  }, 60_000)
})
