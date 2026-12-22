import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const SITE_LABEL = 'com.northstar-brief.site'
export const SCHEDULE_LABEL = 'com.northstar-brief.schedule'
export const SCHEDULE_HOURS = [6, 12, 18]

export interface AgentEnvironment {
  /** Variables copied into both plists so a login-run site and digest read the same data, RSSHub and model as the install-time process. */
  environment?: Record<string, string>
  siteLabel?: string
  scheduleLabel?: string
  launchAgentsDir: string
  logsDir: string
  nodePath: string
  projectDir: string
  uid: number
  port: number
  launchctl: (args: string[]) => Promise<{ ok: boolean; output: string }>
}

/** Overrides the plists carry. DESK_MODEL_KEY is left out on purpose so no key is written to a readable file. */
const PASSTHROUGH = ['NORTHSTAR_DATA_DIR', 'RSSHUB_URL', 'DESK_MODEL_URL', 'DESK_MODEL', 'DESK_LABEL_PREFIX', 'DESK_LAUNCH_AGENTS_DIR', 'DESK_LOGS_DIR']

export function defaultEnvironment(projectDir: string, port: number): AgentEnvironment {
  const prefix = process.env.DESK_LABEL_PREFIX
  return {
    ...(prefix ? { siteLabel: `${prefix}.site`, scheduleLabel: `${prefix}.schedule` } : {}),
    environment: Object.fromEntries(PASSTHROUGH.filter((name) => process.env[name]).map((name) => [name, process.env[name]!])),
    launchAgentsDir: process.env.DESK_LAUNCH_AGENTS_DIR ?? join(homedir(), 'Library', 'LaunchAgents'),
    logsDir: process.env.DESK_LOGS_DIR ?? join(homedir(), 'Library', 'Logs', 'northstar-brief'),
    nodePath: process.execPath,
    projectDir,
    uid: process.getuid?.() ?? 501,
    port,
    launchctl: (args) => new Promise((resolve) => execFile('/bin/launchctl', args, (error, stdout, stderr) => resolve({ ok: !error, output: `${stdout}${stderr}`.trim() }))),
  }
}

export const siteLabel = (env: AgentEnvironment) => env.siteLabel ?? SITE_LABEL
const scheduleLabel = (env: AgentEnvironment) => env.scheduleLabel ?? SCHEDULE_LABEL
const esc = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;')

export function sitePlist(env: AgentEnvironment): string {
  // Restart only after a crash: Stop the site now exits cleanly and must stay stopped.
  return plist(siteLabel(env), [env.nodePath, join(env.projectDir, 'server/desk/main.ts'), 'serve'], env, '<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>')
}

export function schedulePlist(env: AgentEnvironment): string {
  const times = SCHEDULE_HOURS.map((hour) => `<dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>0</integer></dict>`).join('')
  return plist(scheduleLabel(env), [env.nodePath, join(env.projectDir, 'server/desk/main.ts'), 'digest'], env, `<key>StartCalendarInterval</key><array>${times}</array>`)
}

function plist(label: string, args: string[], env: AgentEnvironment, extra: string): string {
  const name = label.split('.').pop()
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map((a) => `<string>${esc(a)}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${esc(env.projectDir)}</string>
<key>EnvironmentVariables</key><dict>${Object.entries({ ...env.environment, DESK_PORT: String(env.port) }).map(([k, v]) => `<key>${k}</key><string>${esc(v)}</string>`).join('')}</dict>
${extra}
<key>StandardOutPath</key><string>${esc(join(env.logsDir, `${name}.log`))}</string>
<key>StandardErrorPath</key><string>${esc(join(env.logsDir, `${name}.log`))}</string>
</dict></plist>
`
}

export interface AgentState { site: boolean; schedule: boolean }

export function agentState(env: AgentEnvironment): AgentState {
  return { site: existsSync(join(env.launchAgentsDir, `${siteLabel(env)}.plist`)), schedule: existsSync(join(env.launchAgentsDir, `${scheduleLabel(env)}.plist`)) }
}

const domain = (env: AgentEnvironment) => `gui/${env.uid}`

function writePlist(env: AgentEnvironment, label: string, content: string) {
  mkdirSync(env.launchAgentsDir, { recursive: true })
  mkdirSync(env.logsDir, { recursive: true })
  writeFileSync(join(env.launchAgentsDir, `${label}.plist`), content)
}

function removePlist(env: AgentEnvironment, label: string) {
  const file = join(env.launchAgentsDir, `${label}.plist`)
  if (existsSync(file)) unlinkSync(file)
}

async function setSchedule(env: AgentEnvironment, on: boolean): Promise<string | null> {
  const label = scheduleLabel(env)
  if (!on) { removePlist(env, label); await env.launchctl(['bootout', `${domain(env)}/${label}`]); return null }
  writePlist(env, label, schedulePlist(env))
  await env.launchctl(['bootout', `${domain(env)}/${label}`])
  const result = await env.launchctl(['bootstrap', domain(env), join(env.launchAgentsDir, `${label}.plist`)])
  return result.ok ? null : `launchctl could not start ${label}: ${result.output}`
}

/**
 * Turning the site on never boots out a loaded site job: when this page is served by that job, bootout would end the
 * process answering the request. Turning it off removes the login plist only; Stop the site now ends the running process.
 */
async function setSite(env: AgentEnvironment, on: boolean): Promise<string | null> {
  const label = siteLabel(env)
  if (!on) { removePlist(env, label); return null }
  writePlist(env, label, sitePlist(env))
  if ((await env.launchctl(['print', `${domain(env)}/${label}`])).ok) return null
  const result = await env.launchctl(['bootstrap', domain(env), join(env.launchAgentsDir, `${label}.plist`)])
  return result.ok ? null : `launchctl could not start ${label}: ${result.output}`
}

/** Applies only the switches that changed, so toggling one agent never touches the other. */
export async function applyAgents(env: AgentEnvironment, wanted: AgentState): Promise<string[]> {
  const current = agentState(env)
  const errors: Array<string | null> = []
  if (wanted.schedule !== current.schedule) errors.push(await setSchedule(env, wanted.schedule))
  if (wanted.site !== current.site) errors.push(await setSite(env, wanted.site))
  return errors.filter((e): e is string => !!e)
}
