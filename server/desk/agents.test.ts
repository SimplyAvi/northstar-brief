import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentState, applyAgents, defaultEnvironment, SCHEDULE_LABEL, SITE_LABEL, type AgentEnvironment } from './agents.ts'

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

  it('carries the data, RSSHub and model overrides into both plists but never a model key', async () => {
    const { env } = scratch()
    env.environment = { NORTHSTAR_DATA_DIR: '/data/desk', RSSHUB_URL: 'http://127.0.0.1:1300' }
    await applyAgents(env, { site: true, schedule: true })
    for (const label of [SITE_LABEL, SCHEDULE_LABEL]) {
      const text = readFileSync(join(env.launchAgentsDir, `${label}.plist`), 'utf8')
      expect(text).toContain('<key>NORTHSTAR_DATA_DIR</key><string>/data/desk</string>')
      expect(text).toContain('<key>RSSHUB_URL</key><string>http://127.0.0.1:1300</string>')
      expect(text).toContain('<key>DESK_PORT</key>')
    }
  })

  it('uses scratch labels, plist folder and logs folder from the environment', () => {
    const saved = { ...process.env }
    Object.assign(process.env, { DESK_LABEL_PREFIX: 'com.proof.desk', DESK_LAUNCH_AGENTS_DIR: '/tmp/proof-agents', DESK_LOGS_DIR: '/tmp/proof-logs', DESK_MODEL_KEY: 'secret-key' })
    try {
      const env = defaultEnvironment('/work', 4999)
      expect([env.siteLabel, env.scheduleLabel, env.launchAgentsDir, env.logsDir]).toEqual(['com.proof.desk.site', 'com.proof.desk.schedule', '/tmp/proof-agents', '/tmp/proof-logs'])
      expect(env.environment).toMatchObject({ DESK_LABEL_PREFIX: 'com.proof.desk' })
      expect(Object.keys(env.environment ?? {})).not.toContain('DESK_MODEL_KEY')
    } finally { process.env = saved }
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
