import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DraftSourceHealthList, pendingSourceIdsAfterSave, refreshContextAfterRepositoryReady, refreshContextAfterSourceSave, refreshContextWithFeedback, refreshResultMessage, reselectedPublicSourceIds, resetSourceHealthToPending, SourceHealthList, SourceSummary, visibleRefreshFeedback, type RefreshContext } from './App'
import type { SourceHealth } from './repository'

const health: SourceHealth[] = [
  { sourceId: 'hacker-news', sourceName: 'Hacker News', state: 'live', detail: '2 live articles fetched and stored in local history.', articleCount: 2, checkedAt: '2026-09-03T09:00:00.000Z', lastLiveAt: '2026-09-03T09:00:00.000Z' },
  { sourceId: 'arxiv-ai', sourceName: 'arXiv', state: 'fallback', detail: 'Local demo samples remain available.', articleCount: 0, checkedAt: '2026-09-03T09:00:00.000Z', lastLiveAt: null },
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
    const reset = resetSourceHealthToPending(health, reselected)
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
    let context: RefreshContext = { generation: 0, feedback: null }

    context = refreshContextWithFeedback(context, 0, 'Hacker News used local sample fallback.')
    expect(visibleRefreshFeedback(context.feedback, context.generation)).toBe('Hacker News used local sample fallback.')
    context = refreshContextAfterSourceSave(context, selected, deselected)
    context = refreshContextAfterSourceSave(context, deselected, selected)
    context = refreshContextWithFeedback(context, 0, 'Late feedback from the old configuration')

    expect(context.generation).toBe(2)
    expect(context.feedback).toBeNull()
    expect(visibleRefreshFeedback(context.feedback, context.generation)).toBe('')
    context = refreshContextWithFeedback(context, context.generation, 'Fresh feedback for the saved configuration')
    expect(visibleRefreshFeedback(context.feedback, context.generation)).toBe('Fresh feedback for the saved configuration')
  })

  it('advances the refresh generation when an eligible source is reprioritized', () => {
    const standard = { sources: ['Hacker News'], blockedSources: [], lowPrioritySources: [] }
    const lowerPriority = { ...standard, lowPrioritySources: ['Hacker News'] }
    const context = refreshContextAfterSourceSave({ generation: 3, feedback: null }, standard, lowerPriority)

    expect(context.generation).toBe(4)
  })

  it('marks the newly saved eligible configuration pending', () => {
    const previous = { sources: ['Hacker News', 'arXiv'], blockedSources: [], lowPrioritySources: [] }
    const next = { sources: ['Hacker News'], blockedSources: [], lowPrioritySources: [] }
    const reset = resetSourceHealthToPending(health, pendingSourceIdsAfterSave(previous, next))
    const output = renderToStaticMarkup(<SourceSummary selectedSources={next.sources} health={reset} onOpen={() => {}} />)

    expect(output).toContain('Hacker News: Refresh pending')
    expect(output).not.toContain('Hacker News: Live')
  })

  it('clears database-readiness feedback when the repository opens', () => {
    let context: RefreshContext = { generation: 0, feedback: null }
    context = refreshContextWithFeedback(context, 0, 'Your local database is still getting ready.', 'repository-readiness')

    context = refreshContextAfterRepositoryReady(context)

    expect(context.feedback).toBeNull()
  })

  it('describes repeated live refreshes without claiming new insertions', () => {
    expect(refreshResultMessage([health[0]])).toContain('Articles were refreshed in local history')
    expect(refreshResultMessage([health[0]])).not.toContain('New articles')
  })
})
