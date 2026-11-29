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
  // A later day, for the date-selection test. Its first window is full, so the first bookable one is second.
  slot({ id: 301, slot_date: '2026-12-06', start_time: '06:00:00', end_time: '06:15:00', booked_count: 6, available: 0 }),
  slot({ id: 302, slot_date: '2026-12-06', start_time: '06:15:00', end_time: '06:30:00' }),
]

// Observances as the seed now writes them: no weekly Tuesday events.
const SANKATAHARA_EVENT: ShrineEventOut = {
  id: 1,
  event_date: '2026-12-01',
  title: 'Sankatahara Chaturthi',
  lunar_tithi: 'Krishna Chaturthi',
  description: 'Krishna Chaturthi, observed with a fast that is broken after moonrise.',
  requires_slot_booking: true,
  ritual_schedule_json: { moment: 'moonrise', moment_ist: '20:22' },
}

const PURNIMA_EVENT: ShrineEventOut = {
  id: 2,
  event_date: '2026-12-06',
  title: 'Purnima',
  lunar_tithi: 'Purnima',
  description: 'Full-moon day. Walk-in visitors are welcome without a booking.',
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
      if (month === '2026-12') return jsonResponse(200, [SANKATAHARA_EVENT, PURNIMA_EVENT])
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

/** jsdom has no layout. Each slot is given an offset of 60px per position in its list, and
 * the list's scrollTop is kept as a plain number, so the positioning can be asserted.
 */
function mockSlotOffsets() {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  const originalOffsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
  const originalScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
  const offsetOf = (id: string) => {
    const el = document.querySelector<HTMLElement>(`[data-slot-id="${id}"]`)
    if (!el) throw new Error(`no slot ${id}`)
    return 60 * Array.from(el.parentElement!.children).indexOf(el)
  }
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      const id = this.getAttribute('data-slot-id')
      if (!id) return 0
      return 60 * Array.from(this.parentElement!.children).indexOf(this)
    },
  })
  const store = new WeakMap<Element, number>()
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      return store.get(this) ?? 0
    },
    set(this: Element, v: number) {
      store.set(this, v)
    },
  })
  return {
    offsetOf,
    restore() {
      if (originalOffsetTop) Object.defineProperty(HTMLElement.prototype, 'offsetTop', originalOffsetTop)
      else delete proto.offsetTop
      if (originalScrollTop) Object.defineProperty(Element.prototype, 'scrollTop', originalScrollTop)
    },
  }
}

function slotList(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-slot-id]')!
  return el.parentElement!.parentElement!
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

    const free = screen.getByText(/6 places free/).closest('button')
    expect(free).toBeEnabled()
    await user.click(free!)
    expect(await screen.findByRole('dialog', { name: 'Book a darshan window' })).toBeInTheDocument()
  })

  it('shows the lunar highlight as today’s when the observance is today', async () => {
    render(<HomePage />)
    expect(await screen.findByText(/Today.s lunar highlight/)).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Sankatahara Chaturthi' })).toBeInTheDocument()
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

  it('defaults the calendar to the first bookable day and marks observance days', async () => {
    render(<HomePage />)
    const day = await screen.findByRole('button', { name: /Tuesday, 1 December 2026, Sankatahara Chaturthi/ })
    expect(day).toHaveAttribute('aria-pressed', 'true')
    expect(day).toHaveAttribute('title', 'Sankatahara Chaturthi')
    expect(screen.getByRole('button', { name: /Sunday, 6 December 2026, Purnima/ })).toBeInTheDocument()
  })

  it('marks the earliest open window on the chosen day, skipping ended ones', async () => {
    render(<HomePage />)
    expect(await screen.findByText(/Next available/)).toBeInTheDocument()
    const next = screen.getByText(/Next available/).closest('button')
    expect(next).toHaveTextContent('6:30 AM')
  })

  it('keeps ended windows above the first bookable one and scrolls the list to it on load', async () => {
    const offsets = mockSlotOffsets()
    try {
      render(<HomePage />)
      await screen.findByText(/Next available/)
      const list = slotList()
      // The ended window (201) is still rendered, above the first bookable window (203).
      const ids = Array.from(list.querySelectorAll('[data-slot-id]')).map((el) => el.getAttribute('data-slot-id'))
      expect(ids).toEqual(['201', '202', '203'])
      expect(list.scrollTop).toBe(offsets.offsetOf('203'))
      expect(list.scrollTop).toBeGreaterThan(0)
    } finally {
      offsets.restore()
    }
  })

  it('repositions on date selection, without scrolling the page, and then leaves scrolling to the visitor', async () => {
    const user = userEvent.setup()
    const offsets = mockSlotOffsets()
    const windowScroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    try {
      render(<HomePage />)
      await screen.findByText(/Next available/)
      const list = slotList()
      expect(list.scrollTop).toBe(offsets.offsetOf('203'))

      // The visitor scrolls up to see the ended windows. Nothing snaps them back.
      list.scrollTop = 0
      await new Promise((r) => setTimeout(r, 10))
      expect(list.scrollTop).toBe(0)

      await user.click(screen.getByRole('button', { name: /Sunday, 6 December 2026/ }))
      await screen.findByRole('button', { name: /6:00 AM/ })
      expect(offsets.offsetOf('302')).toBe(60)
      await waitFor(() => expect(slotList().scrollTop).toBe(offsets.offsetOf('302')))
      expect(windowScroll).not.toHaveBeenCalled()
      expect(window.scrollY).toBe(0)
    } finally {
      windowScroll.mockRestore()
      offsets.restore()
    }
  })

  it('never scrolls the page when the month changes', async () => {
    const user = userEvent.setup()
    const windowScroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    // jsdom does not implement scrollIntoView, so install a spy for the test only.
    const elementProto = Element.prototype as unknown as { scrollIntoView?: () => void }
    const scrollIntoView = vi.fn()
    elementProto.scrollIntoView = scrollIntoView
    try {
      render(<HomePage />)
      await screen.findByRole('button', { name: /Tuesday, 1 December 2026/ })
      await user.click(screen.getByRole('button', { name: 'Next' }))
      await screen.findByRole('button', { name: /Friday, 1 January 2027/ })
      await user.click(screen.getByRole('button', { name: 'Previous' }))
      await screen.findByRole('button', { name: /Tuesday, 1 December 2026/ })
      expect(windowScroll).not.toHaveBeenCalled()
      expect(scrollIntoView).not.toHaveBeenCalled()
    } finally {
      windowScroll.mockRestore()
      delete elementProto.scrollIntoView
    }
  })

  it('keeps the calendar on screen while another month loads, so the page does not jump', async () => {
    const user = userEvent.setup()
    render(<HomePage />)
    await screen.findByRole('button', { name: /Tuesday, 1 December 2026/ })
    await user.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.queryByText('Loading the month…')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Friday, 1 January 2027/ })).toBeInTheDocument()
  })

  it('disables days with no windows', async () => {
    render(<HomePage />)
    const noWindows = await screen.findByRole('button', { name: /Wednesday, 2 December 2026, no windows/ })
    expect(noWindows).toBeDisabled()
  })

  it('books a free window and shows the reference code', async () => {
    const user = userEvent.setup()
    render(<HomePage />)
    await user.click(await screen.findByText(/6 places free/).then((el) => el.closest('button')!))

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
    await user.click(await screen.findByText(/6 places free/).then((el) => el.closest('button')!))
    const dialog = await screen.findByRole('dialog')

    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    // Still mounted during the exit...
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // ...and gone once it has finished.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(), { timeout: 1000 })
  })
})

describe('CalendarPage', () => {
  it('badges slot-enforced and walk-in days', async () => {
    render(<CalendarPage />)
    expect(await screen.findByRole('heading', { name: 'December 2026' })).toBeInTheDocument()
    expect(await screen.findByText('Sankatahara Chaturthi')).toBeInTheDocument()
    expect(screen.getAllByText(/Slot-enforced/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Walk-in').length).toBeGreaterThan(0)
  })

  it('fetches the next month when asked', async () => {
    const user = userEvent.setup()
    render(<CalendarPage />)
    await screen.findByText('Sankatahara Chaturthi')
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
