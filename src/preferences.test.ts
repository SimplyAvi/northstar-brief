import { describe, expect, it } from 'vitest'
import {
  browserStorage,
  defaultPreferences,
  loadPreferences,
  MONTHLY_BUDGET_MAX,
  MONTHLY_BUDGET_MIN,
  normalizePreferences,
  parseCommaList,
  readItem,
  refreshStatus,
  toggleChoice,
  updateCadences,
  voiceNames,
  writeItem,
  type Preferences,
} from './preferences'

const stored = (value: unknown) => ({ getItem: () => JSON.stringify(value) })

describe('preferences helpers', () => {
  it('toggles a choice without mutating the original list', () => {
    const original = ['Markets', 'AI']
    expect(toggleChoice(original, 'AI')).toEqual(['Markets'])
    expect(toggleChoice(original, 'World')).toEqual(['Markets', 'AI', 'World'])
    expect(original).toEqual(['Markets', 'AI'])
  })

  it('normalizes comma-separated custom interests', () => {
    expect(parseCommaList('AI, Markets, AI, , World ')).toEqual(['AI', 'Markets', 'World'])
  })

  it('keeps a partially typed list usable while the user is still typing', () => {
    expect(parseCommaList('NVDA, MSFT, ')).toEqual(['NVDA', 'MSFT'])
    expect(parseCommaList('NVDA, MSFT, S')).toEqual(['NVDA', 'MSFT', 'S'])
  })

  it('falls back safely when local preferences are corrupt', () => {
    expect(loadPreferences({ getItem: () => '{not-json' })).toEqual(defaultPreferences)
  })

  it('falls back when nothing is stored or storage is unavailable', () => {
    expect(loadPreferences({ getItem: () => null })).toEqual(defaultPreferences)
    expect(loadPreferences(undefined)).toEqual(defaultPreferences)
  })

  it('does not claim a scheduled job is running', () => {
    expect(refreshStatus('Morning + hourly check', new Date('2026-09-03T09:05:00'))).toContain('prototype has no background job')
  })

  it('reports each cadence distinctly and never leaves the cadence unlabelled', () => {
    const at = new Date('2026-09-03T09:05:00')
    const messages = updateCadences.map((cadence) => refreshStatus(cadence, at))
    expect(new Set(messages).size).toBe(updateCadences.length)
    expect(refreshStatus('Manual only', at)).toContain('Manual refresh only')
    expect(refreshStatus('Morning only', at)).toContain('background run not connected')
  })
})

describe('normalizePreferences', () => {
  it('rejects an unrecognized cadence instead of silently reporting the hourly status', () => {
    const loaded = loadPreferences(stored({ ...defaultPreferences, updateCadence: 'Weekly' }))
    expect(updateCadences).toContain(loaded.updateCadence)
    expect(loaded.updateCadence).toBe(defaultPreferences.updateCadence)
  })

  it('repairs list fields that are not arrays of strings', () => {
    const loaded = loadPreferences(stored({ ...defaultPreferences, blockedSources: null, tickers: [1, 'NVDA', null, ' MSFT '], interests: 'Markets' }))
    expect(loaded.blockedSources).toEqual([])
    expect(loaded.tickers).toEqual(['NVDA', 'MSFT'])
    expect(loaded.interests).toEqual(defaultPreferences.interests)
    expect(() => loaded.blockedSources.join(', ')).not.toThrow()
  })

  it('rejects a voice the preferences panel cannot offer', () => {
    const loaded = loadPreferences(stored({ ...defaultPreferences, voiceName: 'Samantha' }))
    expect(voiceNames).toContain(loaded.voiceName)
    expect(loaded.voiceName).toBe(defaultPreferences.voiceName)
  })

  it('rejects invalid enum, boolean, and voice values per field while keeping valid neighbours', () => {
    const loaded = normalizePreferences({
      ...defaultPreferences,
      analysisStyle: 'Chaotic',
      briefingLength: 'Deep',
      voiceName: '   ',
      calendarAllowed: 'yes',
      emailAllowed: true,
    })
    expect(loaded.analysisStyle).toBe(defaultPreferences.analysisStyle)
    expect(loaded.briefingLength).toBe('Deep')
    expect(loaded.voiceName).toBe(defaultPreferences.voiceName)
    expect(loaded.calendarAllowed).toBe(false)
    expect(loaded.emailAllowed).toBe(true)
  })

  it('clamps the monthly budget into the slider range and survives non-numbers', () => {
    expect(normalizePreferences({ monthlyBudget: 999 }).monthlyBudget).toBe(MONTHLY_BUDGET_MAX)
    expect(normalizePreferences({ monthlyBudget: -5 }).monthlyBudget).toBe(MONTHLY_BUDGET_MIN)
    expect(normalizePreferences({ monthlyBudget: 12 }).monthlyBudget).toBe(12)
    expect(normalizePreferences({ monthlyBudget: '7' }).monthlyBudget).toBe(defaultPreferences.monthlyBudget)
    expect(normalizePreferences({ monthlyBudget: Number.NaN }).monthlyBudget).toBe(defaultPreferences.monthlyBudget)
  })

  it('always yields a budget the panel can format', () => {
    for (const candidate of [undefined, null, 'x', Number.POSITIVE_INFINITY, -1, 4.6]) {
      const value = normalizePreferences({ monthlyBudget: candidate }).monthlyBudget
      expect(Number.isFinite(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(MONTHLY_BUDGET_MIN)
      expect(value).toBeLessThanOrEqual(MONTHLY_BUDGET_MAX)
      expect(value.toFixed(0)).not.toBe('NaN')
    }
  })

  it('round-trips a fully valid saved profile', () => {
    const saved: Preferences = {
      ...defaultPreferences,
      interests: ['Energy'],
      blockedSources: ['Tabloid'],
      tickers: ['AMD'],
      analysisStyle: 'Contrarian',
      briefingLength: 'Quick',
      voiceName: 'Warm narrator',
      updateCadence: 'Manual only',
      calendarAllowed: true,
      monthlyBudget: 9,
    }
    expect(loadPreferences(stored(saved))).toEqual(saved)
  })

  it('falls back for non-object payloads', () => {
    for (const payload of [null, 42, 'text', ['a'], true]) {
      expect(normalizePreferences(payload)).toEqual(defaultPreferences)
    }
  })
})

describe('storage guards', () => {
  const throwing = {
    getItem: () => { throw new DOMException('access denied', 'SecurityError') },
    setItem: () => { throw new DOMException('quota exceeded', 'QuotaExceededError') },
  }

  it('reports no stored value instead of throwing when reads are blocked', () => {
    expect(readItem(throwing, 'any-key')).toBeNull()
    expect(readItem(undefined, 'any-key')).toBeNull()
  })

  it('keeps the app loadable when the storage read throws', () => {
    expect(loadPreferences(throwing)).toEqual(defaultPreferences)
  })

  it('reports whether a write actually persisted', () => {
    const written: Record<string, string> = {}
    expect(writeItem({ setItem: (key: string, value: string) => { written[key] = value } }, 'k', 'v')).toBe(true)
    expect(written).toEqual({ k: 'v' })
    expect(writeItem(throwing, 'k', 'v')).toBe(false)
    expect(writeItem(undefined, 'k', 'v')).toBe(false)
  })

  it('yields no storage when there is no window to read it from', () => {
    expect(browserStorage()).toBeUndefined()
  })
})
