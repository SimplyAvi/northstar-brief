import { createReadStream, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { buildConnections } from './connections.ts'
import { agentState, applyAgents, type AgentEnvironment } from './agents.ts'
import { SEGMENT_WINDOW_HOURS, type Digest, type Story } from './digest.ts'
import { SEGMENTS, type Segment } from './feeds.ts'
import { approveDraft, type DeskService } from './service.ts'
import { RETENTION_MS, type DigestRow, type Headline, type PublishTarget } from './store.ts'
import type { SiteBuild } from './update.ts'

const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' }

/** What the server needs from the login item's updater: whether to hold the page back, and what to report about the build. */
export interface SiteBuildView { status(): SiteBuild; holdPage(): boolean }

export interface DeskServerOptions { service: DeskService; staticDir: string | null; agents: AgentEnvironment; onQuit?: () => void; site?: SiteBuildView }

/** A page that reloads itself, shown while the page on disk does not match the server code or is missing. */
const placeholder = (res: ServerResponse, heading: string, text: string) => {
  res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '5' })
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="5"><title>${heading}</title></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#07101f;color:#e8eefc;font:16px/1.5 system-ui,sans-serif"><main style="max-width:34rem;padding:2rem"><h1 style="font-size:1.5rem">${heading}</h1><p>${text}</p></main></body></html>`)
}
const updatingPage = (res: ServerResponse) => placeholder(res, 'Big picture is updating', 'The site is building the page for the latest change. This page reloads itself every 5 seconds.')

/** Most headlines one topic page can list; the page says so when it reaches this. */
const HEADLINE_CAP = 100

const isFile = (file: string) => { try { return statSync(file).isFile() } catch { return false } }

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? (JSON.parse(text) as Record<string, unknown>) : {}
}

function presentStory(story: Story, index: number, headlines: Headline[]) {
  return { ...story, index, links: story.sources.map((i) => headlines[i]).filter(Boolean).map((h) => ({ title: h.title, source: h.source, link: h.link })) }
}

function present(row: DigestRow) {
  const digest = row.digest as Digest
  return {
    id: row.id,
    segment: row.segment,
    generatedAt: row.generatedAt,
    model: row.model,
    bigPicture: digest.big_picture,
    stories: digest.stories.map((story, index) => presentStory(story, index, row.headlines)),
  }
}

export function createDeskServer({ service, staticDir, agents, onQuit, site }: DeskServerOptions): Server {
  const { store } = service
  const route = async (req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams) => {
    const method = req.method ?? 'GET'
    const now = Date.now()
    /** One digest per segment: the chosen day's (YYYY-MM-DD) or the latest. */
    const digestRows = (date: string | null): DigestRow[] => {
      if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
        const [y, m, d] = date.split('-').map(Number)
        const start = new Date(y, m - 1, d).getTime()
        const day = store.digestsBetween(start, start + 86_400_000)
        return SEGMENTS.map((s) => day.find((r) => r.segment === s)).filter((r): r is DigestRow => !!r)
      }
      const latest = store.latestDigests()
      return SEGMENTS.map((s) => latest.find((r) => r.segment === s)).filter((r): r is DigestRow => !!r)
    }
    if (method === 'GET' && path === '/api/desk/digests') return send(res, 200, { digests: digestRows(query.get('date')).map(present) })
    // Only the folder's own headlines: a topic page reads this, never another segment's rows. On a past day it lists what that day's digest was shown.
    if (method === 'GET' && path === '/api/desk/headlines') {
      const segment = query.get('segment') ?? ''
      if (!(SEGMENTS as readonly string[]).includes(segment)) return send(res, 400, { error: 'Unknown segment' })
      const date = query.get('date')
      const past = date ? digestRows(date).find((r) => r.segment === segment) : undefined
      const items = date
        ? (past?.headlines ?? [])
        : store.recentItems([segment as Segment], now - SEGMENT_WINDOW_HOURS[segment as Segment] * 3_600_000, HEADLINE_CAP)
      return send(res, 200, { segment, cap: HEADLINE_CAP, headlines: items.map((i) => ({ title: i.title, source: i.source, link: i.link, publishedAt: i.publishedAt })) })
    }
    if (method === 'GET' && path === '/api/desk/connections') {
      const rows = digestRows(query.get('date'))
      return send(res, 200, { connections: buildConnections(rows), topics: rows.map((r) => ({ segment: r.segment, stories: (r.digest as Digest).stories.length })) })
    }
    if (method === 'GET' && path === '/api/desk/dates') {
      const dates = [...new Set(store.digestTimes(now - RETENTION_MS).map((t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }))]
      return send(res, 200, { dates })
    }
    if (method === 'GET' && path === '/api/desk/recaps') {
      const { weekly, recaps } = service.recaps()
      return send(res, 200, { weekly, recaps: recaps.map((r) => ({ name: r.name, stories: r.stories.map((s) => ({ ...presentStory(s.story, s.storyIndex, s.headlines), digestId: s.digestId, segment: s.segment })) })) })
    }
    if (method === 'GET' && path === '/api/desk/status') return send(res, 200, { job: service.job, sources: store.listSourceStatus(), items: store.countItems(), model: service.modelConfig().model, site: site?.status() ?? null })
    if (method === 'POST' && path === '/api/desk/refresh') {
      const body = await readJson(req)
      const segment = typeof body.segment === 'string' && (SEGMENTS as readonly string[]).includes(body.segment) ? (body.segment as Segment) : undefined
      return send(res, service.startRefresh(segment) ? 202 : 409, { job: service.job })
    }
    if (method === 'GET' && path === '/api/desk/settings') return send(res, 200, { voiceSamples: service.voiceSamples(), model: { ...service.modelConfig(), apiKey: undefined }, feeds: service.feeds(), agents: agentState(agents) })
    if (method === 'PUT' && path === '/api/desk/settings') {
      const body = await readJson(req)
      if (Array.isArray(body.voiceSamples)) service.setVoiceSamples(body.voiceSamples.map(String))
      if (body.model && typeof body.model === 'object') service.setModelConfig(body.model as Record<string, string>)
      return send(res, 200, { ok: true })
    }
    if (method === 'POST' && path === '/api/desk/feeds') {
      const body = await readJson(req)
      return send(res, 201, { feed: service.addFeed(String(body.name ?? ''), String(body.url ?? ''), String(body.segment ?? '')) })
    }
    if (method === 'DELETE' && path.startsWith('/api/desk/feeds/')) { service.removeFeed(decodeURIComponent(path.slice('/api/desk/feeds/'.length))); return send(res, 200, { ok: true }) }
    if (method === 'POST' && path === '/api/desk/agents') {
      const body = await readJson(req)
      const errors = await applyAgents(agents, { site: !!body.site, schedule: !!body.schedule })
      return send(res, errors.length ? 500 : 200, { agents: agentState(agents), errors, ...(errors.length ? { error: errors.join(' ') } : {}) })
    }
    if (method === 'POST' && path === '/api/desk/quit') {
      send(res, 200, { ok: true })
      setTimeout(onQuit ?? (() => process.exit(0)), 100)
      return
    }
    if (method === 'POST' && path === '/api/desk/drafts') {
      const body = await readJson(req)
      return send(res, 201, { draft: await service.draft(Number(body.digestId), Number(body.storyIndex), String(body.stance ?? ''), String(body.take ?? '')) })
    }
    if (method === 'GET' && path === '/api/desk/publishing') return send(res, 200, await service.publisher.state())
    if (method === 'PUT' && path === '/api/desk/publishing/key') { await service.publisher.saveKey(String((await readJson(req)).key ?? '')); return send(res, 200, { ok: true }) }
    if (method === 'DELETE' && path === '/api/desk/publishing/key') { await service.publisher.removeKey(); return send(res, 200, { ok: true }) }
    if (method === 'POST' && path === '/api/desk/publishing/connect') return send(res, 200, { settings: await service.publisher.connect() })
    if (method === 'PUT' && path === '/api/desk/publishing/settings') {
      const body = await readJson(req)
      service.publisher.configure({ channels: body.channels as Record<string, string> | undefined, times: body.times })
      return send(res, 200, { ok: true })
    }
    if (method === 'POST' && path === '/api/desk/publishing/refresh') return send(res, 200, { publications: await service.publisher.refreshStatus() })
    const approval = /^\/api\/desk\/drafts\/(\d+)\/approve$/.exec(path)
    if (method === 'POST' && approval) {
      const body = await readJson(req)
      const targets = (Array.isArray(body.targets) ? body.targets : []).filter((t): t is PublishTarget => t === 'x' || t === 'linkedin')
      return send(res, 200, await approveDraft(service, Number(approval[1]), { targets, xText: body.xText as string | undefined, linkedinText: body.linkedinText as string | undefined }))
    }
    if (method === 'GET' && path === '/api/desk/drafts') return send(res, 200, { drafts: store.listDrafts() })
    const draftId = /^\/api\/desk\/drafts\/(\d+)$/.exec(path)
    if (method === 'PUT' && draftId) {
      const body = await readJson(req)
      const status = ['draft', 'opened-x', 'copied-linkedin', 'posted'].includes(String(body.status)) ? (body.status as 'draft') : undefined
      const updated = store.updateDraft(Number(draftId[1]), { ...(typeof body.xText === 'string' ? { xText: body.xText } : {}), ...(typeof body.linkedinText === 'string' ? { linkedinText: body.linkedinText } : {}), ...(status ? { status } : {}) }, now)
      return updated ? send(res, 200, { draft: updated }) : send(res, 404, { error: 'Draft not found' })
    }
    return send(res, 404, { error: 'Not found' })
  }

  const serveStatic = (res: ServerResponse, path: string) => {
    if (!staticDir) return send(res, 404, { error: 'Not found' })
    if (site?.holdPage()) return updatingPage(res)
    const safe = normalize(path).replace(/^(\.\.[/\\])+/, '')
    let file = join(staticDir, safe)
    if (!file.startsWith(staticDir) || !isFile(file)) file = join(staticDir, 'index.html')
    const stream = createReadStream(file)
    stream.once('open', () => { res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }); stream.pipe(res) })
    // dist is missing before the first build and for a moment while a new build is swapped in.
    stream.once('error', () => { if (res.headersSent) res.destroy(); else missingPage(res) })
  }
  const missingPage = (res: ServerResponse) => {
    const error = site?.status().error
    if (error) return placeholder(res, 'Big picture could not build its page', error)
    if (site) return updatingPage(res)
    placeholder(res, 'Big picture has no page yet', 'Run npm run build in the project folder, then reload this page.')
  }

  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname.startsWith('/api/desk/')) {
      // A web page the person visits can send simple cross-site POSTs and rebind its own name to 127.0.0.1; both are refused here.
      // Reads cost Buffer requests and Keychain launches, so a page on another site must not be able to loop them either.
      const site = req.headers['sec-fetch-site']
      if (site === 'cross-site' || site === 'same-site') return send(res, 403, { error: 'Forbidden origin' })
      const host = (req.headers.host ?? '').replace(/:\d+$/, '')
      if (host !== '127.0.0.1' && host !== 'localhost') return send(res, 403, { error: 'Forbidden host' })
      if (req.method !== 'GET' && !(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'JSON requests only' })
      route(req, res, url.pathname, url.searchParams).catch((error) => { if (!res.headersSent) send(res, 400, { error: error instanceof Error ? error.message : 'Bad request' }) })
      return
    }
    serveStatic(res, url.pathname)
  })
}
