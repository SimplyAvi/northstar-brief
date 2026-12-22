import { useCallback, useEffect, useState } from 'react'
import {
  deskFetch, formatAmount, groupPlayers, LINKEDIN_COMPOSE_URL, PLAYER_KIND_LABELS, RECAP_TABS, SEGMENT_TABS, STANCES, wordCount, xIntentUrl,
  type DeskDigest, type DeskDraft, type DeskRecap, type DeskSettings, type DeskStatus, type DeskStory,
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
      <p className="bp-none">Nothing posts by itself. You review and send each post.</p>
    </div> : null}
  </section>
}

function ModelForm({ settings, onSave }: { settings: DeskSettings; onSave: (model: { baseUrl: string; model: string }) => void }) {
  const [model, setModel] = useState({ baseUrl: settings.model.baseUrl, model: settings.model.model })
  return <div className="bp-add-feed"><input aria-label="Model address" value={model.baseUrl} onChange={(e) => setModel({ ...model, baseUrl: e.target.value })} /><input aria-label="Model name" value={model.model} onChange={(e) => setModel({ ...model, model: e.target.value })} /><button className="secondary-button" onClick={() => onSave(model)}>Save model</button></div>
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
    {offline ? <p className="bp-warning" role="alert">The desk server is not running. Turn on Site at login in Settings once it runs, or start it with npm run desk.</p> : null}
    {error ? <p className="bp-warning" role="alert">{error}</p> : null}
    {job?.errors.length ? <p className="bp-warning" role="status">{job.errors.join(' · ')}</p> : null}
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
