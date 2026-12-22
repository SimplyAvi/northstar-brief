import { readFileSync } from 'node:fs'
import { decodeEntities } from './rss.ts'

export const SEGMENTS = ['News', 'Business and markets', 'AI and tech', 'Government policy', 'Jobs and economy', 'Startups', 'Manufacturing', 'Cybersecurity'] as const
export type Segment = (typeof SEGMENTS)[number]

export interface Feed {
  id: string
  name: string
  url: string
  segment: Segment
  custom?: boolean
}

const folderSegments: Record<string, Segment> = {
  'General news': 'News',
  'Finance and markets': 'Business and markets',
  'AI and tech industry': 'AI and tech',
  'Government regulation': 'Government policy',
  'Jobs and economy': 'Jobs and economy',
  Startups: 'Startups',
  Manufacturing: 'Manufacturing',
}

// The digest uses the significant-documents feed: about 5 a day instead of 117 routine notices.
const FEDERAL_REGISTER_ALL = 'https://www.federalregister.gov/api/v1/documents.rss'
const FEDERAL_REGISTER_SIGNIFICANT = `${FEDERAL_REGISTER_ALL}?conditions%5Bsignificant%5D=1`

export const manufacturingFeeds = (rsshub: string): Feed[] => [
  { id: 'manufacturing-dive', name: 'Manufacturing Dive', url: 'https://www.manufacturingdive.com/feeds/news/', segment: 'Manufacturing' },
  { id: 'supply-chain-dive', name: 'Supply Chain Dive', url: 'https://www.supplychaindive.com/feeds/news/', segment: 'Manufacturing' },
  { id: 'nam-news', name: 'NAM news', url: 'https://nam.org/feed/', segment: 'Manufacturing' },
  { id: 'census-economic-indicators', name: 'Census economic indicators', url: 'https://www.census.gov/economic-indicators/indicator.xml', segment: 'Manufacturing' },
  { id: 'nam-x', name: 'NAM (X)', url: `${rsshub}/twitter/user/ShopFloorNAM`, segment: 'Manufacturing' },
]

// No X accounts here: X reads go through RSSHub's shared guest budget (about 50 per 15 minutes), which the bundled X feeds already use.
export const cybersecurityFeeds = (): Feed[] => [
  { id: 'cybersecurity-dive', name: 'Cybersecurity Dive', url: 'https://www.cybersecuritydive.com/feeds/news/', segment: 'Cybersecurity' },
  { id: 'krebs-on-security', name: 'Krebs on Security', url: 'https://krebsonsecurity.com/feed/', segment: 'Cybersecurity' },
  { id: 'bleepingcomputer', name: 'BleepingComputer', url: 'https://www.bleepingcomputer.com/feed/', segment: 'Cybersecurity' },
  { id: 'the-hacker-news', name: 'The Hacker News', url: 'https://feeds.feedburner.com/TheHackersNews', segment: 'Cybersecurity' },
  { id: 'the-record', name: 'The Record', url: 'https://therecord.media/feed/', segment: 'Cybersecurity' },
  { id: 'securityweek', name: 'SecurityWeek', url: 'https://www.securityweek.com/feed/', segment: 'Cybersecurity' },
  { id: 'cisa-advisories', name: 'CISA advisories', url: 'https://www.cisa.gov/cybersecurity-advisories/all.xml', segment: 'Cybersecurity' },
]

export function feedId(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 80)
}

export function parseOpml(opml: string, rsshub: string): Feed[] {
  const feeds: Feed[] = []
  for (const folder of opml.matchAll(/<outline\b(?![^>]*xmlUrl)[^>]*?text="([^"]*)"[^>]*>([\s\S]*?)<\/outline>/g)) {
    const segment = folderSegments[decodeEntities(folder[1])]
    if (!segment) continue
    for (const feed of folder[2].matchAll(/<outline\b[^>]*?xmlUrl="([^"]+)"[^>]*?>/g)) {
      const tagText = feed[0]
      const name = decodeEntities(/\btext="([^"]*)"/.exec(tagText)?.[1] ?? feed[1])
      let url = decodeEntities(feed[1]).replace(/^http:\/\/localhost:1200/, rsshub)
      if (url === FEDERAL_REGISTER_ALL) url = FEDERAL_REGISTER_SIGNIFICANT
      feeds.push({ id: feedId(url), name: url === FEDERAL_REGISTER_SIGNIFICANT ? 'Federal Register: significant documents' : name, url, segment })
    }
  }
  return feeds
}

export function bundledFeeds(rsshub: string, opmlPath = new URL('./subscriptions.opml', import.meta.url)): Feed[] {
  return [...parseOpml(readFileSync(opmlPath, 'utf8'), rsshub), ...manufacturingFeeds(rsshub), ...cybersecurityFeeds()]
}
