export interface FeedItem {
  id: string
  title: string
  link: string
  publishedAt: number | null
  snippet: string
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026' }

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (name[0] === '#') {
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match
    }
    return entities[name.toLowerCase()] ?? match
  })
}

function unwrap(raw: string): string {
  const cdata = /<!\[CDATA\[([\s\S]*?)\]\]>/g
  let hadCdata = false
  const withoutCdata = raw.replace(cdata, (_m, inner: string) => { hadCdata = true; return inner })
  return hadCdata ? withoutCdata : decodeEntities(raw)
}

export function stripHtml(html: string): string {
  return decodeEntities(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function tag(block: string, name: string): string | null {
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block)
  return match ? unwrap(match[1]).trim() : null
}

function atomLink(block: string): string | null {
  const links = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)].map((m) => m[1])
  const alternate = links.find((attrs) => !/rel=["'](?!alternate)/i.test(attrs)) ?? links[0]
  const href = alternate ? /href=["']([^"']+)["']/i.exec(alternate) : null
  return href ? decodeEntities(href[1]) : null
}

function parseDate(value: string | null): number | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : time
}

/** Throws when the body is not an RSS or Atom feed, so an HTML error page is recorded as a failed source. */
export function parseFeed(xml: string): FeedItem[] {
  if (!/<(rss|feed|rdf:RDF)\b/i.test(xml)) throw new Error('Response is not an RSS or Atom feed')
  const blocks = [...xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => m[2])
  const items: FeedItem[] = []
  for (const block of blocks) {
    const title = stripHtml(tag(block, 'title') ?? '')
    const link = (tag(block, 'link') || atomLink(block) || '').trim()
    if (!title || !link) continue
    const id = (tag(block, 'guid') || tag(block, 'id') || link).trim()
    const body = tag(block, 'description') ?? tag(block, 'summary') ?? tag(block, 'content:encoded') ?? tag(block, 'content') ?? ''
    items.push({
      id,
      title,
      link,
      publishedAt: parseDate(tag(block, 'pubDate') ?? tag(block, 'published') ?? tag(block, 'updated') ?? tag(block, 'dc:date')),
      snippet: stripHtml(body).slice(0, 300),
    })
  }
  return items
}
