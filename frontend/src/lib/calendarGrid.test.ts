import { describe, expect, it } from 'vitest'
import { firstBookableDay, monthCells, observanceLabel } from './calendarGrid'

describe('monthCells', () => {
  it('starts December 2026 on a Tuesday, Sunday-first', () => {
    const cells = monthCells('2026-12')
    expect(cells.slice(0, 2)).toEqual([null, null])
    expect(cells[2]).toBe('2026-12-01')
    expect(cells.filter(Boolean)).toHaveLength(31)
  })

  it('pads to whole weeks', () => {
    expect(monthCells('2026-12').length % 7).toBe(0)
    expect(monthCells('2027-02').length % 7).toBe(0)
  })

  it('handles a month that starts on Sunday with no leading blanks', () => {
    // 2026-11-01 is a Sunday.
    expect(monthCells('2026-11')[0]).toBe('2026-11-01')
  })
})

describe('observanceLabel', () => {
  it('shortens titles to their observance name', () => {
    expect(observanceLabel('Sankatahara Chaturthi')).toBe('Sankatahara')
    expect(observanceLabel('Purnima')).toBe('Purnima')
    expect(observanceLabel('Amavasya')).toBe('Amavasya')
    expect(observanceLabel('Vinayaka Chaturthi')).toBe('Vinayaka')
  })
})

describe('firstBookableDay', () => {
  it('skips past days and days without windows', () => {
    const cells = monthCells('2026-12')
    const windows = new Set(['2026-12-01', '2026-12-02', '2026-12-05'])
    expect(firstBookableDay(cells, '2026-12-02', windows)).toBe('2026-12-02')
    expect(firstBookableDay(cells, '2026-12-03', windows)).toBe('2026-12-05')
    expect(firstBookableDay(cells, '2026-12-31', windows)).toBeNull()
  })
})
