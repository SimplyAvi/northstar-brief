export const DEFAULT_TIMES = ['08:30', '12:30']

export function parseTimes(input: unknown): string[] {
  const list = (Array.isArray(input) ? input : String(input ?? '').split(/[,\s]+/)).map((t) => String(t).trim()).filter(Boolean)
  const times = [...new Set(list)].sort()
  if (!times.length || times.length > 6) throw new Error('Give one to six posting times, such as 08:30 and 12:30')
  for (const t of times) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t)
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`"${t}" is not a time. Use 24-hour HH:MM.`)
  }
  return times.map((t) => { const [h, m] = t.split(':'); return `${h.padStart(2, '0')}:${m}` }).sort()
}

/** The next weekday slot after `now` (in the Mac's own time zone) that no scheduled post on the channel already holds. */
export function nextSlot(now: number, times: string[], taken: Set<number>): Date {
  for (let day = 0; day < 15; day++) {
    for (const t of times) {
      const [h, m] = t.split(':').map(Number)
      const slot = new Date(now)
      slot.setDate(slot.getDate() + day)
      slot.setHours(h, m, 0, 0)
      const weekday = slot.getDay()
      if (weekday === 0 || weekday === 6) continue
      if (slot.getTime() > now + 60_000 && !taken.has(slot.getTime())) return slot
    }
  }
  throw new Error('No free posting slot in the next two weeks')
}
