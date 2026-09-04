/**
 * A stored article link is an external navigation boundary. Keep the allowlist
 * deliberately small so a feed cannot turn the dashboard into a script or a
 * credential-bearing navigation surface.
 */
export function safeWebUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = new URL(value.trim())
    if (!['http:', 'https:'].includes(url.protocol)) return null
    if (!url.hostname || url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}
