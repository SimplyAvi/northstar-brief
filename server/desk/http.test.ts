import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDeskServer } from './http.ts'
import { DeskService } from './service.ts'
import { DeskStore } from './store.ts'
import type { AgentEnvironment } from './agents.ts'

let port = 0
let close = () => {}
const agents: AgentEnvironment = { launchAgentsDir: '/nonexistent', logsDir: '/nonexistent', nodePath: 'node', projectDir: '/x', uid: 501, port: 0, launchctl: async () => ({ ok: true, output: '' }) }

beforeAll(async () => {
  const store = new DeskStore(':memory:')
  const server = createDeskServer({ service: new DeskService({ store, rsshub: '' }), staticDir: null, agents, onQuit: () => { throw new Error('quit must not run') } })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
  close = () => server.close()
})
afterAll(() => close())

// Source: the review of the localhost server - a web page the person visits must not be able to drive it.
describe('desk API guards', () => {
  it('refuses a cross-site text/plain POST that would skip a browser preflight', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/desk/quit`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })
    expect(response.status).toBe(415)
  })
  it('refuses a request whose Host is another name, as a DNS-rebinding page sends', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path: '/api/desk/settings', headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) }).on('error', reject).end()
    })
    expect(status).toBe(403)
  })
  it('refuses a read that a page on another site sent, since Buffer reads cost quota', async () => {
    for (const site of ['cross-site', 'same-site']) {
      const response = await fetch(`http://127.0.0.1:${port}/api/desk/settings`, { headers: { 'Sec-Fetch-Site': site } })
      expect(response.status).toBe(403)
    }
    expect((await fetch(`http://127.0.0.1:${port}/api/desk/settings`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(200)
  })
  it('answers a normal local read', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/desk/settings`)
    expect(response.status).toBe(200)
  })
})
