import { useCallback, useEffect, useState } from 'react'
import {
  deskFetch, formatAmount, groupPlayers, LINKEDIN_COMPOSE_URL, PLAYER_KIND_LABELS, RECAP_TABS, SEGMENT_TABS, STANCES, wordCount, xIntentUrl,
  TARGET_LABELS, type DeskDigest, type DeskDraft, type DeskPublishing, type DeskRecap, type DeskSettings, type DeskStatus, type DeskStory,
} from './desk-api'

type Tab = { kind: 'segment' | 'recap' | 'settings'; name: string }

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
  const [tab, setTab] = useState<Tab>({ kind: 'segment', name: 'News' })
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
  const select = (next: Tab) => { setTab(next); setStoryIndex(0) }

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
    <nav className="bp-tabs" aria-label="Segments and recaps">
      <div role="group" aria-label="Segments">{SEGMENT_TABS.map((s) => <button key={s} className={`chip${tab.kind === 'segment' && tab.name === s ? ' active' : ''}`} aria-pressed={tab.kind === 'segment' && tab.name === s} onClick={() => select({ kind: 'segment', name: s })}>{s}</button>)}</div>
      <div role="group" aria-label="Recaps">{RECAP_TABS.map((r) => <button key={r} className={`chip${tab.kind === 'recap' && tab.name === r ? ' active' : ''}`} aria-pressed={tab.kind === 'recap' && tab.name === r} onClick={() => select({ kind: 'recap', name: r })}>{r} recap</button>)}<button className={`chip${tab.kind === 'settings' ? ' active' : ''}`} aria-pressed={tab.kind === 'settings'} onClick={() => select({ kind: 'settings', name: 'Settings' })}>Settings</button></div>
    </nav>
    {tab.kind === 'settings' ? <SettingsTab status={status} onChange={() => void load(date)} /> : <>
      {digest || recap ? <div className="bp-line"><p>{bigPicture}</p><button className="secondary-button compact" onClick={listen}>{speaking ? 'Stop' : 'Listen'}</button>{digest ? <small>Updated {time(digest.generatedAt)}</small> : null}{tab.kind === 'segment' ? <button className="text-button" onClick={() => void refresh(tab.name)} disabled={!!job?.running}>Refresh this segment</button> : null}</div> : null}
      {stories.length ? <div className="bp-body">
        <ol className="bp-list" aria-label="Stories">{stories.map((s, i) => <li key={`${s.digestId}-${s.index}`}><button className={i === storyIndex ? 'active' : ''} aria-current={i === storyIndex} onClick={() => setStoryIndex(i)}><span>{s.segment ?? tab.name}</span>{s.title}</button></li>)}</ol>
        <div>{story ? <><StoryCard story={story} /><DraftPanel story={story} digestId={story.digestId!} onError={setError} /></> : null}</div>
      </div> : <p className="bp-none bp-empty">{offline ? '' : `No ${tab.name} digest yet. Press Refresh to collect feeds and summarize them with ${status?.model ?? 'the local model'}.`}</p>}
    </>}
  </main>
}
