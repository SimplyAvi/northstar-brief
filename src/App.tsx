import { useEffect, useMemo, useRef, useState } from 'react'
import BigPicture from './BigPicture'
import { buildWatchlist, dayPlan, marketRows, morningSynopsis } from './data'
import { hasSourceName, publicSources, refreshConfiguredSources, sampleArticles, selectPublicSources, sourceConfigurationFingerprint } from './ingestion'
import { openSqliteBriefRepository, type BriefRepository, type SourceHealth, type StoredArticle } from './repository'
import {
  analysisStyles,
  briefingLengths,
  browserStorage,
  createSourceConfigurationId,
  fallbackAttemptStatus,
  loadPreferences,
  MONTHLY_BUDGET_MAX,
  MONTHLY_BUDGET_MIN,
  ONBOARDED_KEY,
  parseCommaList,
  PREFERENCES_KEY,
  readItem,
  refreshStatus,
  resolveInterests,
  toggleChoice,
  toggleTopicInterest,
  topics,
  updateCadences,
  voiceNames,
  writeItem,
  type Preferences,
  type WritableStorage,
} from './preferences'

const sources = ['Reuters', 'Financial Times', 'Hacker News', 'SEC EDGAR', 'arXiv', 'Fed releases']
const indicators = ['S&P 500', 'Nasdaq', '10Y Treasury', 'VIX', 'Oil', 'Gold', 'Bitcoin']
const policyCategories = ['AI regulation', 'Trade & tariffs', 'Interest-rate policy', 'Antitrust', 'Defense & space']

function resetSpeechSynthesis() {
  const synth = typeof window === 'undefined' ? undefined : window.speechSynthesis
  if (!synth) return
  synth.cancel()
  synth.resume()
}

const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function useDialogFocus<T extends HTMLElement>(trapFocus: boolean) {
  const ref = useRef<T>(null)
  useEffect(() => {
    const node = ref.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const restore = () => previous?.focus()
    const focusable = () => Array.from(node?.querySelectorAll<HTMLElement>(focusableSelector) ?? [])
    node?.focus()
    if (!trapFocus) return restore
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !node) return
      const items = focusable()
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (!first || !last) { event.preventDefault(); node.focus(); return }
      if (event.shiftKey && (active === first || active === node || !node.contains(active))) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && (active === last || !node.contains(active))) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown); restore() }
  }, [trapFocus])
  return ref
}

type IconName = 'spark' | 'volume' | 'stop' | 'refresh' | 'history' | 'settings' | 'search' | 'arrow' | 'calendar' | 'mail' | 'check'

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, string> = {
    spark: 'M12 2l1.85 6.15L20 10l-6.15 1.85L12 18l-1.85-6.15L4 10l6.15-1.85L12 2z',
    volume: 'M4 10v4h3l4 3V7L7 10H4zm10.5 2a3.5 3.5 0 0 0-2-3.15v6.3A3.5 3.5 0 0 0 14.5 12zm0-7.5v2.15a6 6 0 0 1 0 10.7v2.15a8 8 0 0 0 0-14.99z',
    stop: 'M6 6h12v12H6z',
    refresh: 'M19 8a7.7 7.7 0 0 0-13.1-2L4 8m0-4v4h4m-3 8a7.7 7.7 0 0 0 13.1 2L20 16m0 4v-4h-4',
    history: 'M4 12a8 8 0 1 0 2.35-5.65L4 8.7M4 4v4.7h4.7M12 7v5l3.25 2',
    settings: 'M12 8.5A3.5 3.5 0 1 0 12 15.5 3.5 3.5 0 0 0 12 8.5zm0-6.5 1.15 2.28 2.5.36.9 2.36 2.36.9.36 2.5L22 12l-2.28 1.15-.36 2.5-2.36.9-.9 2.36-2.5.36L12 22l-1.15-2.28-2.5-.36-.9-2.36-2.36-.9-.36-2.5L2 12l2.28-1.15.36-2.5 2.36-.9.9-2.36 2.5-.36L12 2z',
    search: 'm20 20-4.6-4.6m2.1-4.9a7 7 0 1 1-14 0 7 7 0 0 1 14 0z',
    arrow: 'm9 18 6-6-6-6',
    calendar: 'M6 3v3m12-3v3M4 8h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
    mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
    check: 'm5 12 4 4L19 6',
  }
  const solid = ['spark', 'volume', 'stop', 'settings'].includes(name)
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} fill={solid ? 'currentColor' : 'none'} stroke={solid ? 'none' : 'currentColor'} /></svg>
}

function SectionHeader({ eyebrow, title, action }: { eyebrow: string; title: string; action?: React.ReactNode }) {
  return <div className="section-header"><div><p className="eyebrow">{eyebrow}</p><h2>{title}</h2></div>{action}</div>
}

function Chip({ children, active, onClick }: { children: React.ReactNode; active?: boolean; onClick?: () => void }) {
  return <button type="button" className={`chip${active ? ' active' : ''}`} onClick={onClick} aria-pressed={active}>{children}</button>
}

function CommaListField({ label, name, placeholder, value, onChange }: { label: string; name: string; placeholder?: string; value: string[]; onChange: (values: string[]) => void }) {
  const canonical = value.join(', ')
  const inputRef = useRef<HTMLInputElement>(null)
  const [text, setText] = useState(canonical)
  useEffect(() => {
    if (document.activeElement === inputRef.current) return
    setText((current) => (parseCommaList(current).join(', ') === canonical ? current : canonical))
  }, [canonical])
  return <label className="field">
    <span>{label}</span>
    <input ref={inputRef} name={name} value={text} placeholder={placeholder} onChange={(event) => { setText(event.target.value); onChange(parseCommaList(event.target.value)) }} onBlur={() => setText(canonical)} />
  </label>
}

function configuredSources(selectedNames: string[], blockedNames: string[] = [], lowPriorityNames: string[] = []) {
  return selectPublicSources(selectedNames, blockedNames, lowPriorityNames)
}

export type SourcePreferences = Pick<Preferences, 'sources' | 'blockedSources' | 'lowPrioritySources'> & Partial<Pick<Preferences, 'sourceConfigurationId'>>

function configuredSourceIds(preferences: SourcePreferences): string[] {
  return configuredSources(preferences.sources, preferences.blockedSources, preferences.lowPrioritySources).map((source) => source.id)
}

export function sourcePreferencesFingerprint(preferences: SourcePreferences): string {
  return sourceConfigurationFingerprint(preferences.sources, preferences.blockedSources, preferences.lowPrioritySources, preferences.sourceConfigurationId)
}

export function eligibleSourceConfigurationChanged(previous: SourcePreferences, next: SourcePreferences): boolean {
  return sourceConfigurationFingerprint(previous.sources, previous.blockedSources, previous.lowPrioritySources) !== sourceConfigurationFingerprint(next.sources, next.blockedSources, next.lowPrioritySources)
}

export function reselectedPublicSourceIds(previous: SourcePreferences, next: SourcePreferences): string[] {
  const previousIds = new Set(configuredSourceIds(previous))
  return configuredSourceIds(next).filter((sourceId) => !previousIds.has(sourceId))
}

export function pendingSourceIdsAfterSave(previous: SourcePreferences, next: SourcePreferences): string[] {
  return eligibleSourceConfigurationChanged(previous, next) ? configuredSourceIds(next) : []
}

function sourceStateLabel(state: SourceHealth['state']): string {
  if (state === 'fallback') return 'Sample fallback'
  if (state === 'live') return 'Live'
  if (state === 'unavailable') return 'Refresh pending'
  return 'Local sample'
}

function sourceHealthDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return 'an unknown time'
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date)
}

export function sourceHealthDetail(health: SourceHealth): string {
  if (health.state !== 'fallback') return health.detail
  const marker = health.detail.indexOf('Local demo samples remain available')
  const sourceDetail = (marker >= 0 ? health.detail.slice(0, marker) : health.detail).trim()
  const historyDetail = health.retainedArticleCount > 0
    ? 'Local demo samples remain available and saved live history was kept.'
    : 'Local demo samples remain available; no saved live history is currently retained for this source.'
  return `${sourceDetail}${sourceDetail ? ' ' : ''}${historyDetail}`
}

export function resetSourceHealthToPending(health: SourceHealth[], sourceIds: string[], configurationFingerprint: string): SourceHealth[] {
  const reselected = new Set(sourceIds)
  return health.map((entry) => {
    if (!reselected.has(entry.sourceId)) return entry
    if (entry.state === 'unavailable') {
      return entry.configurationFingerprint === configurationFingerprint && entry.lastLiveAt === null && entry.retainedArticleCount === 0
        ? entry
        : { ...entry, lastLiveAt: null, retainedArticleCount: 0, configurationFingerprint }
    }
    return {
      ...entry,
      state: 'unavailable',
      detail: `Refresh pending. Historical last-known status: ${sourceStateLabel(entry.state)}, checked ${sourceHealthDate(entry.checkedAt)}.`,
      articleCount: 0,
      lastLiveAt: null,
      retainedArticleCount: 0,
      configurationFingerprint,
    }
  })
}

export function sourceHealthForConfiguration(health: SourceHealth[], configurationFingerprint: string): SourceHealth[] {
  const staleSourceIds = health.filter((entry) => entry.configurationFingerprint !== configurationFingerprint).map((entry) => entry.sourceId)
  return resetSourceHealthToPending(health, staleSourceIds, configurationFingerprint)
}

async function applySourceHealthReset(repository: BriefRepository, sourceIds: string[], configurationFingerprint: string): Promise<{ health: SourceHealth[]; persisted: boolean }> {
  const previous = repository.listSourceHealth()
  const health = resetSourceHealthToPending(previous, sourceIds, configurationFingerprint)
  const changed = health.filter((entry, index) => entry !== previous[index])
  for (const entry of changed) repository.saveSourceHealth(entry)
  return { health, persisted: await repository.persist() }
}

export async function persistProfileChange(
  storage: WritableStorage | undefined,
  repository: BriefRepository | null,
  previous: Preferences,
  next: Preferences,
  onPersisted: () => void = () => {},
): Promise<
  | { saved: false }
  | { saved: true; reset: { health: SourceHealth[]; persisted: boolean } | null; pendingReset: { sourceIds: string[]; configurationFingerprint: string } | null }
> {
  if (!writeItem(storage, PREFERENCES_KEY, JSON.stringify(next))) return { saved: false }
  writeItem(storage, ONBOARDED_KEY, 'true')
  onPersisted()
  const sourceIds = pendingSourceIdsAfterSave(previous, next)
  const configurationFingerprint = sourcePreferencesFingerprint(next)
  if (!repository) {
    return { saved: true, reset: null, pendingReset: sourceIds.length ? { sourceIds, configurationFingerprint } : null }
  }
  return { saved: true, reset: await applySourceHealthReset(repository, sourceIds, configurationFingerprint), pendingReset: null }
}

function selectedHealth(selectedNames: string[], blockedNames: string[], lowPriorityNames: string[], health: SourceHealth[]): SourceHealth[] {
  const selectedIds = new Set(configuredSources(selectedNames, blockedNames, lowPriorityNames).map((source) => source.id))
  return health.filter((entry) => selectedIds.has(entry.sourceId))
}

function latestDate(values: Array<string | null>): Date | null {
  const timestamps = values.map((value) => value ? new Date(value) : null).filter((value): value is Date => Boolean(value && !Number.isNaN(value.valueOf())))
  return timestamps.length ? new Date(Math.max(...timestamps.map((value) => value.valueOf()))) : null
}

export function SourceHealthList({ selectedSources, blockedSources = [], lowPrioritySources = [], health }: { selectedSources: string[]; blockedSources?: string[]; lowPrioritySources?: string[]; health: SourceHealth[] }) {
  const configured = configuredSources(selectedSources, blockedSources, lowPrioritySources)
  const savedOnly = selectedSources.filter((name) => !publicSources.some((source) => hasSourceName([name], source.name)))
  const excluded = publicSources.filter((source) => hasSourceName(selectedSources, source.name) && hasSourceName(blockedSources, source.name))
  const byId = new Map(health.map((entry) => [entry.sourceId, entry]))
  if (!selectedSources.length) return <p className="source-health-note">No public sources are selected. Refresh keeps your saved sample content available.</p>
  return <>
    {configured.length ? <div className="source-health-list">{configured.map((source) => {
      const entry = byId.get(source.id)
      const state = entry?.state ?? 'unavailable'
      const detail = entry ? sourceHealthDetail(entry) : 'Not refreshed yet. Local sample content remains available.'
      return <div className="source-health-row" key={source.id}><div><strong>{source.name}{hasSourceName(lowPrioritySources, source.name) ? <span className="priority-label">Lower priority</span> : null}</strong><small>{detail}</small></div><span className={`source-state ${state}`}>{entry ? sourceStateLabel(state) : 'Not refreshed'}</span></div>
    })}</div> : <p className="source-health-note">{excluded.length ? 'No selected public adapter is currently eligible for refresh.' : 'None of your selected source preferences has a public adapter yet.'} Local demo samples remain available.</p>}
    {excluded.length ? <p className="source-health-note saved-only">Excluded from public refresh: {excluded.map((source) => source.name).join(', ')}.</p> : null}
    {savedOnly.length ? <p className="source-health-note saved-only">Saved preference only - no public adapter yet: {savedOnly.join(', ')}.</p> : null}
  </>
}

export function DraftSourceHealthList({ saved, draft, health }: { saved: SourcePreferences; draft: SourcePreferences; health: SourceHealth[] }) {
  const previewHealth = resetSourceHealthToPending(health, pendingSourceIdsAfterSave(saved, draft), sourcePreferencesFingerprint(draft))
  return <SourceHealthList selectedSources={draft.sources} blockedSources={draft.blockedSources} lowPrioritySources={draft.lowPrioritySources} health={previewHealth} />
}

export function PreferencesPanel({ saved, draft, setDraft, onSave, onClose, sourceHealth, saving, saveError }: { saved: Preferences; draft: Preferences; setDraft: (preferences: Preferences) => void; onSave: () => Promise<void>; onClose: () => void; sourceHealth: SourceHealth[]; saving: boolean; saveError: string }) {
  const panelRef = useDialogFocus<HTMLDivElement>(true)
  const update = <K extends keyof Preferences>(key: K, value: Preferences[K]) => setDraft({ ...draft, [key]: value })
  const toggle = (key: 'sources' | 'indicators' | 'policyCategories', value: string) => update(key, toggleChoice(draft[key], value))
  const activeInterests = new Set(resolveInterests(draft.interests, draft.customInterests))
  return <div className="preferences-panel" ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="preferences-title" aria-busy={saving}>
    <div className="panel-top"><div><p className="eyebrow">Local profile</p><h2 id="preferences-title">Tune your briefing</h2><p>Public sources are optional. Refresh stores usable results locally and keeps sample context when a source is unavailable.</p></div><button className="icon-button" onClick={onClose} disabled={saving} aria-label="Close preferences and keep local edits">×</button></div>
    {saving ? <p className="source-health-note" role="status" aria-live="polite">Saving your local profile. Editing and closing are temporarily unavailable.</p> : null}
    {saveError ? <p className="source-health-note" role="alert">{saveError}</p> : null}
    <div className="preferences-scroll">
      <fieldset disabled={saving}><legend>What should Northstar track?</legend><div className="chip-list">{topics.map((topic) => <Chip key={topic} active={activeInterests.has(topic)} onClick={() => setDraft({ ...draft, ...toggleTopicInterest(draft, topic) })}>{topic}</Chip>)}</div><CommaListField label="Custom interests" name="custom-interests" placeholder="Space, retail, climate..." value={draft.customInterests} onChange={(values) => update('customInterests', values)} /></fieldset>
      <fieldset disabled={saving}><legend>Sources</legend><p className="source-health-note">Hacker News and arXiv have public adapters today. Blocked sources are excluded from refresh; lower-priority sources remain eligible and run after standard sources.</p><div className="chip-list">{sources.map((source) => <Chip key={source} active={draft.sources.includes(source)} onClick={() => toggle('sources', source)}>{source}</Chip>)}</div><DraftSourceHealthList saved={saved} draft={draft} health={sourceHealth} /><CommaListField label="Blocked sources" name="blocked-sources" placeholder="Add sources to exclude" value={draft.blockedSources} onChange={(values) => update('blockedSources', values)} /><CommaListField label="Lower-priority sources" name="low-priority-sources" placeholder="Add sources to refresh later" value={draft.lowPrioritySources} onChange={(values) => update('lowPrioritySources', values)} /></fieldset>
      <fieldset disabled={saving}><legend>Markets & policy</legend><CommaListField label="Companies and tickers" name="tickers" value={draft.tickers} onChange={(values) => update('tickers', values)} /><div className="minor-label">Market indicators</div><div className="chip-list">{indicators.map((indicator) => <Chip key={indicator} active={draft.indicators.includes(indicator)} onClick={() => toggle('indicators', indicator)}>{indicator}</Chip>)}</div><div className="minor-label">Government & policy categories</div><div className="chip-list">{policyCategories.map((category) => <Chip key={category} active={draft.policyCategories.includes(category)} onClick={() => toggle('policyCategories', category)}>{category}</Chip>)}</div></fieldset>
      <fieldset disabled={saving}><legend>How should your brief feel?</legend><div className="split-fields"><label className="field"><span>Analysis style</span><select name="analysis-style" value={draft.analysisStyle} onChange={(e) => update('analysisStyle', e.target.value as Preferences['analysisStyle'])}>{analysisStyles.map((style) => <option key={style}>{style}</option>)}</select></label><label className="field"><span>Briefing length</span><select name="briefing-length" value={draft.briefingLength} onChange={(e) => update('briefingLength', e.target.value as Preferences['briefingLength'])}>{briefingLengths.map((length) => <option key={length}>{length}</option>)}</select></label></div><div className="split-fields"><label className="field"><span>Voice</span><select name="voice" value={draft.voiceName} onChange={(e) => update('voiceName', e.target.value as Preferences['voiceName'])}>{voiceNames.map((voice) => <option key={voice}>{voice}</option>)}</select></label><label className="field"><span>Update cadence</span><select name="update-cadence" value={draft.updateCadence} onChange={(e) => update('updateCadence', e.target.value as Preferences['updateCadence'])}>{updateCadences.map((cadence) => <option key={cadence}>{cadence}</option>)}</select></label></div><label className="field budget"><span>Monthly model budget target <strong>${draft.monthlyBudget.toFixed(0)}</strong></span><input name="monthly-budget" type="range" min={MONTHLY_BUDGET_MIN} max={MONTHLY_BUDGET_MAX} step="1" value={draft.monthlyBudget} onChange={(e) => update('monthlyBudget', Number(e.target.value))} /></label></fieldset>
      <fieldset disabled={saving}><legend>Private integrations</legend><label className="permission"><input name="calendar-allowed" type="checkbox" checked={draft.calendarAllowed} onChange={(e) => update('calendarAllowed', e.target.checked)} /><Icon name="calendar" /><span><strong>Calendar access</strong><small>Prototype only - no calendar is connected.</small></span></label><label className="permission"><input name="email-allowed" type="checkbox" checked={draft.emailAllowed} onChange={(e) => update('emailAllowed', e.target.checked)} /><Icon name="mail" /><span><strong>Email access</strong><small>Prototype only - no email is connected.</small></span></label></fieldset>
    </div>
    <div className="panel-actions"><button className="secondary-button" onClick={onClose} disabled={saving}>Keep editing later</button><button className="primary-button" onClick={onSave} disabled={saving}><Icon name="check" />{saving ? 'Saving local profile...' : 'Save local profile'}</button></div>
  </div>
}

function HistoryDrawer({ items, query, onClose, onRead }: { items: StoredArticle[]; query: string; onClose: () => void; onRead: (title: string) => void }) {
  const drawerRef = useDialogFocus<HTMLElement>(false)
  return <aside className="history-drawer" ref={drawerRef} tabIndex={-1} role="dialog" aria-labelledby="history-title">
    <div className="panel-top"><div><p className="eyebrow">Archive</p><h2 id="history-title">Briefing history</h2></div><button className="icon-button" onClick={onClose} aria-label="Close history">×</button></div>
    <p className="drawer-note">Stored locally in this browser. Live articles keep their source label; sample cards never include a fabricated external link.</p>
    <div className="history-list">{items.length ? items.map((item) => <button className="history-item" onClick={() => onRead(`${item.title}. ${item.summary}`)} key={item.id}><span>{new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(item.publishedAt))} · {item.origin === 'live' ? item.sourceName : 'Local sample'}</span><strong>{item.title}</strong><small>{item.category} · {item.origin === 'live' ? 'Stored source article' : 'No external link'}</small></button>) : <p className="empty">No local history matches “{query}”.</p>}</div>
  </aside>
}

export function SourceSummary({ selectedSources, blockedSources = [], lowPrioritySources = [], health, onOpen }: { selectedSources: string[]; blockedSources?: string[]; lowPrioritySources?: string[]; health: SourceHealth[]; onOpen: () => void }) {
  const configured = configuredSources(selectedSources, blockedSources, lowPrioritySources)
  const byId = new Map(health.map((entry) => [entry.sourceId, entry]))
  const current = configured.map((source) => ({ source, health: byId.get(source.id) }))
  const fallbacks = current.filter((entry) => entry.health?.state === 'fallback')
  const copy = current.length
    ? `Selected public sources - ${current.map(({ source, health: entry }) => `${source.name}${hasSourceName(lowPrioritySources, source.name) ? ' (lower priority)' : ''}: ${entry ? sourceStateLabel(entry.state) : 'Not refreshed'}`).join(' · ')}${fallbacks.length ? '. Local demo samples remain available.' : ''}`
    : 'No selected source is eligible for public refresh. Local demo samples are ready.'
  return <div className={`source-summary${fallbacks.length ? ' has-fallback' : ''}`} role="status"><span className="status-signal" /><span className="source-summary-copy">{copy}</span><button onClick={onOpen}>View source status <Icon name="arrow" size={14} /></button></div>
}

export interface ScopedRefreshFeedback {
  generation: number
  configurationFingerprint: string
  kind: 'refresh-result' | 'repository-readiness' | 'repository-unavailable'
  text: string
}

export interface RefreshContext {
  generation: number
  configurationFingerprint: string
  feedback: ScopedRefreshFeedback | null
}

export function refreshContextAfterSourceSave(context: RefreshContext, previous: SourcePreferences, next: SourcePreferences): RefreshContext {
  if (!eligibleSourceConfigurationChanged(previous, next)) return context
  return { generation: context.generation + 1, configurationFingerprint: sourcePreferencesFingerprint(next), feedback: null }
}

export function refreshContextAfterRepositoryReady(context: RefreshContext): RefreshContext {
  if (context.feedback?.kind !== 'repository-readiness') return context
  return { ...context, feedback: null }
}

export function refreshContextWithFeedback(context: RefreshContext, generation: number, configurationFingerprint: string, text: string, kind: ScopedRefreshFeedback['kind'] = 'refresh-result'): RefreshContext {
  if (generation !== context.generation || configurationFingerprint !== context.configurationFingerprint) return context
  return { ...context, feedback: { generation, configurationFingerprint, kind, text } }
}

export function visibleRefreshFeedback(feedback: ScopedRefreshFeedback | null, currentGeneration: number, configurationFingerprint: string): string {
  return feedback?.generation === currentGeneration && feedback.configurationFingerprint === configurationFingerprint ? feedback.text : ''
}

export type RepositoryState = 'loading' | 'ready' | 'unavailable'

export const REPOSITORY_UNAVAILABLE_MESSAGE = 'Your local database could not start. Refresh is unavailable, but local sample content remains available.'

export function refreshContextAfterRepositoryUnavailable(context: RefreshContext): RefreshContext {
  return {
    ...context,
    feedback: {
      generation: context.generation,
      configurationFingerprint: context.configurationFingerprint,
      kind: 'repository-unavailable',
      text: REPOSITORY_UNAVAILABLE_MESSAGE,
    },
  }
}

export function repositoryStatusMessage(state: RepositoryState, storageBlocked: boolean): string {
  if (state === 'unavailable') return REPOSITORY_UNAVAILABLE_MESSAGE
  if (storageBlocked) return 'Local database persistence is unavailable · refreshed articles and source status apply to this session only.'
  return ''
}

export function refreshResultMessage(health: SourceHealth[]): string {
  const live = health.filter((entry) => entry.state === 'live')
  const liveNames = live.map((entry) => entry.sourceName)
  const retainedLiveNames = live.filter((entry) => entry.retainedArticleCount > 0).map((entry) => entry.sourceName)
  const unretainedLiveNames = live.filter((entry) => entry.retainedArticleCount === 0).map((entry) => entry.sourceName)
  const fallback = health.filter((entry) => entry.state === 'fallback')
  const fallbackNames = fallback.map((entry) => entry.sourceName)
  const historyNames = fallback.filter((entry) => entry.retainedArticleCount > 0).map((entry) => entry.sourceName)
  const sampleOnlyNames = fallback.filter((entry) => entry.retainedArticleCount === 0).map((entry) => entry.sourceName)
  if (!health.length) return 'No selected source is eligible for public refresh. Your local demo samples and saved history are unchanged.'
  const parts = liveNames.length
    ? [`Live: ${liveNames.join(', ')}.`]
    : []
  if (fallbackNames.length) parts.push(`Sample fallback: ${fallbackNames.join(', ')}.`)
  if (historyNames.length) parts.push(`Saved live history remains available for ${historyNames.join(', ')}.`)
  if (sampleOnlyNames.length) parts.push(`No saved live history is currently retained for ${sampleOnlyNames.join(', ')}; local demo samples remain available.`)
  if (retainedLiveNames.length) {
    parts.push(retainedLiveNames.length === liveNames.length
      ? 'Articles were refreshed in local history.'
      : `Articles were refreshed in local history for ${retainedLiveNames.join(', ')}.`)
  }
  if (unretainedLiveNames.length) parts.push(`Reached ${unretainedLiveNames.join(', ')} successfully. Zero items were retained under current settings or retention, so ${unretainedLiveNames.join(', ')} contributed no newly retained items.`)
  return parts.join(' ')
}

export function initializeRepositoryOnce(reference: { current: Promise<BriefRepository> | null }, initialize: () => Promise<BriefRepository>): Promise<BriefRepository> {
  reference.current ??= initialize()
  return reference.current
}

export default function App() {
  const [hash, setHash] = useState(() => (typeof window === 'undefined' ? '' : window.location.hash))
  const [view, setView] = useState(() => (typeof window !== 'undefined' && window.location.hash.startsWith('#/big-picture') ? 'big-picture' : 'brief'))
  useEffect(() => {
    const onHash = () => setHash(window.location.hash)
    const onHashView = () => setView(window.location.hash.startsWith('#/big-picture') ? 'big-picture' : 'brief')
    window.addEventListener('hashchange', onHash)
    window.addEventListener('hashchange', onHashView)
    return () => { window.removeEventListener('hashchange', onHash); window.removeEventListener('hashchange', onHashView) }
  }, [])
  const storage = useMemo(browserStorage, [])
  const [preferences, setPreferences] = useState<Preferences>(() => loadPreferences(storage))
  const [draft, setDraft] = useState(preferences)
  const [showPreferences, setShowPreferences] = useState(() => typeof window !== 'undefined' && !window.location.hash.startsWith('#/big-picture') && !readItem(storage, ONBOARDED_KEY))
  const [profileStorageBlocked, setProfileStorageBlocked] = useState(false)
  const [savingPreferences, setSavingPreferences] = useState(false)
  const [repositoryStorageBlocked, setRepositoryStorageBlocked] = useState(false)
  const [repositoryRecoveryNotice, setRepositoryRecoveryNotice] = useState('')
  const [repositoryPersistenceNotice, setRepositoryPersistenceNotice] = useState('')
  const [repositoryState, setRepositoryState] = useState<RepositoryState>('loading')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [articles, setArticles] = useState<StoredArticle[]>(sampleArticles)
  const [sourceHealth, setSourceHealth] = useState<SourceHealth[]>([])
  const [refreshContext, setRefreshContext] = useState<RefreshContext>(() => ({ generation: 0, configurationFingerprint: sourcePreferencesFingerprint(preferences), feedback: null }))
  const [speechState, setSpeechState] = useState<'idle' | 'speaking' | 'paused' | 'unsupported'>('idle')
  const searchRef = useRef<HTMLInputElement>(null)
  const activeUtterance = useRef<SpeechSynthesisUtterance | null>(null)
  const repositoryRef = useRef<BriefRepository | null>(null)
  const repositoryInitialization = useRef<Promise<BriefRepository> | null>(null)
  const preferencesSaveInFlight = useRef(false)
  const pendingSourceHealthReset = useRef<{ sourceIds: string[]; configurationFingerprint: string } | null>(null)
  const activeRefreshController = useRef<AbortController | null>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); if (!showPreferences) searchRef.current?.focus() }
      if (event.key === 'Escape') { setHistoryOpen(false); if (!preferencesSaveInFlight.current) setShowPreferences(false) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showPreferences])

  useEffect(() => resetSpeechSynthesis, [])

  useEffect(() => {
    let active = true
    void initializeRepositoryOnce(repositoryInitialization, () => openSqliteBriefRepository(storage)).then(async (repository) => {
      if (!active) return
      repositoryRef.current = repository
      if (!repository.countArticles()) {
        repository.saveArticles(sampleArticles)
      }
      const pendingReset = pendingSourceHealthReset.current
      const reset = await applySourceHealthReset(repository, pendingReset?.sourceIds ?? [], pendingReset?.configurationFingerprint ?? sourcePreferencesFingerprint(preferences))
      if (!active) return
      pendingSourceHealthReset.current = null
      setRepositoryStorageBlocked(!reset.persisted && !repository.persistenceNotice)
      setRepositoryRecoveryNotice(repository.recoveryNotice ?? '')
      setRepositoryPersistenceNotice(repository.persistenceNotice ?? '')
      setRepositoryState('ready')
      setArticles(repository.listArticles())
      setSourceHealth(reset.health)
      setRefreshContext(refreshContextAfterRepositoryReady)
    }).catch(() => {
      if (!active) return
      setRepositoryRecoveryNotice('')
      setRepositoryPersistenceNotice('')
      setRepositoryState('unavailable')
      setRefreshContext(refreshContextAfterRepositoryUnavailable)
    })
    return () => { active = false; activeRefreshController.current?.abort() }
  }, [storage])

  const speak = (text: string) => {
    if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) { setSpeechState('unsupported'); return }
    resetSpeechSynthesis()
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.rate = 0.94
    const preference = preferences.voiceName.toLowerCase()
    const voice = window.speechSynthesis.getVoices().find((candidate) => preference !== 'system default' && candidate.name.toLowerCase().includes(preference.split(' ')[0]))
    if (voice) utterance.voice = voice
    const finish = () => { if (activeUtterance.current !== utterance) return; activeUtterance.current = null; setSpeechState('idle') }
    utterance.onend = finish
    utterance.onerror = finish
    activeUtterance.current = utterance
    window.speechSynthesis.speak(utterance)
    setSpeechState('speaking')
  }
  const stopSpeech = () => { activeUtterance.current = null; resetSpeechSynthesis(); setSpeechState('idle') }
  const togglePause = () => {
    if (!window.speechSynthesis) return
    if (speechState === 'speaking') { window.speechSynthesis.pause(); setSpeechState('paused') }
    else if (speechState === 'paused') { window.speechSynthesis.resume(); setSpeechState('speaking') }
  }
  const refresh = async () => {
    const repository = repositoryRef.current
    const generation = refreshContext.generation
    const configurationFingerprint = refreshContext.configurationFingerprint
    const reportRefresh = (text: string, kind?: ScopedRefreshFeedback['kind']) => setRefreshContext((context) => refreshContextWithFeedback(context, generation, configurationFingerprint, text, kind))
    if (!repository) {
      reportRefresh(repositoryState === 'unavailable' ? REPOSITORY_UNAVAILABLE_MESSAGE : 'Your local database is still getting ready. Sample content remains available.', repositoryState === 'unavailable' ? 'repository-unavailable' : 'repository-readiness')
      return
    }
    const controller = new AbortController()
    activeRefreshController.current = controller
    setRefreshing(true)
    try {
      const result = await refreshConfiguredSources(repository, preferences.sources, { blockedNames: preferences.blockedSources, lowPriorityNames: preferences.lowPrioritySources, configurationFingerprint, signal: controller.signal })
      if (result.cancelled || controller.signal.aborted) return
      setSourceHealth(repository.listSourceHealth())
      setArticles(repository.listArticles())
      setRepositoryStorageBlocked(!result.persisted && !repository.persistenceNotice)
      setRepositoryPersistenceNotice(repository.persistenceNotice ?? '')
      reportRefresh(refreshResultMessage(result.health))
    } catch {
      if (!controller.signal.aborted) reportRefresh('Refresh could not finish. Your saved local content is still available.')
    } finally {
      if (activeRefreshController.current === controller) activeRefreshController.current = null
      setRefreshing(false)
    }
  }
  const savePreferences = async () => {
    if (preferencesSaveInFlight.current) return
    preferencesSaveInFlight.current = true
    setSavingPreferences(true)
    setProfileStorageBlocked(false)
    try {
      const sourceConfigurationChanged = eligibleSourceConfigurationChanged(preferences, draft)
      const nextPreferences = sourceConfigurationChanged ? { ...draft, sourceConfigurationId: createSourceConfigurationId() } : draft
      const repository = repositoryRef.current
      const result = await persistProfileChange(storage, repository, preferences, nextPreferences, () => {
        if (sourceConfigurationChanged) activeRefreshController.current?.abort()
      })
      if (!result.saved) {
        setProfileStorageBlocked(true)
        return
      }
      if (result.reset && repository) {
        setSourceHealth(result.reset.health)
        setRepositoryStorageBlocked(!result.reset.persisted && !repository.persistenceNotice)
        setRepositoryPersistenceNotice(repository.persistenceNotice ?? '')
      } else if (result.pendingReset) {
        pendingSourceHealthReset.current = result.pendingReset
      }
      setRefreshContext((context) => refreshContextAfterSourceSave(context, preferences, nextPreferences))
      setPreferences(nextPreferences)
      setDraft(nextPreferences)
      setShowPreferences(false)
    } catch {
      setProfileStorageBlocked(true)
    } finally {
      preferencesSaveInFlight.current = false
      setSavingPreferences(false)
    }
  }
  const openPreferences = () => setShowPreferences(true)
  const configurationFingerprint = sourcePreferencesFingerprint(preferences)
  const visibleSourceHealth = useMemo(() => sourceHealthForConfiguration(sourceHealth, configurationFingerprint), [configurationFingerprint, sourceHealth])
  const refreshNote = visibleRefreshFeedback(refreshContext.feedback, refreshContext.generation, configurationFingerprint)
  const repositoryNotice = repositoryStatusMessage(repositoryState, repositoryStorageBlocked)
  const currentSourceHealth = useMemo(() => selectedHealth(preferences.sources, preferences.blockedSources, preferences.lowPrioritySources, visibleSourceHealth), [preferences.sources, preferences.blockedSources, preferences.lowPrioritySources, visibleSourceHealth])
  const lastLiveUpdated = useMemo(() => latestDate(currentSourceHealth.map((entry) => entry.lastLiveAt)), [currentSourceHealth])
  const lastRefreshAttempt = useMemo(() => latestDate(currentSourceHealth.filter((entry) => entry.state !== 'unavailable').map((entry) => entry.checkedAt)), [currentSourceHealth])
  const fallbackHasSavedLiveHistory = currentSourceHealth.some((entry) => entry.state === 'fallback' && entry.retainedArticleCount > 0)
  const fallbackAttempt = fallbackAttemptStatus(lastRefreshAttempt, lastLiveUpdated, fallbackHasSavedLiveHistory)
  const matchingHistory = useMemo(() => articles.filter((item) => `${item.title} ${item.summary} ${item.sourceName} ${item.category}`.toLowerCase().includes(query.toLowerCase())), [articles, query])
  const technologyArticles = useMemo(() => articles.filter((item) => ['Technology', 'Infrastructure', 'Models', 'Cybersecurity', 'Research'].includes(item.category)).slice(0, 3), [articles])
  const worldArticles = useMemo(() => articles.filter((item) => !['Technology', 'Infrastructure', 'Models', 'Cybersecurity', 'Research'].includes(item.category)).slice(0, 3), [articles])
  const personalizedWatchlist = useMemo(() => buildWatchlist(preferences.tickers), [preferences.tickers])
  const focusTopics = resolveInterests(preferences.interests, preferences.customInterests).slice(0, 2).join(' · ') || 'your saved interests'
  const minutes = { Quick: '2 min', Balanced: '6 min', Deep: '10 min' }[preferences.briefingLength]
  const personalizedSynopsis = `${morningSynopsis} This ${preferences.briefingLength.toLowerCase()} ${preferences.analysisStyle.toLowerCase()} brief emphasizes ${focusTopics}. ${currentSourceHealth.some((source) => source.state === 'fallback') ? 'One or more selected public sources is using clearly labelled local sample fallback.' : 'Public sources are optional and local sample context is available offline.'}`

  return <div className="app-shell">
    <aside className="rail" aria-label="Primary navigation"><a className="brand" href="#top" aria-label="Northstar Brief home"><span className="brand-mark"><Icon name="spark" size={20} /></span><span>northstar</span></a><nav><a className={`nav-item${view === 'brief' ? ' active' : ''}`} href="#brief"><span className="nav-dot" />Morning brief</a><a className={`nav-item${view === 'big-picture' && !/^#\/big-picture\/(world|business|ai-and-tech|cybersecurity|manufacturing)$/.test(hash) ? ' active' : ''}`} href="#/big-picture">Big picture</a><a className={`nav-item${hash === '#/big-picture/business' ? ' active' : ''}`} aria-current={hash === '#/big-picture/business' ? 'page' : undefined} href="#/big-picture/business">Markets</a><a className={`nav-item${hash === '#/big-picture/ai-and-tech' ? ' active' : ''}`} aria-current={hash === '#/big-picture/ai-and-tech' ? 'page' : undefined} href="#/big-picture/ai-and-tech">Technology</a><a className={`nav-item${hash === '#/big-picture/world' ? ' active' : ''}`} aria-current={hash === '#/big-picture/world' ? 'page' : undefined} href="#/big-picture/world">World</a><a className={`nav-item${hash === '#/big-picture/cybersecurity' ? ' active' : ''}`} aria-current={hash === '#/big-picture/cybersecurity' ? 'page' : undefined} href="#/big-picture/cybersecurity">Cybersecurity</a><a className={`nav-item${hash === '#/big-picture/manufacturing' ? ' active' : ''}`} aria-current={hash === '#/big-picture/manufacturing' ? 'page' : undefined} href="#/big-picture/manufacturing">Manufacturing</a><a className="nav-item" href="#plan">Day plan</a></nav><div className="rail-footer"><button className="nav-item button-link" onClick={openPreferences}><Icon name="settings" size={16} />Preferences</button><p className="local-status"><span /> Local-first desk<br /><small>SQLite-backed article history</small></p></div></aside>
    {view === 'big-picture' ? <BigPicture /> : <main id="top">
      <header className="topbar"><div className="date-block"><p>Wednesday · September 3</p><span>YOUR {preferences.analysisStyle.toUpperCase()} DESK</span></div><label className="search-box"><Icon name="search" size={17} /><input name="history-search" ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search locally stored articles..." aria-label="Search locally stored briefing history" /><kbd>⌘ K</kbd></label><div className="top-actions"><button className="icon-button" onClick={() => setHistoryOpen(true)} aria-label="Open briefing history"><Icon name="history" /></button><button className="refresh-button" onClick={() => void refresh()} disabled={refreshing || repositoryState === 'unavailable'} aria-label={repositoryState === 'unavailable' ? 'Refresh unavailable because the local database could not start' : refreshing ? 'Refreshing selected sources' : 'Refresh latest selected sources'}><Icon name="refresh" /><span>{repositoryState === 'unavailable' ? 'Refresh unavailable' : refreshing ? 'Refreshing sources...' : 'Refresh latest'}</span></button></div></header>
      {query && <div className="search-feedback" role="status">Searching {articles.length} locally stored article{articles.length === 1 ? '' : 's'} · {matchingHistory.length} match{matchingHistory.length === 1 ? '' : 'es'} · no live answer is generated.</div>}
      <div className="status-line"><span className="status-signal" />{refreshStatus(preferences.updateCadence, lastLiveUpdated)}<button onClick={openPreferences}>Configure automation <Icon name="arrow" size={14} /></button></div>
      {fallbackAttempt && <div className="refresh-attempt-note" role="status">{fallbackAttempt}</div>}
      <SourceSummary selectedSources={preferences.sources} blockedSources={preferences.blockedSources} lowPrioritySources={preferences.lowPrioritySources} health={visibleSourceHealth} onOpen={openPreferences} />
      {refreshNote && refreshNote !== repositoryNotice && <div className="search-feedback" role="status">{refreshNote}</div>}
      {repositoryRecoveryNotice && <div className="search-feedback" role="status">{repositoryRecoveryNotice}</div>}
      {repositoryPersistenceNotice && <div className="search-feedback" role="status">{repositoryPersistenceNotice}</div>}
      {repositoryNotice && <div className="search-feedback" role="status">{repositoryNotice}</div>}
      {profileStorageBlocked && <div className="search-feedback" role="status">Profile persistence is unavailable · your changes were not saved, and the previous local profile remains active.</div>}
      <section id="brief" className="hero-grid"><div className="hero-copy"><p className="eyebrow">Morning synopsis · {preferences.analysisStyle}</p><h1>Find the signal<br /><em>before the noise.</em></h1><p className="synopsis">{personalizedSynopsis}</p><div className="listen-row"><button className="primary-button" onClick={() => speak(personalizedSynopsis)}><Icon name="volume" />Listen to quick brief</button>{speechState === 'speaking' || speechState === 'paused' ? <><button className="secondary-button compact" onClick={togglePause}>{speechState === 'paused' ? 'Resume' : 'Pause'}</button><button className="secondary-button compact" onClick={stopSpeech}><Icon name="stop" />Stop</button></> : null}<span className={`speech-status ${speechState}`}>{speechState === 'unsupported' ? 'Speech is unavailable in this browser.' : speechState === 'speaking' ? 'Now reading' : speechState === 'paused' ? 'Paused' : `${minutes} · ${preferences.voiceName} preference`}</span></div></div><div className="orb-panel" aria-label="Animated voice focal point"><div className={`orb ${speechState === 'speaking' ? 'speaking' : ''}`}><div className="orb-core"><Icon name="spark" size={28} /></div><span className="orb-ring ring-one" /><span className="orb-ring ring-two" /></div><div className="waveform" aria-hidden="true">{Array.from({ length: 28 }, (_, i) => <i key={i} style={{ '--delay': `${i * 45}ms`, '--height': `${18 + ((i * 17) % 42)}px` } as React.CSSProperties} />)}</div><p>{speechState === 'speaking' ? 'Northstar is reading your brief' : `${preferences.voiceName} voice preference · browser synthesis`}</p></div></section>
      <section id="markets" className="dashboard-section"><SectionHeader eyebrow="Overnight pricing · local sample" title="Market pulse" action={<button className="text-button" onClick={() => speak('Market pulse. ' + marketRows.map((row) => row.announcement).join(' '))}>Read section <Icon name="volume" size={15} /></button>} /><div className="metric-grid">{marketRows.map((row) => <article key={row.label} className="metric-card" aria-label={row.announcement}><p>{row.label}</p><strong>{row.value}</strong><span className={`metric-change ${row.tone}`}><b aria-hidden="true">{row.tone === 'positive' ? '↑' : '!'}</b>{row.change} <em>{row.trend}</em></span></article>)}</div></section>
      <div className="content-grid"><section id="technology" className="content-card tech-card"><SectionHeader eyebrow={`Technology & AI · tracking ${focusTopics}`} title="What is changing" action={<button className="text-button" onClick={() => speak(technologyArticles.map((item) => item.title).join('. '))}>Read <Icon name="volume" size={15} /></button>} />{technologyArticles.map((item) => <article className="signal-item" key={item.id}><div><span className="tag">{item.category}</span><h3>{item.title}</h3><p>{item.summary}</p></div><button className="mini-read" onClick={() => speak(`${item.title}. ${item.summary}`)} aria-label={`Read ${item.title}`}><Icon name="volume" size={15} /></button><small>{item.origin === 'live' ? item.sourceName : 'Local sample · no external link'}{item.url && <a href={item.url} target="_blank" rel="noreferrer">Open source</a>}</small></article>)}</section><section id="world" className="content-card"><SectionHeader eyebrow="World events" title="The external picture" action={<span className="live-label"><i /> {worldArticles.some((item) => item.origin === 'live') ? 'Stored sources' : 'Curated sample'}</span>} />{worldArticles.map((item) => <article className="world-item" key={item.id}><span>{item.category}</span><div><h3>{item.title}</h3><p>{item.summary}</p><small className="article-source">{item.origin === 'live' ? item.sourceName : 'Local sample · no external link'}{item.url && <a href={item.url} target="_blank" rel="noreferrer">Open source</a>}</small></div></article>)}</section></div>
      <div className="lower-grid"><section id="plan" className="content-card plan-card"><SectionHeader eyebrow="Today" title="Day plan" />{dayPlan.map((item) => <article className="plan-item" key={item.time}><time>{item.time}</time><span className={`plan-marker ${item.kind}`} /><div><h3>{item.title}</h3><p>{item.note}</p></div></article>)}<button className="text-button bottom-action">Open calendar setup <Icon name="arrow" size={15} /></button></section><section className="content-card watch-card"><SectionHeader eyebrow="Analysis watchlist · profile applied" title="Your names" action={<button className="text-button" onClick={() => setHistoryOpen(true)}>Open analysis <Icon name="arrow" size={15} /></button>} />{personalizedWatchlist.map((item) => <article className="watch-item" key={item.ticker}><div className="ticker">{item.ticker}</div><strong>{item.price}</strong><span className="up">{item.change}</span><p>{item.note}</p></article>)}</section></div>
      <footer><span>Northstar Brief stores articles and source status in a local SQLite database.</span><span>Public feeds are optional. Sample fallback stays available when a source is offline; calendar and email are not connected.</span></footer>
    </main>}
    {historyOpen && <HistoryDrawer items={matchingHistory} query={query} onClose={() => setHistoryOpen(false)} onRead={speak} />}
    {showPreferences && <div className="dialog-backdrop"><PreferencesPanel saved={preferences} draft={draft} setDraft={setDraft} onSave={savePreferences} onClose={() => { if (!preferencesSaveInFlight.current) setShowPreferences(false) }} sourceHealth={visibleSourceHealth} saving={savingPreferences} saveError={profileStorageBlocked ? 'Your changes were not saved. The previous local profile remains active; try saving again.' : ''} /></div>}
  </div>
}
