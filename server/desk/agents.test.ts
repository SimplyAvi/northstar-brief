import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentState, applyAgents, SCHEDULE_LABEL, SITE_LABEL, type AgentEnvironment } from './agents.ts'

// Source: the goal's runtime - the site starts at login and the schedule runs at 6 AM, noon and 6 PM, both controlled from Settings.
function scratch(fail = false, loaded = false) {
  const root = mkdtempSync(join(tmpdir(), 'desk-agents-'))
  const calls: string[][] = []
  const env: AgentEnvironment = {
    launchAgentsDir: join(root, 'LaunchAgents'), logsDir: join(root, 'Logs'), nodePath: '/usr/local/bin/node', projectDir: '/work/northstar-brief', uid: 501, port: 4177,
    launchctl: async (args) => { calls.push(args); return { ok: args[0] === 'print' ? loaded : !fail || args[0] === 'bootout', output: fail ? 'Bootstrap failed: 5' : '' } },
  }
  return { env, calls }
}

describe('launch agents controlled from Settings', () => {
  it('writes a run-at-login site agent and a 6 AM, noon and 6 PM schedule agent, and loads both', async () => {
    const { env, calls } = scratch()
    expect(await applyAgents(env, { site: true, schedule: true })).toEqual([])
    const site = readFileSync(join(env.launchAgentsDir, `${SITE_LABEL}.plist`), 'utf8')
    const schedule = readFileSync(join(env.launchAgentsDir, `${SCHEDULE_LABEL}.plist`), 'utf8')
    expect(site).toContain('<key>RunAtLoad</key><true/>')
    expect(site).toContain('/work/northstar-brief/server/desk/main.ts</string><string>serve')
    expect([...schedule.matchAll(/<key>Hour<\/key><integer>(\d+)/g)].map((m) => Number(m[1]))).toEqual([6, 12, 18])
    expect(schedule).toContain('<string>digest</string>')
    expect(calls.filter((c) => c[0] === 'bootstrap').map((c) => c[2].split('/').pop())).toEqual([`${SCHEDULE_LABEL}.plist`, `${SITE_LABEL}.plist`])
    expect(site).toContain('<key>SuccessfulExit</key><false/>')
    expect(agentState(env)).toEqual({ site: true, schedule: true })
  })

  it('removes an agent when its Settings switch goes off', async () => {
    const { env } = scratch()
    await applyAgents(env, { site: true, schedule: true })
    await applyAgents(env, { site: true, schedule: false })
    expect(existsSync(join(env.launchAgentsDir, `${SCHEDULE_LABEL}.plist`))).toBe(false)
    expect(agentState(env)).toEqual({ site: true, schedule: false })
  })

  it('reports launchctl failures instead of claiming success', async () => {
    const { env } = scratch(true)
    const errors = await applyAgents(env, { site: true, schedule: true })
    expect(errors.join(' ')).toContain('Bootstrap failed: 5')
  })

  it('never boots out the site agent from the page it serves, and leaves it alone when only the schedule switch changes', async () => {
    const { env, calls } = scratch(false, true)
    await applyAgents(env, { site: true, schedule: false })
    calls.length = 0
    await applyAgents(env, { site: true, schedule: true })
    expect(calls.some((c) => c.join(' ').includes(SITE_LABEL))).toBe(false)
    await applyAgents(env, { site: false, schedule: true })
    await applyAgents(env, { site: true, schedule: true })
    expect(calls.filter((c) => c[0] === 'bootout' && c[1].endsWith(SITE_LABEL))).toEqual([])
    expect(calls.filter((c) => c[0] === 'bootstrap' && c[2].endsWith(`${SITE_LABEL}.plist`))).toEqual([])
  })
})
