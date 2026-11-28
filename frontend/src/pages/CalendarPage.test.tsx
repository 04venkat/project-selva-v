import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SlotBadge } from './CalendarPage'

// The seeded data marks every event as slot-enforced, so the walk-in branch is
// exercised here directly rather than through the API.
describe('SlotBadge', () => {
  it('badges slot-enforced days', () => {
    render(<SlotBadge required />)
    expect(screen.getByText(/Slot-enforced/)).toBeInTheDocument()
  })

  it('badges walk-in days', () => {
    render(<SlotBadge required={false} />)
    expect(screen.getByText('Walk-in')).toBeInTheDocument()
    expect(screen.queryByText(/Slot-enforced/)).not.toBeInTheDocument()
  })
})
