export const morningSynopsis = "Good morning. Risk appetite is steady, but the signal is narrowing: semiconductor leadership remains intact while rates keep pressure on long-duration growth. Watch the 10-year yield, today's cloud earnings read-through, and the first policy headlines out of Washington."

export const marketRows = [
  { label: 'S&P 500 futures', value: '5,246.25', change: '+0.34%', tone: 'positive', trend: 'Futures gaining', announcement: 'S&P 500 futures are gaining 0.34 percent.' },
  { label: 'Nasdaq futures', value: '18,508.10', change: '+0.58%', tone: 'positive', trend: 'Tech bid', announcement: 'Nasdaq futures are gaining 0.58 percent.' },
  { label: '10Y Treasury', value: '4.22%', change: '+3 bps', tone: 'caution', trend: 'Rates rising', announcement: 'The 10 year Treasury yield is up 3 basis points, a caution signal.' },
  { label: 'VIX', value: '14.8', change: '−4.1%', tone: 'positive', trend: 'Volatility easing', announcement: 'The VIX is down 4.1 percent, meaning volatility is easing.' },
]

export const technologyItems = [
  { title: 'Inference demand is shifting the bottleneck from chips to power', source: 'Semiconductor desk', tag: 'Infrastructure', detail: 'Data-center power contracts are becoming a more useful lead indicator than GPU allocations.' },
  { title: 'Open-weight model releases sharpen enterprise build-versus-buy', source: 'AI signal', tag: 'Models', detail: 'The important question is operating cost at production scale, not leaderboard position.' },
  { title: 'Security teams are treating agent permissions as an identity problem', source: 'Developer radar', tag: 'Cybersecurity', detail: 'Watch for policy tooling that verifies tool access before autonomous tasks run.' },
]

export const worldItems = [
  { region: 'Washington', title: 'Trade language returns to the policy calendar', detail: 'No new action in this sample brief. Track affected chip and industrial supply chains.' },
  { region: 'Europe', title: 'Energy prices remain contained', detail: 'The energy complex is calm, lowering near-term inflation pressure.' },
  { region: 'Asia', title: 'Export data keeps hardware demand in focus', detail: 'Evidence remains mixed, so treat this as a confirmation signal rather than a thesis change.' },
]

export const dayPlan = [
  { time: '08:30', title: 'Read the macro release', note: 'Set a 15 minute decision window after the print.', kind: 'now' },
  { time: '10:00', title: 'Product strategy review', note: 'Bring the AI infrastructure signal and budget scenarios.', kind: 'meeting' },
  { time: '13:30', title: 'Deep work: Q4 narrative', note: '90 minute focus block suggested by your calendar.', kind: 'focus' },
]

export const watchlist = [
  { ticker: 'NVDA', price: '$128.42', change: '+1.8%', note: 'Power-supply constraints are the second-order watch.' },
  { ticker: 'MSFT', price: '$415.10', change: '+0.6%', note: 'Cloud commentary remains the key AI demand read-through.' },
  { ticker: 'SPY', price: '$522.42', change: '+0.3%', note: 'Breadth is improving, but not yet broad.' },
]

export interface WatchlistItem {
  ticker: string
  price: string
  change: string
  note: string
}

export function buildWatchlist(tickers: string[]): WatchlistItem[] {
  const selected = [...new Set(tickers.map((ticker) => ticker.trim().toUpperCase()).filter(Boolean))]
  const visible = selected.length ? selected.slice(0, 4) : watchlist.map((item) => item.ticker)
  return visible.map((ticker) => watchlist.find((item) => item.ticker === ticker) ?? {
    ticker,
    price: 'No sample quote',
    change: 'Profile added',
    note: 'Saved to your local profile. A live market feed is not connected.',
  })
}

export const historyItems = [
  { date: 'Yesterday', title: 'Rate sensitivity returns to the morning brief', meta: 'Markets · 6 min listen' },
  { date: 'Tue, Sep 1', title: 'AI infrastructure: the power constraint', meta: 'Technology · 8 min listen' },
  { date: 'Mon, Aug 31', title: 'Policy signals and industrial exposure', meta: 'World · 7 min listen' },
]
