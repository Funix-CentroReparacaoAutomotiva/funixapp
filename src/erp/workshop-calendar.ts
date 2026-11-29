const DAY = 86_400_000

export const localWorkshopDay = (iso: string) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(iso))

function calendarDate(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
  const date = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === value ? date : NaN
}

/** Monday-aligned calendar. Keep seven columns, but no dates after delivery. */
export function calendarWeeks(start: string, end: string): (string | null)[][] {
  const first = calendarDate(start), last = calendarDate(end)
  // Match the MVP planner's maximum window, including its inclusive last day.
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first || last - first > 366 * DAY) return []
  const monday = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY
  const weeks: (string | null)[][] = []
  for (let day = monday; day <= last; day += 7 * DAY) {
    weeks.push(Array.from({ length: 7 }, (_, index) => {
      const date = day + index * DAY
      return date <= last ? new Date(date).toISOString().slice(0, 10) : null
    }))
  }
  return weeks
}
