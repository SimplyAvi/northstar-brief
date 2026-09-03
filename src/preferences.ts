export type BriefingLength = 'Quick' | 'Balanced' | 'Deep'
export type AnalysisStyle = 'Signal first' | 'Contrarian' | 'Contextual'
export type UpdateCadence = 'Morning only' | 'Morning + hourly check' | 'Manual only'

export interface Preferences {
  interests: string[]
  sources: string[]
  blockedSources: string[]
  tickers: string[]
  indicators: string[]
  policyCategories: string[]
  analysisStyle: AnalysisStyle
  briefingLength: BriefingLength
  voiceName: string
  updateCadence: UpdateCadence
  calendarAllowed: boolean
  emailAllowed: boolean
  monthlyBudget: number
}

export const PREFERENCES_KEY = 'northstar-brief-preferences'

export const defaultPreferences: Preferences = {
  interests: ['AI infrastructure', 'Markets', 'US policy'],
  sources: ['Reuters', 'Financial Times', 'Hacker News'],
  blockedSources: [],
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

export function parseCommaList(value: string): string[] {
  return [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))]
}

export function isPreferences(value: unknown): value is Preferences {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return Array.isArray(record.interests) && Array.isArray(record.sources) && Array.isArray(record.tickers)
    && typeof record.monthlyBudget === 'number' && typeof record.updateCadence === 'string'
}

export function loadPreferences(storage: Pick<Storage, 'getItem'> | undefined): Preferences {
  if (!storage) return defaultPreferences
  try {
    const stored = storage.getItem(PREFERENCES_KEY)
    if (!stored) return defaultPreferences
    const parsed: unknown = JSON.parse(stored)
    return isPreferences(parsed) ? { ...defaultPreferences, ...parsed } : defaultPreferences
  } catch {
    return defaultPreferences
  }
}

export function refreshStatus(cadence: UpdateCadence, lastUpdated: Date): string {
  const updated = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' }).format(lastUpdated)
  if (cadence === 'Manual only') return `Manual refresh only · local brief updated ${updated}`
  if (cadence === 'Morning only') return `Morning schedule selected · background run not connected · updated ${updated}`
  return `Hourly check selected · prototype has no background job · updated ${updated}`
}
