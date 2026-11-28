const hour = 3_600_000

export function hoursSinceContact(lastContactAt?: string | null) {
  const timestamp = lastContactAt ? Date.parse(lastContactAt) : NaN
  return Number.isFinite(timestamp) ? Math.max(0, Date.now() - timestamp) / hour : null
}

export function contactUrgency(hours: number | null) {
  if (hours === null) return 'unknown'
  if (hours > 120) return 'cold'
  if (hours > 72) return 'late'
  if (hours > 24) return 'attention'
  return 'current'
}
