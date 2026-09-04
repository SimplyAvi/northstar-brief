import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { refreshResultMessage, reselectedPublicSourceIds, resetReselectedSourceHealth, SourceHealthList, SourceSummary, visibleRefreshFeedback } from './App'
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
    const reset = resetReselectedSourceHealth(health, reselected)
    const summary = renderToStaticMarkup(<SourceSummary selectedSources={['arXiv']} health={reset} onOpen={() => {}} />)
    const preferences = renderToStaticMarkup(<SourceHealthList selectedSources={['arXiv']} health={reset} />)

    expect(summary).toContain('arXiv: Refresh pending')
    expect(summary).not.toContain('Sample fallback')
    expect(preferences).toContain('Historical last-known status: Sample fallback, checked Sep 3, 2026')
    expect(reselected).toEqual(['arxiv-ai'])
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

  it('hides refresh feedback when its source selection is no longer current', () => {
    const feedback = { sourceIds: ['hacker-news'], text: 'Hacker News used local sample fallback.' }
    expect(visibleRefreshFeedback(feedback, ['hacker-news'])).toBe(feedback.text)
    expect(visibleRefreshFeedback(feedback, ['arxiv-ai'])).toBe('')
    expect(visibleRefreshFeedback(feedback, [])).toBe('')
  })

  it('describes repeated live refreshes without claiming new insertions', () => {
    expect(refreshResultMessage([health[0]])).toContain('Articles were refreshed in local history')
    expect(refreshResultMessage([health[0]])).not.toContain('New articles')
  })
})
