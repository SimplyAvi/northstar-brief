import { describe, expect, it } from 'vitest'
import { bundledFeeds, SEGMENTS } from './feeds.ts'
import { parseFeed } from './rss.ts'
import { fixture } from './fixtures.ts'

// Source: the task's goal names 35 NetNewsWire feeds plus 5 manufacturing feeds, X feeds through RSSHub, and the Federal Register significant-documents feed.
// The request to cover cybersecurity in the news and the summary adds 7 free cybersecurity feeds as their own segment.
describe('bundled feed list', () => {
  const feeds = bundledFeeds('http://127.0.0.1:1200')
  it('holds the 35 NetNewsWire feeds, 5 manufacturing feeds and 7 cybersecurity feeds with unique ids', () => {
    expect(feeds).toHaveLength(47)
    expect(feeds.filter((f) => f.segment === 'Manufacturing').map((f) => f.name)).toEqual(['Manufacturing Dive', 'Supply Chain Dive', 'NAM news', 'Census economic indicators', 'NAM (X)'])
    expect(feeds.filter((f) => f.segment === 'Cybersecurity').map((f) => f.name)).toEqual(['Cybersecurity Dive', 'Krebs on Security', 'BleepingComputer', 'The Hacker News', 'The Record', 'SecurityWeek', 'CISA advisories'])
    expect(new Set(feeds.map((f) => f.id)).size).toBe(47)
  })
  it('reads X feeds from RSSHub at the configured address and covers all eight segments', () => {
    expect(feeds.filter((f) => f.url.includes('/twitter/user/')).every((f) => f.url.startsWith('http://127.0.0.1:1200/'))).toBe(true)
    expect(new Set(feeds.map((f) => f.segment))).toEqual(new Set(SEGMENTS))
  })
  it('swaps the all-documents Federal Register feed for the significant-documents feed', () => {
    const register = feeds.filter((f) => f.url.includes('federalregister.gov'))
    expect(register.map((f) => f.url)).toEqual(['https://www.federalregister.gov/api/v1/documents.rss?conditions%5Bsignificant%5D=1'])
    expect(register[0].segment).toBe('Government policy')
  })
})

describe('feed parsing on saved real feeds', () => {
  it('reads RSS items from Manufacturing Dive with title, link, date and a plain-text snippet', () => {
    const items = parseFeed(fixture('manufacturing-dive.xml'))
    expect(items).toHaveLength(10)
    expect(items[0].title).toBe('DuPont acquiring Nelipak in $1.63B all-cash healthcare packaging deal')
    expect(items[0].link).toMatch(/^https:\/\/www\.manufacturingdive\.com\/news\/dupont-acquire-nelipak/)
    expect(items[0].publishedAt).toBeGreaterThan(0)
    expect(items[0].snippet).not.toMatch(/<[a-z]/)
  })
  it('reads X posts from RSSHub and points them at x.com', () => {
    const items = parseFeed(fixture('nam-x.xml'))
    expect(items).toHaveLength(5)
    expect(items[0].link).toBe('https://x.com/ShopFloorNAM/status/2135052739465928887')
  })
  it('rejects an HTML page that answered where a feed was expected', () => {
    expect(() => parseFeed(fixture('html-not-feed.html'))).toThrow('not an RSS or Atom feed')
  })
})
