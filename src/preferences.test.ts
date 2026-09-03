import { describe, expect, it } from 'vitest'
import { defaultPreferences, loadPreferences, parseCommaList, refreshStatus, toggleChoice } from './preferences'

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

  it('falls back safely when local preferences are corrupt', () => {
    expect(loadPreferences({ getItem: () => '{not-json' })).toEqual(defaultPreferences)
  })

  it('does not claim a scheduled job is running', () => {
    expect(refreshStatus('Morning + hourly check', new Date('2026-09-03T09:05:00'))).toContain('prototype has no background job')
  })
})
