import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SourceHealthList, SourceSummary } from './App'
import type { SourceHealth } from './repository'

const health: SourceHealth[] = [
  { sourceId: 'hacker-news', sourceName: 'Hacker News', state: 'live', detail: '2 live articles added to local history.', articleCount: 2, checkedAt: '2026-09-03T09:00:00.000Z', lastLiveAt: '2026-09-03T09:00:00.000Z' },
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

  it('separates configured status from preferences without an adapter', () => {
    const output = renderToStaticMarkup(<SourceHealthList selectedSources={['Reuters', 'Hacker News']} health={health} />)
    expect(output).toContain('Hacker News')
    expect(output).toContain('Live')
    expect(output).toContain('Saved preference only - no public adapter yet: Reuters')
    expect(output).not.toContain('arXiv')
  })
})
