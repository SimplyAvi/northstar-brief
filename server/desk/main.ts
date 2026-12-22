import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultEnvironment } from './agents.ts'
import { runAllDigests } from './digest.ts'
import { createDeskServer } from './http.ts'
import { openAiCompatibleClient } from './llm.ts'
import { DeskService } from './service.ts'
import { DeskStore } from './store.ts'

export const DESK_PORT = Number(process.env.DESK_PORT ?? 4177)
const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dataDir = process.env.NORTHSTAR_DATA_DIR ?? join(homedir(), 'Library', 'Application Support', 'northstar-brief')
const rsshub = process.env.RSSHUB_URL ?? 'http://127.0.0.1:1200'

function createService() {
  return new DeskService({ store: new DeskStore(join(dataDir, 'desk.sqlite')), rsshub })
}

async function serve() {
  const service = createService()
  const server = createDeskServer({ service, staticDir: join(projectDir, 'dist'), agents: defaultEnvironment(projectDir, DESK_PORT), onQuit: () => process.exit(0) })
  // Exit cleanly when the port is taken so the login agent does not restart in a loop beside npm run desk.
  server.on('error', (error: NodeJS.ErrnoException) => { console.error(error.message); process.exit(error.code === 'EADDRINUSE' ? 0 : 1) })
  server.listen(DESK_PORT, '127.0.0.1', () => console.log(`Big picture desk on http://127.0.0.1:${DESK_PORT}`))
  service.startCollecting()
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
