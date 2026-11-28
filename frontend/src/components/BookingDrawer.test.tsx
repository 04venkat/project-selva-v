import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { booking, jsonResponse, slot } from '../test/fixtures'
import { BookingDrawer } from './BookingDrawer'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function keyOf(call: number, fetchMock: ReturnType<typeof vi.fn>): string {
  const init = fetchMock.mock.calls[call][1] as RequestInit
  return (init.headers as Record<string, string>)['Idempotency-Key']
}

function renderDrawer() {
  const onChanged = vi.fn()
  const onClose = vi.fn()
  const result = render(<BookingDrawer slot={slot} onClose={onClose} onChanged={onChanged} />)
  return { ...result, onChanged, onClose }
}

async function fill(user: ReturnType<typeof userEvent.setup>, name = 'Asha', contact = 'asha@example.com') {
  await user.type(screen.getByLabelText('Name'), name)
  await user.type(screen.getByLabelText('Phone or email'), contact)
}

describe('BookingDrawer idempotency', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends a UUID Idempotency-Key with the booking', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(201, booking))
    const user = userEvent.setup()
    renderDrawer()
    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))

    await waitFor(() => expect(screen.getByTestId('booking-code')).toHaveTextContent(booking.booking_code))
    expect(keyOf(0, fetchMock)).toMatch(UUID)
  })

  it('reuses the same key when the network fails and the user retries the same body', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(jsonResponse(201, booking))
    const user = userEvent.setup()
    renderDrawer()
    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/not confirmed yet/i)

    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(keyOf(0, fetchMock)).toBe(keyOf(1, fetchMock))
  })

  it('generates a new key after the form is edited following a failure', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(jsonResponse(201, booking))
    const user = userEvent.setup()
    renderDrawer()
    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    await screen.findByRole('alert')

    await user.type(screen.getByLabelText('Name'), ' Rao')
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(keyOf(1, fetchMock)).toMatch(UUID)
    expect(keyOf(1, fetchMock)).not.toBe(keyOf(0, fetchMock))
  })

  it('a remounted drawer starts a new attempt with a new key', async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, booking))
    const user = userEvent.setup()

    const first = renderDrawer()
    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    await screen.findByTestId('booking-code')
    first.unmount()

    renderDrawer()
    await fill(user, 'Asha', 'asha@example.com')
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(keyOf(0, fetchMock)).toMatch(UUID)
    expect(keyOf(1, fetchMock)).toMatch(UUID)
    expect(keyOf(1, fetchMock)).not.toBe(keyOf(0, fetchMock))
  })

  it('maps a full window to a clear message and refreshes capacity', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, { detail: { error: 'slot_full', message: 'This darshan window is full.', available: 1 } }),
    )
    const user = userEvent.setup()
    const { onChanged } = renderDrawer()
    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('1 place left')
    expect(onChanged).toHaveBeenCalled()
  })
})
