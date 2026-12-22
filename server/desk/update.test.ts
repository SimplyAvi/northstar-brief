import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const PREFIX = 'com.northstar-brief.e2e'
// The PATH launchd gives a LaunchAgent: neither node nor npm is on it.
const LAUNCHD_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'Northstar test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Northstar test', GIT_COMMITTER_EMAIL: 'test@example.com' }
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, env: gitEnv, encoding: 'utf8' }).trim()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const freePort = () => new Promise<number>((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const port = (s.address() as { port: number }).port; s.close(() => resolve(port)) }) })

const scratch = mkdtempSync(join(tmpdir(), 'desk-update-'))
const project = join(scratch, 'project')
const work = join(scratch, 'work')
let browser: Browser | undefined
let site: LaunchdLike | undefined
afterAll(async () => { site?.stop(); await browser?.close(); rmSync(scratch, { recursive: true, force: true }) })

/** The project as it stands in this checkout, committed into a scratch origin, a project folder and a clone to make changes in. */
function seedRepositories() {
  const seed = join(scratch, 'seed')
  for (const file of git(repoRoot, 'ls-files', '-co', '--exclude-standard', '-z').split('\0').filter(Boolean)) {
    if (!existsSync(join(repoRoot, file))) continue
    mkdirSync(dirname(join(seed, file)), { recursive: true })
    copyFileSync(join(repoRoot, file), join(seed, file))
  }
  git(seed, 'init', '-q', '-b', 'main')
  git(seed, 'add', '-A')
  git(seed, 'commit', '-q', '-m', 'base')
  git(scratch, 'clone', '-q', '--bare', seed, 'origin.git')
  git(scratch, 'clone', '-q', 'origin.git', project)
  git(scratch, 'clone', '-q', 'origin.git', work)
}

function edit(file: string, from: string, to: string) {
  const path = join(work, file)
  const text = readFileSync(path, 'utf8')
  if (!text.includes(from)) throw new Error(`${file} no longer contains ${from}; update this test's change`)
  writeFileSync(path, text.replaceAll(from, to))
}

/** A change to both the page and the server code, brought into the project folder the way a merge reaches it: fetch, then fast-forward. */
function mergeChange(from: string, to: string) {
  edit('src/BigPicture.tsx', `<h1>Big picture${from}</h1>`, `<h1>Big picture${to}</h1>`)
  edit('server/desk/http.ts', `{ error: 'Not found${from}' }`, `{ error: 'Not found${to}' }`)
  git(work, 'commit', '-qam', `change${to}`)
  git(work, 'push', '-q', 'origin', 'main')
  git(project, 'fetch', '-q', 'origin')
  git(project, 'merge', '-q', '--ff-only', 'origin/main')
}

/** Runs the site the way the Site at login job does: launchd's PATH and label, and a restart after any exit but a clean one. */
class LaunchdLike {
  starts = 0
  exits: Array<number | null> = []
  log = ''
  private child: ChildProcess | undefined
  private stopped = false
  private readonly env: Record<string, string>
  constructor(env: Record<string, string>) { this.env = env }
  start() { this.stopped = false; this.spawn() }
  private spawn() {
    this.starts++
    const child = spawn(process.execPath, [join(project, 'server/desk/main.ts'), 'serve'], { cwd: project, env: this.env })
    child.stdout?.on('data', (d) => { this.log += d })
    child.stderr?.on('data', (d) => { this.log += d })
    child.on('exit', (code) => { this.exits.push(code); if (code !== 0 && !this.stopped) this.spawn() })
    this.child = child
  }
  async exited() { while (this.child && this.child.exitCode === null && this.child.signalCode === null) await sleep(100) }
  stop() { this.stopped = true; this.child?.kill('SIGKILL') }
}

type Version = 'base' | ' v1' | ' v2'
type Sample = { page: Version | 'held'; server: Version }
const versionIn = (text: string, marker: (v: string) => string): Version | null =>
  text.includes(marker(' v2')) ? ' v2' : text.includes(marker(' v1')) ? ' v1' : text.includes(marker('')) ? 'base' : null

async function read(url: string) { try { const r = await fetch(url); return { status: r.status, text: await r.text() } } catch { return null } }
async function serverVersion(base: string): Promise<Version | null> {
  const r = await read(`${base}/api/desk/version-probe`)
  return r ? versionIn(r.text, (v) => `"Not found${v}"`) : null
}
async function pageVersion(base: string): Promise<Sample['page'] | null> {
  const index = await read(`${base}/`)
  if (!index) return null
  if (index.status === 503) return 'held'
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(index.text)?.[1]
  const bundle = script ? await read(`${base}${script}`) : null
  // The minifier picks its own quotes, so the heading text is matched without them.
  return bundle ? versionIn(bundle.text, (v) => `Big picture${v}`) : null
}
/** Server code, page, server code again: a pair counts only when both server reads agree, so a restart between reads is not a mismatch. */
async function sample(base: string): Promise<Sample | null> {
  const before = await serverVersion(base)
  const page = await pageVersion(base)
  const after = await serverVersion(base)
  return before && page && before === after ? { page, server: before } : null
}
async function watchUntil(base: string, version: Version, ms: number): Promise<Sample[]> {
  const seen: Sample[] = []
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const s = await sample(base)
    if (!s) continue
    seen.push(s)
    if (s.page === version && s.server === version) return seen
  }
  throw new Error(`The site never served ${version.trim()} on both sides. Last samples: ${JSON.stringify(seen.slice(-3))}\n${site?.log.slice(-3000)}`)
}

// Source: the need for the Site at login job to follow merges - once a change lands in the project folder, the site serves
// a page built from it and runs its server code, with no Terminal step, and a login never pairs new server code with an old page.
describe('Site at login after a change lands in the project folder', () => {
  it('serves the merged page on the merged server code, both while running and at the next login', async () => {
    seedRepositories()
    const port = await freePort()
    const base = `http://127.0.0.1:${port}`
    site = new LaunchdLike({ HOME: homedir(), PATH: LAUNCHD_PATH, DESK_PORT: String(port), NORTHSTAR_DATA_DIR: join(scratch, 'data'), DESK_COLLECT: 'off', DESK_LABEL_PREFIX: PREFIX, XPC_SERVICE_NAME: `${PREFIX}.site`, DESK_UPDATE_INTERVAL_MS: '500' })

    // First start in a folder with no install and no build: the site installs and builds before it shows a page.
    site.start()
    const first = await watchUntil(base, 'base', 300_000)
    expect(first.some((s) => s.page === 'held')).toBe(true)
    try { browser = await chromium.launch({ channel: 'chrome' }) } catch { browser = await chromium.launch() }
    const page = await browser.newPage()
    await page.goto(`${base}/#/big-picture`)
    await page.getByRole('heading', { name: 'Big picture', exact: true }).waitFor()

    // A merge while the site runs: it rebuilds, then restarts once on the new server code.
    mergeChange('', ' v1')
    const running = await watchUntil(base, ' v1', 180_000)
    expect(running.filter((s) => s.page !== 'held' && s.page !== s.server)).toEqual([])
    expect(site.exits).toEqual([75])
    await page.reload()
    await page.getByRole('heading', { name: 'Big picture v1', exact: true }).waitFor()

    // Stop the site now, a merge while it is stopped, then the next login.
    expect((await fetch(`${base}/api/desk/quit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(200)
    await site.exited()
    mergeChange(' v1', ' v2')
    site.start()
    const login = await watchUntil(base, ' v2', 180_000)
    expect(login.filter((s) => s.page !== 'held' && s.page !== s.server)).toEqual([])
    expect(login.some((s) => s.page === 'held')).toBe(true)
    await page.reload()
    await page.getByRole('heading', { name: 'Big picture v2', exact: true }).waitFor()

    // The project folder is fast-forwarded only while clean, so installs and builds must leave nothing git sees.
    expect(git(project, 'status', '--porcelain')).toBe('')
  }, 660_000)
})
