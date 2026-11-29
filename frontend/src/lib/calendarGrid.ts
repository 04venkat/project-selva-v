/** Pure helpers for the booking calendar grid. Calendar arithmetic only, no timezone. */

/** Month cells in Sunday-first order. Padding cells are null; days are YYYY-MM-DD. */
export function monthCells(month: string): (string | null)[] {
  const [y, m] = month.split('-').map(Number)
  const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay()
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const cells: (string | null)[] = Array.from({ length: lead }, () => null)
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(`${month}-${String(d).padStart(2, '0')}`)
  }
  while (cells.length % 7 !== 0) cells.push(null)
  return cells
}

const KNOWN_OBSERVANCES = ['Sankatahara', 'Vinayaka', 'Purnima', 'Amavasya'] as const

/** Short label for a cell, e.g. "Sankatahara Chaturthi" becomes "Sankatahara". */
export function observanceLabel(title: string): string {
  return KNOWN_OBSERVANCES.find((k) => title.startsWith(k)) ?? title.split(' ')[0]
}

/** Earliest day in the month that can be booked: not before today, and has windows. */
export function firstBookableDay(cells: (string | null)[], today: string, daysWithWindows: Set<string>): string | null {
  for (const iso of cells) {
    if (iso && iso >= today && daysWithWindows.has(iso)) return iso
  }
  return null
}
