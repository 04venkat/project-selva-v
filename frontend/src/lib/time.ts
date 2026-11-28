/**
 * Shrine time is Indian Standard Time, wherever the visitor is.
 *
 * Why not `toISOString().slice(0, 10)` or local `Date` methods: the UTC date is
 * wrong before 05:30 IST, and a visitor abroad would see the wrong "today".
 */
export const SHRINE_TZ = 'Asia/Kolkata'

const partsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: SHRINE_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export interface ShrineNow {
  date: string // YYYY-MM-DD in IST
  time: string // HH:MM in IST
}

export function shrineNow(at: Date = new Date()): ShrineNow {
  const parts = Object.fromEntries(partsFormatter.formatToParts(at).map((p) => [p.type, p.value]))
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  }
}

/** Add days to a YYYY-MM-DD string using calendar arithmetic (no timezone). */
export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return dt.toISOString().slice(0, 10)
}

export function monthOf(isoDate: string): string {
  return isoDate.slice(0, 7)
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`
}

/** "06:00:00" -> "6:00 AM". */
export function formatClock(hhmmss: string): string {
  const [h, m] = hhmmss.split(':').map(Number)
  const period = h >= 12 ? 'PM' : 'AM'
  const hour12 = h % 12 === 0 ? 12 : h % 12
  return `${hour12}:${String(m).padStart(2, '0')} ${period}`
}

/** "2026-12-01" -> "Tue 1 Dec". Calendar parts only, so no timezone shift. */
export function formatDayLabel(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
}

export function formatLongDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

/** A window is past when its end time, on its date, is at or before the IST now. */
export function isWindowPast(slotDate: string, endTime: string, now: ShrineNow): boolean {
  if (slotDate < now.date) return true
  if (slotDate > now.date) return false
  return endTime.slice(0, 5) <= now.time
}
