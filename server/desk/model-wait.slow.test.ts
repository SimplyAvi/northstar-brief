import { mkdtempSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright-core'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AgentEnvironment } from './agents.ts'
import type { FeedFetcher } from './collector.ts'
import { createDeskServer } from './http.ts'
import { macKeychain } from './keychain.ts'
import { ModelStandIn } from './model-standin.ts'
import { seedRecordedHeadlines } from './seed.ts'
import { DeskService } from './service.ts'
import { DeskStore } from './store.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
// Longer than the 300 seconds Node's built-in fetch waits for response headers, so a fetch-based model client fails here.
const HOLD_MS = 320_000
const model = new ModelStandIn()
let browser: Browser
let baseUrl = ''
let closeServer = () => {}

/** Every feed is unreachable, so Refresh digests only the headlines already collected. */
const unreachableFeeds: FeedFetcher = async () => ({ ok: false, status: 404, text: async () => '' })

async function launch(): Promise<Browser> {
  try { return await chromium.launch({ channel: 'chrome' }) } catch { return chromium.launch() }
}

beforeAll(async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'desk-dist-'))
  await build({ root, logLevel: 'silent', build: { outDir, emptyOutDir: true } })
  const store = new DeskStore(':memory:')
  const now = Date.now()
  seedRecordedHeadlines(store, now)
  model.holdMs = { Manufacturing: HOLD_MS }
  const modelUrl = await model.start()
  // The key reads go through the real keychain code into a stand-in `security` program; the developer's own keychain is never touched.
  process.env.FAKE_KEYCHAIN_FILE = join(outDir, 'keychain.json')
  const secrets = macKeychain({ securityPath: fileURLToPath(new URL('./fixtures/fake-security.mjs', import.meta.url)) })
  const service = new DeskService({ store, rsshub: '', fetcher: unreachableFeeds, now: () => Date.now(), secrets })
  service.setModelConfig({ baseUrl: modelUrl, model: 'qwen3.8:27b' })
  const agents: AgentEnvironment = { launchAgentsDir: join(outDir, 'agents'), logsDir: join(outDir, 'logs'), nodePath: 'node', projectDir: root, uid: 501, port: 0, launchctl: async () => ({ ok: true, output: '' }) }
  const server = createDeskServer({ service, staticDir: outDir, agents })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  closeServer = () => server.close()
  browser = await launch()
}, 180_000)

afterAll(async () => { await browser?.close(); closeServer(); model.stop() })

// Source: a Big picture digest must succeed when the local model takes 5 to 15 minutes to answer, as the model client's own 15-minute limit intends.
describe('Big picture with a slow local model', () => {
  it('fills Manufacturing after Refresh when the model holds its answer for over five minutes', async () => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } })
    await page.goto(`${baseUrl}/#/big-picture`)
    await page.getByRole('button', { name: 'Manufacturing', exact: true }).first().click()
    await page.getByText('No Manufacturing digest yet.').waitFor()

    await page.getByRole('button', { name: 'Refresh', exact: true }).click()
    await page.getByRole('button', { name: 'Summarizing Manufacturing' }).waitFor({ timeout: 60_000 })
    await page.getByRole('button', { name: 'Refresh', exact: true }).waitFor({ timeout: HOLD_MS + 120_000 })

    expect(await page.locator('.bp-warning').allTextContents()).toEqual([])
    await page.getByText('Manufacturing faces mixed signals').waitFor()
    const asked = model.requests.find((r) => r.messages[1].content.includes('Segment: Manufacturing'))!
    expect(asked.answeredAt! - asked.receivedAt).toBeGreaterThanOrEqual(HOLD_MS)
    await page.close()
  }, HOLD_MS + 180_000)
})
