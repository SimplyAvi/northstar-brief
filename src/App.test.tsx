import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DraftSourceHealthList, initializeRepositoryOnce, pendingSourceIdsAfterSave, persistProfileChange, PreferencesPanel, refreshContextAfterRepositoryReady, refreshContextAfterRepositoryUnavailable, refreshContextAfterSourceSave, refreshContextWithFeedback, refreshResultMessage, repositoryStatusMessage, reselectedPublicSourceIds, resetSourceHealthToPending, sourceHealthForConfiguration, sourcePreferencesFingerprint, SourceHealthList, SourceSummary, visibleRefreshFeedback, type RefreshContext } from './App'
import { defaultPreferences, PREFERENCES_KEY } from './preferences'
import type { BriefRepository, SourceHealth } from './repository'

const combinedFingerprint = sourcePreferencesFingerprint({ sources: ['Hacker News', 'arXiv'], blockedSources: [], lowPrioritySources: [] })
const health: SourceHealth[] = [
  { sourceId: 'hacker-news', sourceName: 'Hacker News', state: 'live', detail: '2 live articles fetched and stored in local history.', articleCount: 2, checkedAt: '2026-09-03T09:00:00.000Z', lastLiveAt: '2026-09-03T09:00:00.000Z', retainedArticleCount: 2, configurationFingerprint: combinedFingerprint },
  { sourceId: 'arxiv-ai', sourceName: 'arXiv', state: 'fallback', detail: 'Local demo samples remain available.', articleCount: 0, checkedAt: '2026-09-03T09:00:00.000Z', lastLiveAt: null, retainedArticleCount: 0, configurationFingerprint: combinedFingerprint },
]

describe('selected source status', () => {
  it('shows every selected configured source by name and state on the dashboard', () => {
    const output = renderToStaticMarkup(<SourceSummary selectedSources={['Hacker News', 'arXiv']} health={health} onOpen={() => {}} />)
    expect(output).toContain('Hacker News: Live')
    expect(output).toContain('arXiv: Sample fallback')
    expect(output).toContain('Local demo samples remain available')
  })

  it('does not present deselected historical health as current dashboard status', () => {
    const output = renderToStaticMarkup(<SourceSummary selectedSources={['Hacker News']} health={health} onOpen={() => {}} />)
    expect(output).toContain('Hacker News: Live')
    expect(output).not.toContain('arXiv')
    expect(output).not.toContain('Sample fallback')
  })

  it('resets a reselected source to pending while labelling historical health', () => {
    const reselected = reselectedPublicSourceIds(
      { sources: [], blockedSources: [], lowPrioritySources: [] },
      { sources: ['arXiv'], blockedSources: [], lowPrioritySources: [] },
    )
    const reset = resetSourceHealthToPending(health, reselected, sourcePreferencesFingerprint({ sources: ['arXiv'], blockedSources: [], lowPrioritySources: [] }))
    const summary = renderToStaticMarkup(<SourceSummary selectedSources={['arXiv']} health={reset} onOpen={() => {}} />)
    const preferences = renderToStaticMarkup(<SourceHealthList selectedSources={['arXiv']} health={reset} />)

    expect(summary).toContain('arXiv: Refresh pending')
    expect(summary).not.toContain('Sample fallback')
    expect(preferences).toContain('Historical last-known status: Sample fallback, checked Sep 3, 2026')
    expect(reselected).toEqual(['arxiv-ai'])
  })

  it('previews unsaved reselections as historical without rewriting saved health', () => {
    const saved = { sources: [], blockedSources: [], lowPrioritySources: [] }
    const draft = { sources: ['arXiv'], blockedSources: [], lowPrioritySources: [] }
    const output = renderToStaticMarkup(<DraftSourceHealthList saved={saved} draft={draft} health={health} />)

    expect(output).toContain('arXiv')
    expect(output).toContain('Refresh pending')
    expect(output).toContain('Historical last-known status: Sample fallback, checked Sep 3, 2026')
    expect(health[1]?.state).toBe('fallback')
    expect(health[1]?.detail).toBe('Local demo samples remain available.')
  })

  it('previews every saved-configuration change with the same pending state as Save', () => {
    const saved = { sources: ['Hacker News', 'arXiv'], blockedSources: [], lowPrioritySources: [] }
    const deselectedDraft = { sources: ['Hacker News'], blockedSources: [], lowPrioritySources: [] }
    const reprioritizedDraft = { ...saved, lowPrioritySources: ['Hacker News'] }
    const deselectedOutput = renderToStaticMarkup(<DraftSourceHealthList saved={saved} draft={deselectedDraft} health={health} />)
    const reprioritizedOutput = renderToStaticMarkup(<DraftSourceHealthList saved={saved} draft={reprioritizedDraft} health={health} />)

    expect(deselectedOutput).toContain('Hacker News')
    expect(deselectedOutput).toContain('Refresh pending')
    expect(deselectedOutput).toContain('Historical last-known status: Live, checked Sep 3, 2026')
    expect(deselectedOutput).not.toContain('>Live</span>')
    expect(reprioritizedOutput).toContain('Hacker News')
    expect(reprioritizedOutput).toContain('arXiv')
    expect(reprioritizedOutput).toContain('Historical last-known status: Live, checked Sep 3, 2026')
    expect(reprioritizedOutput).toContain('Historical last-known status: Sample fallback, checked Sep 3, 2026')
    expect(reprioritizedOutput).not.toContain('>Live</span>')
    expect(reprioritizedOutput).not.toContain('>Sample fallback</span>')
    expect(health[0]?.state).toBe('live')
    expect(health[1]?.state).toBe('fallback')
  })

  it('separates configured status from preferences without an adapter', () => {
    const output = renderToStaticMarkup(<SourceHealthList selectedSources={['Reuters', 'Hacker News']} health={health} />)
    expect(output).toContain('Hacker News')
    expect(output).toContain('Live')
    expect(output).toContain('Saved preference only - no public adapter yet: Reuters')
    expect(output).not.toContain('arXiv')
  })

  it('excludes blocked sources from current status without losing stored health', () => {
    const output = renderToStaticMarkup(<SourceSummary selectedSources={['Hacker News', 'arXiv']} blockedSources={['hacker news']} health={health} onOpen={() => {}} />)
    expect(output).toContain('arXiv: Sample fallback')
    expect(output).not.toContain('Hacker News')
  })

  it('labels lower-priority sources and displays them after standard sources', () => {
    const output = renderToStaticMarkup(<SourceSummary selectedSources={['Hacker News', 'arXiv']} lowPrioritySources={['Hacker News']} health={health} onOpen={() => {}} />)
    expect(output).toContain('Hacker News (lower priority): Live')
    expect(output.indexOf('arXiv')).toBeLessThan(output.indexOf('Hacker News'))
  })

  it('does not resurrect refresh feedback after deselection and reselection', () => {
    const selected = { sources: ['Hacker News'], blockedSources: [], lowPrioritySources: [] }
    const deselected = { sources: [], blockedSources: [], lowPrioritySources: [] }
    const selectedFingerprint = sourcePreferencesFingerprint(selected)
    let context: RefreshContext = { generation: 0, configurationFingerprint: selectedFingerprint, feedback: null }

    context = refreshContextWithFeedback(context, 0, selectedFingerprint, 'Hacker News used local sample fallback.')
    expect(visibleRefreshFeedback(context.feedback, context.generation, selectedFingerprint)).toBe('Hacker News used local sample fallback.')
    context = refreshContextAfterSourceSave(context, selected, deselected)
    context = refreshContextAfterSourceSave(context, deselected, selected)
    context = refreshContextWithFeedback(context, 0, selectedFingerprint, 'Late feedback from the old configuration')

    expect(context.generation).toBe(2)
    expect(context.feedback).toBeNull()
    expect(visibleRefreshFeedback(context.feedback, context.generation, selectedFingerprint)).toBe('')
    context = refreshContextWithFeedback(context, context.generation, selectedFingerprint, 'Fresh feedback for the saved configuration')
    expect(visibleRefreshFeedback(context.feedback, context.generation, selectedFingerprint)).toBe('Fresh feedback for the saved configuration')
  })

  it('advances the refresh generation when an eligible source is reprioritized', () => {
    const standard = { sources: ['Hacker News'], blockedSources: [], lowPrioritySources: [] }
    const lowerPriority = { ...standard, lowPrioritySources: ['Hacker News'] }
    const context = refreshContextAfterSourceSave({ generation: 3, configurationFingerprint: sourcePreferencesFingerprint(standard), feedback: null }, standard, lowerPriority)

    expect(context.generation).toBe(4)
    expect(context.configurationFingerprint).toBe(sourcePreferencesFingerprint(lowerPriority))
  })

  it('marks the newly saved eligible configuration pending', () => {
    const previous = { sources: ['Hacker News', 'arXiv'], blockedSources: [], lowPrioritySources: [] }
    const next = { sources: ['Hacker News'], blockedSources: [], lowPrioritySources: [] }
    const reset = resetSourceHealthToPending(health, pendingSourceIdsAfterSave(previous, next), sourcePreferencesFingerprint(next))
    const output = renderToStaticMarkup(<SourceSummary selectedSources={next.sources} health={reset} onOpen={() => {}} />)

    expect(output).toContain('Hacker News: Refresh pending')
    expect(output).not.toContain('Hacker News: Live')
    expect(reset[0]?.lastLiveAt).toBeNull()
    expect(reset[0]?.detail).toContain('Historical last-known status: Live, checked Sep 3, 2026')
  })

  it('keeps saved preferences and source health current when profile persistence fails', async () => {
    const previous = { ...defaultPreferences, sources: ['Hacker News', 'arXiv'] }
    const next = { ...previous, sources: ['Hacker News'], sourceConfigurationId: 'next-configuration' }
    const savedHealth = health.map((entry) => ({ ...entry }))
    let storedProfile = JSON.stringify(previous)
    let healthWrites = 0
    let persistenceWrites = 0
    let sourceChangeCommitted = false
    const storage = {
      setItem: (key: string, value: string) => {
        if (key === PREFERENCES_KEY) throw new Error('profile storage unavailable')
        storedProfile = value
      },
    }
    const repository: BriefRepository = {
      upsertSource: () => {},
      saveArticles: () => {},
      listArticles: () => [],
      countArticles: () => 0,
      countRetainedLiveArticles: () => 0,
      saveSourceHealth: () => { healthWrites += 1 },
      listSourceHealth: () => savedHealth,
      persist: async () => { persistenceWrites += 1; return true },
    }

    const result = await persistProfileChange(storage, repository, previous, next, () => { sourceChangeCommitted = true })

    expect(result).toEqual({ saved: false })
    expect(storedProfile).toBe(JSON.stringify(previous))
    expect(savedHealth[0]?.state).toBe('live')
    expect(savedHealth[0]?.lastLiveAt).toBe('2026-09-03T09:00:00.000Z')
    expect(healthWrites).toBe(0)
    expect(persistenceWrites).toBe(0)
    expect(sourceChangeCommitted).toBe(false)
  })

  it('locks Preferences controls and announces an in-flight save', () => {
    const output = renderToStaticMarkup(<PreferencesPanel saved={defaultPreferences} draft={defaultPreferences} setDraft={() => {}} onSave={async () => {}} onClose={() => {}} sourceHealth={health} saving saveError="" />)

    expect(output).toContain('aria-busy="true"')
    expect(output).toContain('role="status" aria-live="polite"')
    expect(output).toContain('Editing and closing are temporarily unavailable')
    expect(output.match(/<fieldset disabled="">/g)).toHaveLength(5)
    expect(output).toMatch(/<button class="icon-button"[^>]*disabled=""/)
    expect(output).toMatch(/<button class="primary-button"[^>]*disabled=""/)
    expect(output).toContain('Saving local profile...')
  })

  it('shows a failed-save alert with the draft controls re-enabled', () => {
    const error = 'Your changes were not saved. The previous local profile remains active; try saving again.'
    const output = renderToStaticMarkup(<PreferencesPanel saved={defaultPreferences} draft={{ ...defaultPreferences, customInterests: ['Draft remains visible'] }} setDraft={() => {}} onSave={async () => {}} onClose={() => {}} sourceHealth={health} saving={false} saveError={error} />)

    expect(output).toContain('role="alert"')
    expect(output).toContain(error)
    expect(output).toContain('value="Draft remains visible"')
    expect(output).not.toContain('<fieldset disabled="">')
  })

  it('clears database-readiness feedback when the repository opens', () => {
    const configurationFingerprint = sourcePreferencesFingerprint({ sources: [], blockedSources: [], lowPrioritySources: [] })
    let context: RefreshContext = { generation: 0, configurationFingerprint, feedback: null }
    context = refreshContextWithFeedback(context, 0, configurationFingerprint, 'Your local database is still getting ready.', 'repository-readiness')

    context = refreshContextAfterRepositoryReady(context)

    expect(context.feedback).toBeNull()
  })

  it('keeps health from an earlier identical source selection historical after restart', () => {
    const earlier = { sources: ['Hacker News'], blockedSources: [], lowPrioritySources: [], sourceConfigurationId: 'earlier-selection' }
    const reselected = { sources: ['Hacker News'], blockedSources: [], lowPrioritySources: [], sourceConfigurationId: 'reselected-after-persistence-failure' }
    const staleHealth = [{ ...health[0], configurationFingerprint: sourcePreferencesFingerprint(earlier) }]
    const visibleHealth = sourceHealthForConfiguration(staleHealth, sourcePreferencesFingerprint(reselected))
    const output = renderToStaticMarkup(<SourceHealthList selectedSources={reselected.sources} health={visibleHealth} />)

    expect(output).toContain('Refresh pending')
    expect(output).toContain('Historical last-known status: Live, checked Sep 3, 2026')
    expect(output).not.toContain('class="source-state live"')
    expect(visibleHealth[0]?.lastLiveAt).toBeNull()
    expect(sourcePreferencesFingerprint(earlier)).not.toBe(sourcePreferencesFingerprint(reselected))
  })

  it('reports terminal repository startup failure without session-only claims', () => {
    const message = repositoryStatusMessage('unavailable', true)

    expect(message).toContain('database could not start')
    expect(message).toContain('Refresh is unavailable')
    expect(message).not.toContain('this session only')
  })

  it('replaces stale repository-readiness feedback after startup fails', () => {
    const configurationFingerprint = sourcePreferencesFingerprint({ sources: [], blockedSources: [], lowPrioritySources: [] })
    let context: RefreshContext = { generation: 0, configurationFingerprint, feedback: null }
    context = refreshContextWithFeedback(context, 0, configurationFingerprint, 'Your local database is still getting ready.', 'repository-readiness')

    context = refreshContextAfterRepositoryUnavailable(context)

    expect(visibleRefreshFeedback(context.feedback, context.generation, configurationFingerprint)).toContain('database could not start')
    expect(context.feedback?.kind).toBe('repository-unavailable')
  })

  it('reuses repository initialization across repeated effect setup', async () => {
    const reference: { current: Promise<BriefRepository> | null } = { current: null }
    const repository = {} as BriefRepository
    let initializationCount = 0
    const initialize = async () => { initializationCount += 1; return repository }

    const first = initializeRepositoryOnce(reference, initialize)
    const second = initializeRepositoryOnce(reference, initialize)

    expect(first).toBe(second)
    expect(await second).toBe(repository)
    expect(initializationCount).toBe(1)
  })

  it('describes repeated live refreshes without claiming new insertions', () => {
    expect(refreshResultMessage([health[0]])).toContain('Articles were refreshed in local history')
    expect(refreshResultMessage([health[0]])).not.toContain('New articles')
  })

  it('reports successful sources honestly when retention stores no fetched items', () => {
    const zeroRetained: SourceHealth = { ...health[0], retainedArticleCount: 0 }
    const message = refreshResultMessage([zeroRetained])

    expect(message).toContain('Reached Hacker News successfully')
    expect(message).toContain('Zero items were retained under current settings or retention')
    expect(message).toContain('Hacker News contributed no newly retained items')
    expect(message).not.toContain('local history is unchanged')
    expect(message).not.toContain('Articles were refreshed in local history')
    expect(message).not.toContain('Sample fallback')
  })

  it('scopes unchanged history copy in mixed retained outcomes', () => {
    const retained: SourceHealth = { ...health[0], sourceName: 'arXiv' }
    const zeroRetained: SourceHealth = { ...health[0], sourceName: 'Hacker News', retainedArticleCount: 0 }
    const message = refreshResultMessage([retained, zeroRetained])

    expect(message).toContain('Articles were refreshed in local history for arXiv')
    expect(message).toContain('Hacker News contributed no newly retained items')
    expect(message).not.toContain('local history is unchanged')
  })

  it('uses sample-only aggregate copy when no prior live history exists', () => {
    const message = refreshResultMessage([health[1]])

    expect(message).toContain('Sample fallback: arXiv')
    expect(message).toContain('No saved live history is currently retained for arXiv')
    expect(message).not.toContain('Saved live history remains available')
  })

  it('mentions saved live history only for fallback sources that have it', () => {
    const fallbackWithHistory: SourceHealth = { ...health[0], state: 'fallback', articleCount: 0 }
    const message = refreshResultMessage([fallbackWithHistory, health[1]])

    expect(message).toContain('Saved live history remains available for Hacker News')
    expect(message).toContain('No saved live history is currently retained for arXiv')
  })

  it('uses retained evidence instead of a stale fallback detail claim', () => {
    const evicted: SourceHealth = { ...health[0], state: 'fallback', articleCount: 0, retainedArticleCount: 0, detail: 'Live refresh unavailable. Local demo samples remain available and saved live history was kept.' }
    const output = renderToStaticMarkup(<SourceHealthList selectedSources={['Hacker News']} health={[evicted]} />)
    const message = refreshResultMessage([evicted])

    expect(output).toContain('no saved live history is currently retained')
    expect(output).not.toContain('saved live history was kept')
    expect(message).toContain('No saved live history is currently retained for Hacker News')
    expect(message).not.toContain('Saved live history remains available')
  })
})
