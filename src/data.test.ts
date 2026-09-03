import { describe, expect, it } from 'vitest'
import { buildWatchlist } from './data'

describe('buildWatchlist', () => {
  it('uses profile tickers and identifies names without local sample pricing', () => {
    expect(buildWatchlist(['nvda', 'amd', 'NVDA'])).toEqual([
      expect.objectContaining({ ticker: 'NVDA', price: '$128.42' }),
      expect.objectContaining({ ticker: 'AMD', price: 'No sample quote', change: 'Profile added' }),
    ])
  })
})
