import { readFileSync } from 'node:fs'
import type { FeedFetcher } from './collector.ts'
import { SEGMENTS, type Segment } from './feeds.ts'
import type { Headline } from './store.ts'

const dir = new URL('./fixtures/', import.meta.url)
export const fixture = (name: string) => readFileSync(new URL(name, dir), 'utf8')

interface RecordedRun {
  model: string
  segments: Record<Segment, { hours: number; input: Array<{ src: string; title: string; desc: string; link: string; age_h: number }>; digest: unknown }>
  draft: { story: string; text: { x_post: string; linkedin_post: string } }
}
/** Real qwen3.8:27b output for every segment, with the numbered headlines it was given. */
export const recordedRun = (): RecordedRun => JSON.parse(fixture('model-run-qwen3.8-27b.json'))

export const recordedHeadlines = (segment: Segment, now: number): Headline[] =>
  recordedRun().segments[segment].input.map((h, index) => ({ index, source: h.src, title: h.title, snippet: h.desc, link: h.link, publishedAt: now - h.age_h * 3_600_000 }))

/** Serves the saved real feed bodies by URL; any other address answers 404, as a dead feed does. */
export const savedFeedFetcher: FeedFetcher = async (url) => {
  const files: Record<string, string> = {
    'https://feeds.bbci.co.uk/news/business/rss.xml': 'bbc-business.xml',
    'https://www.manufacturingdive.com/feeds/news/': 'manufacturing-dive.xml',
    'https://www.supplychaindive.com/feeds/news/': 'supply-chain-dive.xml',
    'https://nam.org/feed/': 'nam-news.xml',
    'https://www.census.gov/economic-indicators/indicator.xml': 'census.xml',
    'https://www.federalregister.gov/api/v1/documents.rss?conditions%5Bsignificant%5D=1': 'federal-register-significant.xml',
    'http://127.0.0.1:1200/twitter/user/ShopFloorNAM': 'nam-x.xml',
    'http://127.0.0.1:1200/twitter/user/Reuters': 'reuters-x.xml',
    'https://hnrss.org/frontpage': 'hnrss.xml',
    'https://www.sec.gov/news/pressreleases.rss': 'html-not-feed.html',
  }
  const file = files[url]
  return file ? { ok: true, status: 200, text: async () => fixture(file) } : { ok: false, status: 404, text: async () => '' }
}

export { SEGMENTS }
