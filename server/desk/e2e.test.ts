import { mkdtempSync } from 'node:fs'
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

const root = fileURLToPath(new URL('../..', import.meta.url))
const NOW = Date.now()
let browser: Browser
let baseUrl = ''
let closeServer = () => {}

async function launch(): Promise<Browser> {
  try { return await chromium.launch({ channel: 'chrome' }) } catch { return chromium.launch() }
}

beforeAll(async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'desk-dist-'))
  await build({ root, logLevel: 'silent', build: { outDir, emptyOutDir: true } })
  const store = new DeskStore(':memory:')
  await seedRecordedDigests(store, NOW)
  const service = new DeskService({ store, rsshub: '', model: recordedModel, now: () => NOW })
  const agents: AgentEnvironment = { launchAgentsDir: join(outDir, 'agents'), logsDir: join(outDir, 'logs'), nodePath: 'node', projectDir: root, uid: 501, port: 0, launchctl: async () => ({ ok: true, output: '' }) }
  const server = createDeskServer({ service, staticDir: outDir, agents })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  closeServer = () => server.close()
  browser = await launch()
}, 180_000)

afterAll(async () => { await browser?.close(); closeServer() })

// Source: the goal's end-to-end test - from Big picture to a filled-in X link, on a recorded model reply.
describe('Big picture in a real browser', () => {
  it('opens Manufacturing, shows a story card, drafts from a take and offers an X link carrying the draft', async () => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } })
    await page.goto(`${baseUrl}/#/big-picture`)

    await page.getByRole('button', { name: 'Manufacturing', exact: true }).first().click()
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

  it('shows Settings with the voice samples, login switches and every feed with its status', async () => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } })
    await page.goto(`${baseUrl}/#/big-picture`)
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('heading', { name: 'Your voice' }).waitFor()
    await page.getByRole('checkbox', { name: /Digests at 6 AM, noon and 6 PM/ }).click()
    await page.getByText('Digests will run at 6 AM, noon and 6 PM.').waitFor()
    expect(await page.getByRole('heading', { name: /^Feeds \(40\)/ }).count()).toBe(1)
    await page.close()
  }, 60_000)
})
