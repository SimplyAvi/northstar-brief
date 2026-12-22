import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const SITE_LABEL = 'com.northstar-brief.site'
export const SCHEDULE_LABEL = 'com.northstar-brief.schedule'
export const SCHEDULE_HOURS = [6, 12, 18]

export interface AgentEnvironment {
  launchAgentsDir: string
  logsDir: string
  nodePath: string
  projectDir: string
  uid: number
  port: number
  launchctl: (args: string[]) => Promise<{ ok: boolean; output: string }>
}

export function defaultEnvironment(projectDir: string, port: number): AgentEnvironment {
  return {
    launchAgentsDir: join(homedir(), 'Library', 'LaunchAgents'),
    logsDir: join(homedir(), 'Library', 'Logs', 'northstar-brief'),
    nodePath: process.execPath,
    projectDir,
    uid: process.getuid?.() ?? 501,
    port,
    launchctl: (args) => new Promise((resolve) => execFile('/bin/launchctl', args, (error, stdout, stderr) => resolve({ ok: !error, output: `${stdout}${stderr}`.trim() }))),
  }
}

const esc = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;')

export function sitePlist(env: AgentEnvironment): string {
  return plist(SITE_LABEL, [env.nodePath, join(env.projectDir, 'server/desk/main.ts'), 'serve'], env, '<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>')
}

export function schedulePlist(env: AgentEnvironment): string {
  const times = SCHEDULE_HOURS.map((hour) => `<dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>0</integer></dict>`).join('')
  return plist(SCHEDULE_LABEL, [env.nodePath, join(env.projectDir, 'server/desk/main.ts'), 'digest'], env, `<key>StartCalendarInterval</key><array>${times}</array>`)
}

function plist(label: string, args: string[], env: AgentEnvironment, extra: string): string {
  const name = label.split('.').pop()
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map((a) => `<string>${esc(a)}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${esc(env.projectDir)}</string>
<key>EnvironmentVariables</key><dict><key>DESK_PORT</key><string>${env.port}</string></dict>
${extra}
<key>StandardOutPath</key><string>${esc(join(env.logsDir, `${name}.log`))}</string>
<key>StandardErrorPath</key><string>${esc(join(env.logsDir, `${name}.log`))}</string>
</dict></plist>
`
}

export interface AgentState { site: boolean; schedule: boolean }

export function agentState(env: AgentEnvironment): AgentState {
  return { site: existsSync(join(env.launchAgentsDir, `${SITE_LABEL}.plist`)), schedule: existsSync(join(env.launchAgentsDir, `${SCHEDULE_LABEL}.plist`)) }
}

async function setAgent(env: AgentEnvironment, label: string, content: string, enabled: boolean): Promise<string | null> {
  const file = join(env.launchAgentsDir, `${label}.plist`)
  const domain = `gui/${env.uid}`
  if (enabled) {
    mkdirSync(env.launchAgentsDir, { recursive: true })
    mkdirSync(env.logsDir, { recursive: true })
    writeFileSync(file, content)
    await env.launchctl(['bootout', `${domain}/${label}`])
    const result = await env.launchctl(['bootstrap', domain, file])
    return result.ok ? null : `launchctl could not start ${label}: ${result.output}`
  }
  if (existsSync(file)) unlinkSync(file)
  // The running process is not stopped here: stopping the site agent would end the page that is answering this request.
  if (label === SCHEDULE_LABEL) await env.launchctl(['bootout', `${domain}/${label}`])
  return null
}

export async function applyAgents(env: AgentEnvironment, wanted: AgentState): Promise<string[]> {
  const errors = [
    await setAgent(env, SCHEDULE_LABEL, schedulePlist(env), wanted.schedule),
    await setAgent(env, SITE_LABEL, sitePlist(env), wanted.site),
  ]
  return errors.filter((e): e is string => !!e)
}

export const stopSiteAgent = (env: AgentEnvironment) => env.launchctl(['bootout', `gui/${env.uid}/${SITE_LABEL}`])
