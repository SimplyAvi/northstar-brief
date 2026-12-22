import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'

/** launchd restarts the site job after any exit but a clean one (KeepAlive SuccessfulExit false), so this code asks for a restart. */
export const RESTART_EXIT_CODE = 75
export const UPDATE_INTERVAL_MS = 30_000
const RETRY_MS = 15 * 60_000
/** Each build carries the commit it came from, so a start can tell whether dist matches the server code it loaded. */
const STAMP_FILE = 'build.json'
// Staging folders sit beside dist and are git-ignored: an untracked folder would make the project folder dirty, and a dirty folder is never fast-forwarded.
const STAGE_DIR = 'dist.next'
const PREVIOUS_DIR = 'dist.prev'
const INSTALL_RECORD = 'node_modules/.northstar-installed-lock'

export interface SiteBuild { server: string | null; page: string | null; updating: boolean; error: string | null }

/** Keeps the last part of a command's output: npm ci and a failed build print the reason at the end. */
const TAIL = 4000

const run = (command: string, args: string[], cwd: string, env?: Record<string, string>) => new Promise<{ ok: boolean; output: string }>((resolve) => {
  let output = ''
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  const keep = (chunk: Buffer) => { output = (output + chunk.toString('utf8')).slice(-TAIL) }
  child.stdout.on('data', keep)
  child.stderr.on('data', keep)
  child.on('error', (error) => resolve({ ok: false, output: error.message }))
  child.on('close', (code) => resolve({ ok: code === 0, output: output.trim() }))
})

/**
 * The login item runs under launchd with PATH=/usr/bin:/bin:/usr/sbin:/sbin, where neither npm nor the node its scripts
 * start with `#!/usr/bin/env node` can be found, so both come from the folder of the node running this server.
 */
function npmCommand(): { command: string; env: Record<string, string> } {
  const bin = dirname(process.execPath)
  const npm = join(bin, 'npm')
  return { command: existsSync(npm) ? npm : 'npm', env: { PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter) } }
}

const readStamp = (dir: string): string | null => {
  try { return (JSON.parse(readFileSync(join(dir, STAMP_FILE), 'utf8')) as { commit?: string }).commit ?? null } catch { return null }
}

/**
 * Rebuilds the page when the project folder's commit moves, into a staging folder so a failed build never takes the
 * earlier page down. Publishing the staged build and restarting the server are left to the caller, which knows when
 * a Refresh is still running.
 */
export class SiteUpdater {
  /** The commit the running server code came from, read once at start. */
  serverCommit: string | null = null
  page: string | null
  updating = false
  error: string | null = null
  private failed: { commit: string; at: number } | null = null
  private staged: string | null = null
  private readonly projectDir: string

  constructor(projectDir: string) {
    this.projectDir = projectDir
    this.page = readStamp(this.path('dist'))
  }

  private path(name: string) { return join(this.projectDir, name) }

  async head(): Promise<string | null> {
    const result = await run('git', ['rev-parse', 'HEAD'], this.projectDir)
    return result.ok && /^[0-9a-f]{40,64}$/.test(result.output) ? result.output : null
  }

  async start() {
    this.serverCommit = await this.head()
    if (!this.serverCommit) console.log('The site cannot read the project folder\'s commit, so it will not rebuild itself after changes.')
  }

  status(): SiteBuild { return { server: this.serverCommit, page: this.page, updating: this.updating, error: this.error } }

  /** True while the page on disk comes from another commit than the server code and no build has failed; after a failure the earlier page beats none. */
  holdPage(): boolean {
    return !!this.serverCommit && this.page !== this.serverCommit && !this.failed
  }

  private needsInstall(): boolean {
    if (!existsSync(this.path('node_modules/.package-lock.json'))) return true
    try { return readFileSync(this.path(INSTALL_RECORD), 'utf8').trim() !== this.lockHash() } catch { return true }
  }

  private lockHash() { return createHash('sha256').update(readFileSync(this.path('package-lock.json'))).digest('hex') }

  /** Builds the folder's current commit into the staging folder unless dist already has it; returns the commit staged. */
  async stage(): Promise<string | null> {
    const commit = await this.head()
    if (!commit || commit === this.page) return null
    if (this.failed?.commit === commit && Date.now() - this.failed.at < RETRY_MS) return null
    this.updating = true
    const short = commit.slice(0, 7)
    const npm = npmCommand()
    let step = ''
    try {
      console.log(`Building the page for ${short}.`)
      if (this.needsInstall()) {
        step = 'npm ci'
        const install = await run(npm.command, ['ci', '--prefer-offline', '--no-audit', '--no-fund'], this.projectDir, npm.env)
        if (!install.ok) throw new Error(install.output)
        writeFileSync(this.path(INSTALL_RECORD), this.lockHash())
      }
      step = 'npm run build'
      rmSync(this.path(STAGE_DIR), { recursive: true, force: true })
      const build = await run(npm.command, ['run', 'build'], this.projectDir, { ...npm.env, NORTHSTAR_OUT_DIR: STAGE_DIR })
      if (!build.ok) throw new Error(build.output)
      // A commit that landed during the build may be only partly in it; the next check builds the newer commit whole.
      if ((await this.head()) !== commit) { rmSync(this.path(STAGE_DIR), { recursive: true, force: true }); return null }
      writeFileSync(join(this.path(STAGE_DIR), STAMP_FILE), JSON.stringify({ commit, builtAt: new Date().toISOString() }))
      this.staged = commit
      this.failed = null
      this.error = null
      return commit
    } catch (error) {
      this.failed = { commit, at: Date.now() }
      this.error = `The site could not update to the latest change (${short}): ${step} failed. It keeps the earlier page and tries again in 15 minutes. Details are in the site log.`
      console.log(`${step} failed for ${short}:\n${error instanceof Error ? error.message : String(error)}`)
      return null
    } finally { this.updating = false }
  }

  /** Moves the staged build into dist; between the two renames dist is missing for a moment, which the server answers with its placeholder page. */
  publish() {
    if (!this.staged) return
    rmSync(this.path(PREVIOUS_DIR), { recursive: true, force: true })
    if (existsSync(this.path('dist'))) renameSync(this.path('dist'), this.path(PREVIOUS_DIR))
    renameSync(this.path(STAGE_DIR), this.path('dist'))
    rmSync(this.path(PREVIOUS_DIR), { recursive: true, force: true })
    this.page = this.staged
    this.staged = null
    console.log(`Serving the page for ${this.page.slice(0, 7)}.`)
  }
}

export interface KeepCurrentOptions {
  updater: SiteUpdater
  /** True while a Refresh or digest runs; a restart waits for it so the person's job finishes. */
  busy: () => boolean
  /** Ends this process so launchd starts it again on the new server code. */
  restart: () => void
  intervalMs?: number
}

/**
 * Checks the project folder's commit now and then every interval, one check at a time. A build for the server's own
 * commit is published at once; a build for a newer commit is published only right before the restart that loads the
 * matching server code, so the page and the server never come from different commits while both run.
 */
export function keepSiteCurrent({ updater, busy, restart, intervalMs = UPDATE_INTERVAL_MS }: KeepCurrentOptions) {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  void (async () => {
    for (;;) {
      try {
        const staged = await updater.stage()
        if (staged && staged === updater.serverCommit) updater.publish()
        else if (staged) {
          while (busy()) await pause(1000)
          updater.publish()
          restart()
          return
        }
      } catch (error) {
        console.error(`The site could not swap in its new page: ${error instanceof Error ? error.message : String(error)}`)
      }
      await pause(intervalMs)
    }
  })()
}
