import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const main = fileURLToPath(new URL('./main.ts', import.meta.url))
const children: ChildProcess[] = []
afterEach(() => { for (const child of children.splice(0)) child.kill('SIGKILL') })

const freePort = () => new Promise<number>((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const port = (s.address() as { port: number }).port; s.close(() => resolve(port)) }) })

function start(port: number, dataDir: string) {
  const child = spawn(process.execPath, [main, 'serve'], { env: { ...process.env, DESK_PORT: String(port), NORTHSTAR_DATA_DIR: dataDir, DESK_COLLECT: 'off' } })
  children.push(child)
  const state = { out: '', exited: false }
  child.stdout.on('data', (d) => { state.out += d })
  child.on('exit', () => { state.exited = true })
  return { child, state }
}
const until = async (check: () => boolean, ms = 15_000) => { for (let t = 0; t < ms && !check(); t += 100) await new Promise((r) => setTimeout(r, 100)); return check() }

// Source: the review of Site at login - an agent started beside npm run desk must wait for the port and take over, never exit or loop.
describe('site process when the port is taken', () => {
  it('keeps waiting while another copy serves, then serves once that copy stops', async () => {
    const port = await freePort()
    const dataDir = mkdtempSync(join(tmpdir(), 'desk-main-'))
    const first = start(port, dataDir)
    expect(await until(() => first.state.out.includes('Big picture desk on'))).toBe(true)
    const second = start(port, dataDir)
    await new Promise((r) => setTimeout(r, 7500))
    expect(second.state.exited).toBe(false)
    expect(second.state.out).toBe('')
    first.child.kill('SIGKILL')
    expect(await until(() => second.state.out.includes('Big picture desk on'))).toBe(true)
    await new Promise((r) => setTimeout(r, 500))
    expect(second.state.out.match(/Big picture desk on/g)).toHaveLength(1)
    expect((await fetch(`http://127.0.0.1:${port}/api/desk/settings`)).status).toBe(200)
  }, 40_000)
})
