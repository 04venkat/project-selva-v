import { describe, expect, it } from 'vitest'
import { addDays, formatClock, isWindowPast, shiftMonth, shrineNow } from './time'

describe('shrine time', () => {
  it('reports the IST date even when UTC is still the previous day', () => {
    // 2026-11-28 01:00 IST is 2026-11-27 19:30 UTC.
    const now = shrineNow(new Date('2026-11-27T19:30:00Z'))
    expect(now).toEqual({ date: '2026-11-28', time: '01:00' })
  })

  it('does calendar arithmetic without timezone drift', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2027-01', -1)).toBe('2026-12')
  })

  it('formats clock times', () => {
    expect(formatClock('06:00:00')).toBe('6:00 AM')
    expect(formatClock('12:30:00')).toBe('12:30 PM')
    expect(formatClock('19:05:00')).toBe('7:05 PM')
  })

  it('treats a window as past once its end time has passed on that date', () => {
    const now = { date: '2026-12-01', time: '06:20' }
    expect(isWindowPast('2026-12-01', '06:15:00', now)).toBe(true)
    expect(isWindowPast('2026-12-01', '06:30:00', now)).toBe(false)
    expect(isWindowPast('2026-11-30', '23:00:00', now)).toBe(true)
    expect(isWindowPast('2026-12-02', '06:15:00', now)).toBe(false)
  })
})
