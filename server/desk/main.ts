import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultEnvironment, siteLabel } from './agents.ts'
import { runAllDigests } from './digest.ts'
import { createDeskServer } from './http.ts'
import { openAiCompatibleClient } from './llm.ts'
import { DeskService } from './service.ts'
import { DeskStore } from './store.ts'
import { keepSiteCurrent, RESTART_EXIT_CODE, SiteUpdater, UPDATE_INTERVAL_MS } from './update.ts'

export const DESK_PORT = Number(process.env.DESK_PORT ?? 4177)
const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dataDir = process.env.NORTHSTAR_DATA_DIR ?? join(homedir(), 'Library', 'Application Support', 'northstar-brief')
const rsshub = process.env.RSSHUB_URL ?? 'http://127.0.0.1:1200'

function createService() {
  return new DeskService({ store: new DeskStore(join(dataDir, 'desk.sqlite')), rsshub, bufferUrl: process.env.BUFFER_API_URL })
}

async function serve() {
  const service = createService()
  const agents = defaultEnvironment(projectDir, DESK_PORT)
  // launchd names the job it runs in XPC_SERVICE_NAME. Only the Site at login job rebuilds and restarts itself:
  // npm run desk in Terminal and the tests serve the folder as it is, and only launchd starts a job that exits for a restart.
  const updater = process.env.XPC_SERVICE_NAME === siteLabel(agents) ? new SiteUpdater(projectDir) : null
  await updater?.start()
  const server = createDeskServer({ service, staticDir: join(projectDir, 'dist'), agents, onQuit: () => process.exit(0), site: updater ?? undefined })
  // A taken port means another copy (such as npm run desk in Terminal) is serving: wait and take over when it stops,
  // so the login agent neither loops through restarts nor leaves the site down. Only the serving copy polls feeds.
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EADDRINUSE') { console.error(error.message); process.exit(1) }
    setTimeout(listen, 3000)
  })
  server.once('listening', () => {
    console.log(`Big picture desk on http://127.0.0.1:${DESK_PORT}`)
    if (process.env.DESK_COLLECT !== 'off') service.startCollecting()
    // Only the serving copy rebuilds, as only it polls feeds; a copy waiting for the port checks once it takes over.
    if (updater?.serverCommit) keepSiteCurrent({
      updater,
      busy: () => service.job.running,
      restart: () => { console.log('Restarting on the new server code.'); process.exit(RESTART_EXIT_CODE) },
      intervalMs: Number(process.env.DESK_UPDATE_INTERVAL_MS) || UPDATE_INTERVAL_MS,
    })
  })
  const listen = () => server.listen(DESK_PORT, '127.0.0.1')
  listen()
}

async function digest() {
  const service = createService()
  await service.collect()
  const results = await runAllDigests(service.store, openAiCompatibleClient(service.modelConfig()))
  for (const r of results) console.log(`${r.segment}: ${r.error ?? (r.id === null ? 'no recent headlines' : 'saved')}`)
  service.store.close()
}

const command = process.argv[2]
if (command === 'serve') await serve()
else if (command === 'digest') await digest()
else if (command) { console.error('Usage: main.ts serve | digest'); process.exit(2) }
