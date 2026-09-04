export const briefingLengths = ['Quick', 'Balanced', 'Deep'] as const
export const analysisStyles = ['Signal first', 'Contrarian', 'Contextual'] as const
export const updateCadences = ['Morning only', 'Morning + hourly check', 'Manual only'] as const
export const voiceNames = ['System default', 'Warm narrator', 'Clear analyst'] as const
export const topics = ['AI infrastructure', 'Markets', 'US policy', 'Cybersecurity', 'Energy', 'World affairs'] as const

export type BriefingLength = (typeof briefingLengths)[number]
export type AnalysisStyle = (typeof analysisStyles)[number]
export type UpdateCadence = (typeof updateCadences)[number]
export type VoiceName = (typeof voiceNames)[number]
export type Topic = (typeof topics)[number]

export interface Preferences {
  sourceConfigurationId: string
  interests: Topic[]
  customInterests: string[]
  sources: string[]
  blockedSources: string[]
  lowPrioritySources: string[]
  tickers: string[]
  indicators: string[]
  policyCategories: string[]
  analysisStyle: AnalysisStyle
  briefingLength: BriefingLength
  voiceName: VoiceName
  updateCadence: UpdateCadence
  calendarAllowed: boolean
  emailAllowed: boolean
  monthlyBudget: number
}

export const PREFERENCES_KEY = 'northstar-brief-preferences'
export const ONBOARDED_KEY = 'northstar-brief-onboarded'

export const MONTHLY_BUDGET_MIN = 0
export const MONTHLY_BUDGET_MAX = 20

export const defaultPreferences: Preferences = {
  sourceConfigurationId: 'initial-source-configuration-v1',
  interests: ['AI infrastructure', 'Markets', 'US policy'],
  customInterests: [],
  sources: ['Reuters', 'Financial Times', 'Hacker News'],
  blockedSources: [],
  lowPrioritySources: [],
  tickers: ['NVDA', 'MSFT', 'SPY'],
  indicators: ['S&P 500', '10Y Treasury', 'VIX', 'Oil'],
  policyCategories: ['AI regulation', 'Trade & tariffs'],
  analysisStyle: 'Signal first',
  briefingLength: 'Balanced',
  voiceName: 'System default',
  updateCadence: 'Morning + hourly check',
  calendarAllowed: false,
  emailAllowed: false,
  monthlyBudget: 5,
}

export function toggleChoice(values: string[], value: string): string[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value]
}

export function matchTopic(value: string): Topic | undefined {
  const needle = value.trim().toLowerCase()
  return topics.find((topic) => topic.toLowerCase() === needle)
}

export function resolveInterests(interests: string[], customInterests: string[]): string[] {
  const resolved: string[] = []
  for (const value of [...interests, ...customInterests]) {
    const entry = matchTopic(value) ?? value.trim()
    if (entry && !resolved.includes(entry)) resolved.push(entry)
  }
  return resolved
}

type InterestFields = Pick<Preferences, 'interests' | 'customInterests'>

export function toggleTopicInterest(current: InterestFields, topic: Topic): InterestFields {
  if (!resolveInterests(current.interests, current.customInterests).includes(topic)) {
    return { interests: [...current.interests, topic], customInterests: current.customInterests }
  }
  return {
    interests: current.interests.filter((item) => matchTopic(item) !== topic),
    customInterests: current.customInterests.filter((item) => matchTopic(item) !== topic),
  }
}

export function parseCommaList(value: string): string[] {
  return [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))]
}

function oneOf<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

function stringList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback
  return [...new Set(value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))]
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function budget(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(MONTHLY_BUDGET_MAX, Math.max(MONTHLY_BUDGET_MIN, value))
}

function sourceConfigurationId(value: unknown): string {
  if (typeof value !== 'string') return defaultPreferences.sourceConfigurationId
  const normalized = value.trim()
  return /^[a-zA-Z0-9-]{1,100}$/.test(normalized) ? normalized : defaultPreferences.sourceConfigurationId
}

export function createSourceConfigurationId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export function normalizePreferences(value: unknown): Preferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaultPreferences
  const record = value as Record<string, unknown>
  const storedInterests = stringList(record.interests, defaultPreferences.interests)
  const storedCustomInterests = stringList(record.customInterests, defaultPreferences.customInterests)
  return {
    sourceConfigurationId: sourceConfigurationId(record.sourceConfigurationId),
    interests: [...new Set(storedInterests.map(matchTopic).filter((topic): topic is Topic => Boolean(topic)))],
    customInterests: [...new Set([...storedInterests.filter((item) => !matchTopic(item)), ...storedCustomInterests])],
    sources: stringList(record.sources, defaultPreferences.sources),
    blockedSources: stringList(record.blockedSources, defaultPreferences.blockedSources),
    lowPrioritySources: stringList(record.lowPrioritySources, defaultPreferences.lowPrioritySources),
    tickers: stringList(record.tickers, defaultPreferences.tickers),
    indicators: stringList(record.indicators, defaultPreferences.indicators),
    policyCategories: stringList(record.policyCategories, defaultPreferences.policyCategories),
    analysisStyle: oneOf(analysisStyles, record.analysisStyle, defaultPreferences.analysisStyle),
    briefingLength: oneOf(briefingLengths, record.briefingLength, defaultPreferences.briefingLength),
    voiceName: oneOf(voiceNames, record.voiceName, defaultPreferences.voiceName),
    updateCadence: oneOf(updateCadences, record.updateCadence, defaultPreferences.updateCadence),
    calendarAllowed: flag(record.calendarAllowed, defaultPreferences.calendarAllowed),
    emailAllowed: flag(record.emailAllowed, defaultPreferences.emailAllowed),
    monthlyBudget: budget(record.monthlyBudget, defaultPreferences.monthlyBudget),
  }
}

export type ReadableStorage = Pick<Storage, 'getItem'>
export type WritableStorage = Pick<Storage, 'setItem'>

export function browserStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : (window.localStorage ?? undefined)
  } catch {
    return undefined
  }
}

export function readItem(storage: ReadableStorage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

export function writeItem(storage: WritableStorage | undefined, key: string, value: string): boolean {
  if (!storage) return false
  try {
    storage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export function loadPreferences(storage: ReadableStorage | undefined): Preferences {
  const stored = readItem(storage, PREFERENCES_KEY)
  if (!stored) return defaultPreferences
  try {
    return normalizePreferences(JSON.parse(stored) as unknown)
  } catch {
    return defaultPreferences
  }
}

function refreshDate(value: Date): string {
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(value)
}

export function refreshStatus(cadence: UpdateCadence, lastLiveUpdated: Date | null): string {
  const updated = lastLiveUpdated ? `last successful live update ${refreshDate(lastLiveUpdated)}` : 'no successful live refresh yet'
  if (cadence === 'Manual only') return `Manual refresh only · ${updated}`
  if (cadence === 'Morning only') return `Morning schedule selected · background run not connected · ${updated}`
  return `Hourly check selected · prototype has no background job · ${updated}`
}

export function fallbackAttemptStatus(lastAttempt: Date | null, lastLiveUpdated: Date | null, hasSavedLiveHistory: boolean): string | null {
  if (!lastAttempt || (lastLiveUpdated && lastAttempt <= lastLiveUpdated)) return null
  const history = hasSavedLiveHistory
    ? 'saved live history was kept where available.'
    : 'no saved live history is currently retained, so local demo samples remain in view.'
  return `Last refresh attempt ${refreshDate(lastAttempt)} used local sample fallback; ${history}`
}
