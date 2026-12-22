import { useCallback, useEffect, useState } from 'react'
import {
  deskFetch, formatAmount, groupPlayers, LINKEDIN_COMPOSE_URL, PLAYER_KIND_LABELS, RECAP_TABS, SEGMENT_TABS, STANCES, TOPICS, BIG_PICTURE_BASE, topicLabel, wordCount, xIntentUrl,
  TARGET_LABELS, type DeskCall, type DeskConnection, type DeskDigest, type DeskHeadline, type DeskDraft, type DeskPublishing, type DeskRecap, type DeskSettings, type DeskStatus, type DeskStory,
} from './desk-api'

type Tab = { kind: 'segment' | 'recap' | 'settings' | 'connections'; name: string }

const recapSlug = (name: string) => `recap-${name.toLowerCase()}`

/** The page address names the page: a topic, a recap, Settings, or (at the bare address) how the topics connect. */
export function routeFromHash(hash: string): Tab {
  const slug = hash.replace(/^#\/big-picture\/?/, '')
  const topic = TOPICS.find((t) => t.slug === slug)
  if (topic) return { kind: 'segment', name: topic.segment }
  const recap = RECAP_TABS.find((r) => recapSlug(r) === slug)
  if (recap) return { kind: 'recap', name: recap }
  if (slug === 'settings') return { kind: 'settings', name: 'Settings' }
  return { kind: 'connections', name: 'Connections' }
}
const hrefOf = (tab: Tab) => tab.kind === 'segment' ? `${BIG_PICTURE_BASE}/${TOPICS.find((t) => t.segment === tab.name)!.slug}` : tab.kind === 'recap' ? `${BIG_PICTURE_BASE}/${recapSlug(tab.name)}` : tab.kind === 'settings' ? `${BIG_PICTURE_BASE}/settings` : BIG_PICTURE_BASE

const VERDICT_LABELS: Record<DeskCall['verdict'], string> = { gains: 'Gains', pays: 'Pays', mixed: 'Mixed', neutral: 'Neutral' }
function CallLine({ who, call }: { who: string; call?: DeskCall }) {
  return call ? <p className={`bp-call bp-call-${call.verdict}`}><b>{who}: {VERDICT_LABELS[call.verdict]}</b> {call.reason}</p> : null
}

/** Every headline stored from this topic's own feeds; `version` changes when a refresh finishes so the list reloads in place. */
function Headlines({ segment, date, version }: { segment: string; date: string; version: unknown }) {
  const [data, setData] = useState<{ segment: string; date: string; headlines: DeskHeadline[]; cap: number } | null>(null)
  useEffect(() => {
    let live = true
    deskFetch<{ headlines: DeskHeadline[]; cap: number }>(`headlines?segment=${encodeURIComponent(segment)}${date ? `&date=${date}` : ''}`).then((r) => { if (live) setData({ ...r, segment, date }) }).catch(() => { if (live) setData(null) })
    return () => { live = false }
  }, [segment, date, version])
  // A refresh keeps the old list in place until the new one arrives, but another topic or day never shows the previous one.
  if (!data || data.segment !== segment || data.date !== date || !data.headlines.length) return null
  const { headlines, cap } = data
  return <section className="bp-headlines" aria-label={`${topicLabel(segment)} headlines`}><h3>{topicLabel(segment)} headlines <small>{headlines.length >= cap && !date ? `latest ${cap} from this folder` : `${headlines.length} from this folder`}</small></h3>
    <ul>{headlines.map((h) => <li key={h.link}><a href={h.link} target="_blank" rel="noreferrer">{h.title}</a><small>{h.source}</small></li>)}</ul></section>
}

/** Topics around a circle; a line joins two topics whose digests name the same company, body, person or group. */
function ConnectionsPage({ date, version }: { date: string; version: unknown }) {
  const [data, setData] = useState<{ connections: DeskConnection[]; topics: Array<{ segment: string; stories: number }> } | null>(null)
  useEffect(() => { let live = true; deskFetch<{ connections: DeskConnection[]; topics: Array<{ segment: string; stories: number }> }>(`connections${date ? `?date=${date}` : ''}`).then((r) => { if (live) setData(r) }).catch(() => { if (live) setData({ connections: [], topics: [] }) }); return () => { live = false } }, [date, version])
  if (!data) return null
  if (!data.topics.length) return <p className="bp-none bp-empty">No digests yet, so there is nothing to connect. Press Refresh to build them.</p>
  const at = (segment: string) => { const i = SEGMENT_TABS.indexOf(segment as never); const angle = (i / SEGMENT_TABS.length) * Math.PI * 2 - Math.PI / 2; return { x: 300 + Math.cos(angle) * 150, y: 215 + Math.sin(angle) * 160 } }
  const widest = Math.max(1, ...data.connections.map((c) => c.shared.length))
  return <section className="bp-connections" aria-label="How the topics connect">
    <svg viewBox="0 0 600 430" role="img" aria-label={`Chart of ${data.connections.length} links between topics`}>
      {data.connections.map((c) => { const p = at(c.a); const q = at(c.b); return <line key={`${c.a}|${c.b}`} data-link={`${c.a}|${c.b}`} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="#d7ff69" strokeOpacity={0.25 + 0.6 * (c.shared.length / widest)} strokeWidth={1 + 5 * (c.shared.length / widest)} /> })}
      {SEGMENT_TABS.map((s) => { const p = at(s); return <a key={s} href={hrefOf({ kind: 'segment', name: s })}><circle cx={p.x} cy={p.y} r="7" fill="#d7ff69" /><text x={p.x + (p.x > 310 ? 14 : p.x < 290 ? -14 : 0)} y={p.y + (Math.abs(p.x - 300) < 10 ? (p.y > 215 ? 24 : -14) : 4)} textAnchor={p.x > 310 ? 'start' : p.x < 290 ? 'end' : 'middle'} fill="#e8eaf0" fontSize="12">{topicLabel(s)}</text></a> })}
    </svg>
    <ul className="bp-links" aria-label="Shared players">{data.connections.length ? data.connections.map((c) => <li key={`${c.a}|${c.b}`}><strong>{topicLabel(c.a)} ↔ {topicLabel(c.b)}</strong><span>{c.shared.map((p) => p.name).join(', ')}</span>
      <ul className="bp-link-stories">{c.shared.map((p) => <li key={p.name}><b>{p.name}</b><small>{topicLabel(c.a)}: {p.a.join('; ')}</small><small>{topicLabel(c.b)}: {p.b.join('; ')}</small></li>)}</ul></li>) : <li>No topic shares a player yet.</li>}</ul>
  </section>
}

const time = (value: number) => new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value))

function ProsCons({ title, pros, cons }: { title: string; pros: string[]; cons: string[] }) {
  return <section className="bp-column"><h4>{title}</h4>
    <p className="bp-label">Pros <span>analysis</span></p>{pros.length ? <ul className="bp-pros">{pros.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="bp-none">No clear benefit found in the headlines.</p>}
    <p className="bp-label">Cons <span>analysis</span></p>{cons.length ? <ul className="bp-cons">{cons.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="bp-none">No clear cost found in the headlines.</p>}
  </section>
}

function StoryCard({ story }: { story: DeskStory }) {
  return <article className="bp-card" aria-label={story.title}>
    <h3>{story.title}</h3>
    <p className="bp-label">What happened</p><p>{story.what_happened}</p>
    <p className="bp-label">The players</p>
    <div className="bp-players">{groupPlayers(story.players).map(([kind, list]) => <div key={kind}><strong>{PLAYER_KIND_LABELS[kind] ?? kind}</strong><ul>{list.map((p) => <li key={p.name}>{p.name}<small>{p.role}</small></li>)}</ul></div>)}</div>
    {story.money.length ? <><p className="bp-label">Where the money goes</p><ul className="bp-money">{story.money.map((m, i) => <li key={i}><span>{m.from}</span><b aria-hidden="true">→</b><span>{m.to}</span><em>{formatAmount(m.amount_usd)}</em><small>{m.for}</small></li>)}</ul></> : null}
    <CallLine who="Common worker" call={story.worker_call} /><CallLine who="Wealthy and investors" call={story.wealthy_call} />
    <div className="bp-columns"><ProsCons title="Common worker" {...story.worker} /><ProsCons title="Wealthy and investors" {...story.wealthy} /></div>
    <p className="bp-label">What it means</p><p>{story.what_it_means}</p>
    <p className="bp-label">Sources</p><ul className="bp-sources">{story.links.map((l) => <li key={l.link}><a href={l.link} target="_blank" rel="noreferrer">{l.title}</a><small>{l.source}</small></li>)}</ul>
  </article>
}

function PublishBlock({ draft, x, linkedin, onError }: { draft: DeskDraft; x: string; linkedin: string; onError: (message: string) => void }) {
  const [info, setInfo] = useState<DeskPublishing | null>(null)
  const [targets, setTargets] = useState({ x: true, linkedin: true })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const load = useCallback(async () => { try { setInfo(await deskFetch<DeskPublishing>('publishing')) } catch { setInfo(null) } }, [])
  useEffect(() => { void load() }, [load, draft.id])
  if (!info || !info.keySaved || !info.channels.x && !info.channels.linkedin) return <p className="bp-none">To schedule posts, add your Buffer key and choose your channels in Settings. Nothing posts by itself.</p>
  const mine = info.publications.filter((p) => p.draftId === draft.id).sort((a, b) => (a.target < b.target ? 1 : -1))
  const available = (['x', 'linkedin'] as const).filter((t) => info.channels[t] && !mine.some((p) => p.target === t))
  const chosen = available.filter((t) => targets[t])
  const approve = async () => {
    setBusy(true); onError(''); setNote('')
    try {
      const result = await deskFetch<{ published: unknown[]; problems: string[] }>(`drafts/${draft.id}/approve`, { method: 'POST', body: { targets: chosen, xText: x, linkedinText: linkedin } })
      setNote(result.problems.join(' ')); await load()
    } catch (error) { onError(error instanceof Error ? error.message : 'Could not schedule') } finally { setBusy(false) }
  }
  const refresh = async () => { try { await deskFetch('publishing/refresh', { method: 'POST' }); await load() } catch (error) { onError(error instanceof Error ? error.message : 'Could not read Buffer') } }
  return <div className="bp-publish" aria-label="Schedule through Buffer">
    <h4>Schedule through Buffer</h4>
    {info.notices.map((n) => <p key={n} className="bp-warning" role="status">{n}</p>)}
    {available.length ? <fieldset className="bp-stance"><legend>Approve for</legend>{available.map((t) => <label key={t}><input type="checkbox" name={`publish-${t}`} checked={targets[t]} onChange={(e) => setTargets({ ...targets, [t]: e.target.checked })} />{TARGET_LABELS[t]}{info.queues[t] !== undefined ? ` (${info.queues[t]} of ${info.limit} queued)` : ''}</label>)}</fieldset> : null}
    {available.length ? <button className="primary-button" disabled={busy || !chosen.length} onClick={() => void approve()}>{busy ? 'Scheduling...' : 'Approve and schedule'}</button> : null}
    {note ? <p className="bp-warning" role="status">{note}</p> : null}
    {mine.length ? <ul className="bp-feeds">{mine.map((p) => <li key={p.id}><div><strong>{TARGET_LABELS[p.target]}</strong><small>{p.status === 'sent' ? 'Posted' : `Due ${time(p.dueAt)}`}</small></div><span className={p.status === 'error' ? 'bp-bad' : 'bp-ok'}>{p.status === 'scheduled' ? 'Scheduled' : p.status === 'sent' ? 'Sent' : p.status}</span></li>)}</ul> : null}
    {mine.length ? <button className="text-button" onClick={() => void refresh()}>Refresh status</button> : null}
    <p className="bp-none">Each post goes to Buffer only when you press Approve.</p>
  </div>
}

function DraftPanel({ story, digestId, onError }: { story: DeskStory; digestId: number; onError: (message: string) => void }) {
  const [stance, setStance] = useState<(typeof STANCES)[number]>('explain')
  const [take, setTake] = useState('')
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<DeskDraft | null>(null)
  const [x, setX] = useState('')
  const [linkedin, setLinkedin] = useState('')
  useEffect(() => { setDraft(null); setTake('') }, [story.title, digestId])
  const save = (patch: Record<string, string>) => { if (draft) void deskFetch(`drafts/${draft.id}`, { method: 'PUT', body: patch }).catch(() => {}) }
  const make = async () => {
    setBusy(true); onError('')
    try {
      const { draft: made } = await deskFetch<{ draft: DeskDraft }>('drafts', { method: 'POST', body: { digestId, storyIndex: story.index, stance, take } })
      setDraft(made); setX(made.xText); setLinkedin(made.linkedinText)
    } catch (error) { onError(error instanceof Error ? error.message : 'Could not write the draft') } finally { setBusy(false) }
  }
  return <section className="bp-draft" aria-label="Post drafts">
    <h3>Draft posts from this story</h3>
    <fieldset className="bp-stance"><legend>Your stance</legend>{STANCES.map((s) => <label key={s}><input type="radio" name="stance" checked={stance === s} onChange={() => setStance(s)} />{s[0].toUpperCase() + s.slice(1)}</label>)}</fieldset>
    <label className="field"><span>Your one-line take (required)</span><input name="take" value={take} onChange={(e) => setTake(e.target.value)} placeholder="What do you actually think about this?" /></label>
    <button className="primary-button" disabled={busy || !take.trim()} onClick={() => void make()}>{busy ? 'Writing drafts...' : 'Write drafts'}</button>
    {draft ? <div className="bp-drafts">
      {draft.warnings.length ? <p className="bp-warning" role="status">Check before posting: {draft.warnings.join(' ')}</p> : null}
      <label className="field"><span>X post · {x.length} of 269 characters</span><textarea name="x-post" rows={4} value={x} onChange={(e) => { setX(e.target.value); save({ xText: e.target.value }) }} /></label>
      <a className="primary-button" href={xIntentUrl(x)} target="_blank" rel="noreferrer" onClick={() => save({ status: 'opened-x' })}>Open X filled in</a>
      <label className="field"><span>LinkedIn post · {wordCount(linkedin)} words</span><textarea name="linkedin-post" rows={9} value={linkedin} onChange={(e) => { setLinkedin(e.target.value); save({ linkedinText: e.target.value }) }} /></label>
      <button className="secondary-button" onClick={() => { void navigator.clipboard?.writeText(linkedin).catch(() => {}); window.open(LINKEDIN_COMPOSE_URL, '_blank', 'noopener'); save({ status: 'copied-linkedin' }) }}>Copy and open LinkedIn</button>
      <PublishBlock draft={draft} x={x} linkedin={linkedin} onError={onError} />
    </div> : null}
  </section>
}

function ModelForm({ settings, onSave }: { settings: DeskSettings; onSave: (model: { baseUrl: string; model: string }) => void }) {
  const [model, setModel] = useState({ baseUrl: settings.model.baseUrl, model: settings.model.model })
  return <div className="bp-add-feed"><input aria-label="Model address" value={model.baseUrl} onChange={(e) => setModel({ ...model, baseUrl: e.target.value })} /><input aria-label="Model name" value={model.model} onChange={(e) => setModel({ ...model, model: e.target.value })} /><button className="secondary-button" onClick={() => onSave(model)}>Save model</button></div>
}

function PublishingSettings({ onDone }: { onDone: (message: string) => void }) {
  const [info, setInfo] = useState<DeskPublishing | null>(null)
  const [key, setKey] = useState('')
  const [times, setTimes] = useState('')
  const load = useCallback(async () => { const p = await deskFetch<DeskPublishing>('publishing'); setInfo(p); setTimes((typed) => typed || p.times.join(', ')) }, [])
  useEffect(() => { void load().catch(() => {}) }, [load])
  const run = async (work: () => Promise<unknown>, done: string) => { try { await work(); onDone(done); await load() } catch (e) { onDone(e instanceof Error ? e.message : 'Failed') } }
  if (!info) return null
  return <section><h3>Publishing with Buffer</h3>
    <p className="bp-none">Approved drafts are queued in Buffer for your X and LinkedIn channels. The key is kept in the macOS Keychain, not in this app's data. {info.keySaved ? 'A key is saved.' : 'No key saved yet.'}</p>
    <div className="bp-add-feed"><input type="password" aria-label="Buffer API key" autoComplete="off" placeholder="Paste a Buffer API key" value={key} onChange={(e) => setKey(e.target.value)} />
      <button className="secondary-button" disabled={!key.trim()} onClick={() => void run(async () => { await deskFetch('publishing/key', { method: 'PUT', body: { key } }); setKey('') }, 'Buffer key saved in the Keychain.')}>Save key</button>
      {info.keySaved ? <button className="text-button" onClick={() => void run(() => deskFetch('publishing/key', { method: 'DELETE' }), 'Buffer key removed.')}>Remove key</button> : null}</div>
    {info.keySaved ? <div className="bp-add-feed"><button className="secondary-button" onClick={() => void run(() => deskFetch('publishing/connect', { method: 'POST' }), 'Channels loaded from Buffer.')}>Find my channels</button>
      {(['x', 'linkedin'] as const).map((t) => <select key={t} aria-label={`${TARGET_LABELS[t]} channel`} value={info.channels[t] ?? ''} onChange={(e) => void run(() => deskFetch('publishing/settings', { method: 'PUT', body: { channels: { [t]: e.target.value } } }), `${TARGET_LABELS[t]} channel saved.`)}>
        <option value="">{TARGET_LABELS[t]} channel</option>{info.available.filter((c) => c.service === (t === 'x' ? 'twitter' : 'linkedin')).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>)}</div> : null}
    <div className="bp-add-feed"><input aria-label="Posting times" value={times} onChange={(e) => setTimes(e.target.value)} /><button className="secondary-button" onClick={() => void run(() => deskFetch('publishing/settings', { method: 'PUT', body: { times } }), 'Posting times saved.')}>Save times</button></div>
    <p className="bp-none">Weekdays at these times (24-hour, this Mac's time zone). Buffer Free holds {info.limit} queued posts per channel.</p>
  </section>
}

function SettingsTab({ status, onChange }: { status: DeskStatus | null; onChange: () => void }) {
  const [settings, setSettings] = useState<DeskSettings | null>(null)
  const [voice, setVoice] = useState('')
  const [message, setMessage] = useState('')
  const [feed, setFeed] = useState({ name: '', url: '', segment: 'News' })
  const load = useCallback(async () => { const s = await deskFetch<DeskSettings>('settings'); setSettings(s); setVoice(s.voiceSamples.join('\n\n')) }, [])
  useEffect(() => { void load().catch(() => setMessage('Settings could not load.')) }, [load])
  if (!settings) return <p className="bp-none">{message || 'Loading settings...'}</p>
  const sampleCount = voice.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean).length
  const run = async (work: () => Promise<unknown>, done: string) => { try { await work(); setMessage(done); await load(); onChange() } catch (e) { setMessage(e instanceof Error ? e.message : 'Failed') } }
  const bySource = new Map(status?.sources.map((s) => [s.sourceId, s]))
  return <div className="bp-settings">
    {message ? <p className="bp-warning" role="status">{message}</p> : null}
    <section><h3>Your voice</h3><p className="bp-none">Paste 5 to 10 of your past posts, separated by a blank line. Drafts imitate them. {sampleCount} saved.</p>
      <textarea name="voice-samples" rows={10} value={voice} onChange={(e) => setVoice(e.target.value)} />
      <button className="secondary-button" onClick={() => void run(() => deskFetch('settings', { method: 'PUT', body: { voiceSamples: voice.split(/\n\s*\n/) } }), 'Voice samples saved.')}>Save voice samples</button></section>
    <PublishingSettings onDone={setMessage} />
    <section><h3>Runs at login</h3>
      <label className="permission"><input type="checkbox" name="agent-site" checked={settings.agents.site} onChange={(e) => void run(() => deskFetch('agents', { method: 'POST', body: { ...settings.agents, site: e.target.checked } }), e.target.checked ? 'The site will start at login.' : 'The site will not start at login.')} /><span><strong>Site at login</strong><small>Serves this page on localhost and collects feeds every 15 minutes.</small></span></label>
      <label className="permission"><input type="checkbox" name="agent-schedule" checked={settings.agents.schedule} onChange={(e) => void run(() => deskFetch('agents', { method: 'POST', body: { ...settings.agents, schedule: e.target.checked } }), e.target.checked ? 'Digests will run at 6 AM, noon and 6 PM.' : 'Scheduled digests are off.')} /><span><strong>Digests at 6 AM, noon and 6 PM</strong><small>Runs the model on the latest headlines. Logs are in your Logs folder, northstar-brief.</small></span></label>
      <button className="secondary-button" onClick={() => void run(() => deskFetch('quit', { method: 'POST' }), 'The site is stopping.')}>Stop the site now</button></section>
    <section><h3>Model</h3><p className="bp-none">{settings.model.model} at {settings.model.baseUrl}. Any OpenAI-compatible endpoint works.</p>
      <ModelForm settings={settings} onSave={(model) => void run(() => deskFetch('settings', { method: 'PUT', body: { model } }), 'Model saved.')} /></section>
    <section><h3>Feeds ({settings.feeds.length})</h3>
      <ul className="bp-feeds">{settings.feeds.map((f) => { const s = bySource.get(f.id); return <li key={f.id}><div><strong>{f.name}</strong><small>{f.segment}</small></div><span className={s?.lastError ? 'bp-bad' : 'bp-ok'}>{s ? (s.lastError ? `Error: ${s.lastError}` : `OK ${s.lastSuccessAt ? time(s.lastSuccessAt) : ''}`) : 'Not polled yet'}</span><button className="text-button" aria-label={`Remove ${f.name}`} onClick={() => void run(() => deskFetch(`feeds/${encodeURIComponent(f.id)}`, { method: 'DELETE' }), `${f.name} removed.`)}>Remove</button></li> })}</ul>
      <div className="bp-add-feed"><input aria-label="Feed name" placeholder="Name" value={feed.name} onChange={(e) => setFeed({ ...feed, name: e.target.value })} /><input aria-label="Feed address" placeholder="https://..." value={feed.url} onChange={(e) => setFeed({ ...feed, url: e.target.value })} /><select aria-label="Feed segment" value={feed.segment} onChange={(e) => setFeed({ ...feed, segment: e.target.value })}>{SEGMENT_TABS.map((s) => <option key={s}>{s}</option>)}</select><button className="secondary-button" onClick={() => void run(() => deskFetch('feeds', { method: 'POST', body: feed }), 'Feed added.')}>Add feed</button></div></section>
  </div>
}

export default function BigPicture() {
  const [tab, setTab] = useState<Tab>(() => routeFromHash(window.location.hash))
  useEffect(() => { const onHash = () => { setTab(routeFromHash(window.location.hash)); setStoryIndex(0) }; window.addEventListener('hashchange', onHash); return () => window.removeEventListener('hashchange', onHash) }, [])
  const [digests, setDigests] = useState<DeskDigest[]>([])
  const [recaps, setRecaps] = useState<{ weekly: boolean; recaps: DeskRecap[] }>({ weekly: false, recaps: [] })
  const [status, setStatus] = useState<DeskStatus | null>(null)
  const [dates, setDates] = useState<string[]>([])
  const [date, setDate] = useState('')
  const [storyIndex, setStoryIndex] = useState(0)
  const [error, setError] = useState('')
  const [offline, setOffline] = useState(false)
  const [speaking, setSpeaking] = useState(false)

  const load = useCallback(async (forDate: string) => {
    try {
      const [d, r, s, dt] = await Promise.all([
        deskFetch<{ digests: DeskDigest[] }>(`digests${forDate ? `?date=${forDate}` : ''}`), deskFetch<{ weekly: boolean; recaps: DeskRecap[] }>('recaps'), deskFetch<DeskStatus>('status'), deskFetch<{ dates: string[] }>('dates'),
      ])
      setDigests(d.digests); setRecaps(r); setStatus(s); setDates(dt.dates); setOffline(false)
    } catch { setOffline(true) }
  }, [])
  useEffect(() => { void load(date) }, [load, date])
  const running = !!status?.job.running
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void load(date), 3000)
    // One last load when the job ends, so the finished digests appear without further polling.
    return () => { clearInterval(timer); void load(date) }
  }, [running, load, date])
  useEffect(() => () => { window.speechSynthesis?.cancel() }, [])

  const refresh = async (segment?: string) => {
    setError('')
    try { await deskFetch('refresh', { method: 'POST', body: segment ? { segment } : {} }); await load(date) } catch (e) { setError(e instanceof Error ? e.message : 'Refresh failed') }
  }

  const digest = tab.kind === 'segment' ? digests.find((d) => d.segment === tab.name) : undefined
  const recap = tab.kind === 'recap' ? recaps.recaps.find((r) => r.name === tab.name) : undefined
  const stories: DeskStory[] = digest ? digest.stories.map((s) => ({ ...s, digestId: digest.id })) : recap ? recap.stories : []
  const story = stories[Math.min(storyIndex, Math.max(stories.length - 1, 0))]
  const bigPicture = digest?.bigPicture ?? (recap ? `${tab.name} ${recaps.weekly ? 'seven-day' : 'daily'} recap: the top ${stories.length} stories.` : '')
  const listen = () => {
    if (!window.speechSynthesis) return
    if (speaking) { window.speechSynthesis.cancel(); setSpeaking(false); return }
    const utterance = new SpeechSynthesisUtterance(bigPicture)
    utterance.onend = utterance.onerror = () => setSpeaking(false)
    window.speechSynthesis.speak(utterance); setSpeaking(true)
  }
  const job = status?.job

  return <main id="top" className="bp-page">
    <header className="bp-top"><div><p className="eyebrow">Local digest · {status?.model ?? 'model offline'}</p><h1>Big picture</h1><p className="bp-intro">Who the players are, where the money goes, and what each story means for a common worker and for the wealthy.</p></div>
      <div className="bp-actions">{dates.length ? <label className="field bp-date"><span>Past digests</span><select name="past-date" value={date} onChange={(e) => setDate(e.target.value)}><option value="">Latest</option>{dates.map((d) => <option key={d}>{d}</option>)}</select></label> : null}
        <button className="refresh-button" onClick={() => void refresh()} disabled={!!job?.running || offline}>{job?.running ? job.step : 'Refresh'}</button></div></header>
    {offline ? <p className="bp-warning" role="alert">The desk server is not running. It starts at login once Site at login is on in Settings.</p> : null}
    {error ? <p className="bp-warning" role="alert">{error}</p> : null}
    {job?.errors.length ? <p className="bp-warning" role="status">{job.errors.join(' · ')}</p> : null}
    {status?.site?.error ? <p className="bp-warning" role="status">{status.site.error}</p> : null}
    <nav className="bp-tabs" aria-label="Topics and recaps">
      <div role="group" aria-label="Topics">{TOPICS.map((t) => { const here = tab.kind === 'segment' && tab.name === t.segment; return <a key={t.slug} className={`chip${here ? ' active' : ''}`} aria-current={here ? 'page' : undefined} href={hrefOf({ kind: 'segment', name: t.segment })}>{t.label}</a> })}</div>
      <div role="group" aria-label="Recaps and tools">{RECAP_TABS.map((r) => { const here = tab.kind === 'recap' && tab.name === r; return <a key={r} className={`chip${here ? ' active' : ''}`} aria-current={here ? 'page' : undefined} href={hrefOf({ kind: 'recap', name: r })}>{r} recap</a> })}<a className={`chip${tab.kind === 'connections' ? ' active' : ''}`} aria-current={tab.kind === 'connections' ? 'page' : undefined} href={hrefOf({ kind: 'connections', name: '' })}>How topics connect</a><a className={`chip${tab.kind === 'settings' ? ' active' : ''}`} aria-current={tab.kind === 'settings' ? 'page' : undefined} href={hrefOf({ kind: 'settings', name: '' })}>Settings</a></div>
    </nav>
    {tab.kind === 'settings' ? <SettingsTab status={status} onChange={() => void load(date)} /> : tab.kind === 'connections' ? <ConnectionsPage date={date} version={status?.job.finishedAt} /> : <>
      {digest || recap ? <div className="bp-line"><p>{bigPicture}</p><button className="secondary-button compact" onClick={listen}>{speaking ? 'Stop' : 'Listen'}</button>{digest ? <small>Updated {time(digest.generatedAt)}</small> : null}{tab.kind === 'segment' ? <button className="text-button" onClick={() => void refresh(tab.name)} disabled={!!job?.running}>Refresh this segment</button> : null}</div> : null}
      {tab.kind === 'segment' ? <Headlines segment={tab.name} date={date} version={status?.job.finishedAt} /> : null}
      {stories.length ? <div className="bp-body">
        <ol className="bp-list" aria-label="Stories">{stories.map((s, i) => <li key={`${s.digestId}-${s.index}`}><button className={i === storyIndex ? 'active' : ''} aria-current={i === storyIndex} onClick={() => setStoryIndex(i)}><span>{topicLabel(s.segment ?? tab.name)}</span>{s.title}</button></li>)}</ol>
        <div>{story ? <><StoryCard story={story} /><DraftPanel story={story} digestId={story.digestId!} onError={setError} /></> : null}</div>
      </div> : <p className="bp-none bp-empty">{offline ? '' : `No ${topicLabel(tab.name)} digest yet. Press Refresh to collect feeds and summarize them with ${status?.model ?? 'the local model'}.`}</p>}
    </>}
  </main>
}
