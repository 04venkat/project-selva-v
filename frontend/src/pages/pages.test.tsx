import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HeritageOut, ShrineEventOut, SlotOut } from '../api/types'
import { jsonResponse } from '../test/fixtures'
import { CalendarPage } from './CalendarPage'
import { HeritagePage } from './HeritagePage'
import { HomePage } from './HomePage'
import { ManageBookingPage } from './ManageBookingPage'

// Pinned to 2026-12-01 06:20 IST (00:50 UTC). Only Date is faked, so userEvent's timers stay real.
const NOW = new Date('2026-12-01T00:50:00Z')

const slot = (over: Partial<SlotOut>): SlotOut => ({
  id: 0,
  slot_date: '2026-12-01',
  start_time: '06:00:00',
  end_time: '06:15:00',
  max_capacity: 6,
  booked_count: 0,
  available: 6,
  status: 'open',
  ...over,
})

const SLOTS: SlotOut[] = [
  slot({ id: 201, start_time: '06:00:00', end_time: '06:15:00', booked_count: 2, available: 4 }), // ended
  slot({ id: 202, start_time: '06:15:00', end_time: '06:30:00', booked_count: 6, available: 0 }), // full
  slot({ id: 203, start_time: '06:30:00', end_time: '06:45:00', booked_count: 0, available: 6 }), // free
]

const TUESDAY_EVENT: ShrineEventOut = {
  id: 1,
  event_date: '2026-12-01',
  title: 'Tuesday Darshan',
  lunar_tithi: null,
  description: 'Weekly darshan for Ganesha, with booked windows.',
  requires_slot_booking: true,
  ritual_schedule_json: {
    windows: [
      { start: '06:00', end: '09:00' },
      { start: '17:00', end: '20:00' },
    ],
    slot_minutes: 15,
  },
}

const WALK_IN_EVENT: ShrineEventOut = {
  id: 2,
  event_date: '2026-12-06',
  title: 'Open walk-in puja',
  lunar_tithi: null,
  description: 'No booking needed.',
  requires_slot_booking: false,
  ritual_schedule_json: null,
}

const HERITAGE: HeritageOut[] = [
  {
    section_key: 'founder-word',
    title: 'A Word from the Founder',
    subtitle: 'In the founder’s own voice',
    body_markdown: '> PLACEHOLDER: replace with the founder’s own words.',
    display_order: 1,
  },
  {
    section_key: 'history',
    title: 'How the Shrine Began',
    subtitle: 'The history of the shrine',
    body_markdown: '> PLACEHOLDER: replace with the verified history from the shrine committee.',
    display_order: 2,
  },
  {
    section_key: 'darshan-windows',
    title: 'Darshan Windows',
    subtitle: 'How visits are arranged',
    body_markdown: 'Darshan is offered in timed windows of fifteen minutes.',
    display_order: 3,
  },
]

const BOOKING = {
  booking_code: 'K7M2QXP9TA',
  status: 'confirmed',
  slot_id: 203,
  slot_date: '2026-12-01',
  start_time: '06:30:00',
  end_time: '06:45:00',
  devotee_name: 'Asha',
  contact_info: 'asha@example.com',
  party_size: 2,
  created_at: '2026-11-30T12:00:00Z',
}

const NOT_FOUND = { detail: 'No booking matches these details.' }

/** Routes each request by path, the way the backend would answer. */
function routeApi(overrides: { cancelled?: boolean } = {}) {
  return vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname
    const method = init?.method ?? 'GET'

    if (path === '/api/slots') {
      const from = url.searchParams.get('date_from')
      const to = url.searchParams.get('date_to')
      const rows = SLOTS.filter((s) => (!from || s.slot_date >= from) && (!to || s.slot_date <= to))
      return jsonResponse(200, rows)
    }
    if (path === '/api/shrine/events') {
      const month = url.searchParams.get('month')
      if (month === '2026-12') return jsonResponse(200, [TUESDAY_EVENT, WALK_IN_EVENT])
      return jsonResponse(200, [])
    }
    if (path === '/api/shrine/heritage') return jsonResponse(200, HERITAGE)
    if (path === '/api/bookings' && method === 'POST') return jsonResponse(201, { ...BOOKING, slot_id: 203 })
    if (path === `/api/bookings/${BOOKING.booking_code}` && method === 'GET') {
      // The server verifies the contact on lookup, and answers a mismatch the same way as an unknown code.
      if (url.searchParams.get('contact_info') !== BOOKING.contact_info) return jsonResponse(404, NOT_FOUND)
      return jsonResponse(200, overrides.cancelled ? { ...BOOKING, status: 'cancelled' } : BOOKING)
    }
    if (path === `/api/bookings/${BOOKING.booking_code}/cancel` && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { contact_info?: string }
      if (body.contact_info !== BOOKING.contact_info) return jsonResponse(404, NOT_FOUND)
      return jsonResponse(200, { ...BOOKING, status: 'cancelled' })
    }
    return jsonResponse(500, { detail: `unmocked ${method} ${path}` })
  })
}

let fetchMock: ReturnType<typeof routeApi>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fetchMock = routeApi()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('HomePage', () => {
  it('marks ended and full windows unavailable and opens the drawer for a free one', async () => {
    const user = userEvent.setup()
    render(<HomePage />)

    const ended = (await screen.findByText('Ended')).closest('button')
    expect(ended).toBeDisabled()

    const full = screen.getByText('Full').closest('button')
    expect(full).toBeDisabled()

    const free = screen.getByText('6 places free').closest('button')
    expect(free).toBeEnabled()
    await user.click(free!)
    expect(await screen.findByRole('dialog', { name: 'Book a darshan window' })).toBeInTheDocument()
  })

  it('shows the lunar highlight as today’s when the observance is today', async () => {
    render(<HomePage />)
    expect(await screen.findByText(/Today.s lunar highlight/)).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Tuesday Darshan' })).toBeInTheDocument()
  })

  it('reports the next aarti using IST, not the visitor’s zone', async () => {
    render(<HomePage />)
    // 06:20 IST: the next aarti is the morning one at 7:00 AM, still today.
    expect(await screen.findByText(/Next aarti: morning aarti at 7:00 AM \(provisional\)/)).toBeInTheDocument()
  })

  it('says tomorrow once the last aarti of the day has passed', async () => {
    vi.setSystemTime(new Date('2026-12-01T14:30:00Z')) // 20:00 IST, after the 19:00 aarti
    render(<HomePage />)
    expect(await screen.findByText(/Next aarti: morning aarti at 7:00 AM tomorrow/)).toBeInTheDocument()
  })

  it('defaults to the first day with a bookable window', async () => {
    render(<HomePage />)
    const tab = await screen.findByRole('tab', { name: /1 Dec/ })
    expect(tab).toHaveAttribute('aria-selected', 'true')
  })

  it('books a free window and shows the reference code', async () => {
    const user = userEvent.setup()
    render(<HomePage />)
    await user.click(await screen.findByText('6 places free').then((el) => el.closest('button')!))

    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Asha')
    await user.type(within(dialog).getByLabelText('Phone or email'), 'asha@example.com')
    await user.click(within(dialog).getByRole('button', { name: 'Confirm booking' }))

    expect(await within(dialog).findByTestId('booking-code')).toHaveTextContent('K7M2QXP9TA')
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect((post![1]!.headers as Record<string, string>)['Idempotency-Key']).toBeTruthy()
  })

  it('closes the drawer with an exit, not an instant unmount', async () => {
    const user = userEvent.setup()
    render(<HomePage />)
    await user.click(await screen.findByText('6 places free').then((el) => el.closest('button')!))
    const dialog = await screen.findByRole('dialog')

    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    // Still mounted during the exit...
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // ...and gone once it has finished.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(), { timeout: 1000 })
  })
})

describe('CalendarPage', () => {
  it('badges slot-enforced and walk-in days and shows the window times', async () => {
    render(<CalendarPage />)
    expect(await screen.findByRole('heading', { name: 'December 2026' })).toBeInTheDocument()
    expect(await screen.findByText('Windows: 6:00 AM to 9:00 AM and 5:00 PM to 8:00 PM')).toBeInTheDocument()
    expect(screen.getAllByText(/Slot-enforced/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Walk-in').length).toBeGreaterThan(0)
  })

  it('fetches the next month when asked', async () => {
    const user = userEvent.setup()
    render(<CalendarPage />)
    await screen.findByText('Tuesday Darshan')
    await user.click(screen.getByRole('button', { name: 'Next month' }))
    expect(await screen.findByText('No observances are listed for this month.')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('month=2027-01'))).toBe(true)
  })
})

describe('HeritagePage', () => {
  it('shows the founder quote and marks both placeholder entries', async () => {
    render(<HeritagePage />)
    expect(await screen.findByText(/replace with the founder/)).toBeInTheDocument()
    expect(screen.getAllByText('Placeholder').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('Darshan is offered in timed windows of fifteen minutes.')).toBeInTheDocument()
  })

  it('renders the visiting etiquette section', async () => {
    render(<HeritagePage />)
    expect(await screen.findByRole('heading', { name: 'Visiting etiquette' })).toBeInTheDocument()
    expect(screen.getByText('Booking a darshan window')).toBeInTheDocument()
  })
})

describe('ManageBookingPage', () => {
  it('shows a mismatch when the contact does not match, then cancels and reports the released places', async () => {
    const user = userEvent.setup()
    render(<ManageBookingPage />)

    await user.type(screen.getByLabelText('Booking reference'), 'k7m2qxp9ta')
    await user.type(screen.getByLabelText('Phone or email'), 'someone@else.example')
    await user.click(screen.getByRole('button', { name: 'Find booking' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('could not find a booking')
    expect(fetchMock.mock.calls.at(-1)![0]).toContain('contact_info=someone%40else.example')

    const contact = screen.getByLabelText('Phone or email')
    await user.clear(contact)
    await user.type(contact, 'asha@example.com')
    await user.click(screen.getByRole('button', { name: 'Find booking' }))
    expect(await screen.findByText('K7M2QXP9TA')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancel booking' }))
    await user.click(screen.getByRole('button', { name: 'Yes, cancel' }))

    expect(await screen.findByText('Booking cancelled')).toBeInTheDocument()
    expect(screen.getByText(/Your 2 places are back in the pool/)).toBeInTheDocument()
    expect(screen.getByText(/6 places now free/)).toBeInTheDocument()
    const cancelCall = fetchMock.mock.calls.find(([u, init]) => String(u).endsWith('/cancel') && init?.method === 'POST')
    expect(JSON.parse(String(cancelCall![1]!.body))).toEqual({ contact_info: 'asha@example.com' })
  })

  it('does not offer cancel for an already cancelled booking', async () => {
    const user = userEvent.setup()
    fetchMock = routeApi({ cancelled: true })
    vi.stubGlobal('fetch', fetchMock)
    render(<ManageBookingPage />)

    await user.type(screen.getByLabelText('Booking reference'), 'K7M2QXP9TA')
    await user.type(screen.getByLabelText('Phone or email'), 'asha@example.com')
    await user.click(screen.getByRole('button', { name: 'Find booking' }))

    expect(await screen.findByText('cancelled')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel booking' })).not.toBeInTheDocument()
  })
})
