import type { ChatResponse, ShrineEventOut, SlotOut } from '../api/types'

export const slot: SlotOut = {
  id: 143,
  slot_date: '2099-12-01',
  start_time: '06:00:00',
  end_time: '06:15:00',
  max_capacity: 6,
  booked_count: 2,
  available: 4,
  status: 'open',
}

export const booking = {
  booking_code: 'K7M2QXP9TA',
  status: 'confirmed',
  slot_id: 143,
  slot_date: '2099-12-01',
  start_time: '06:00:00',
  end_time: '06:15:00',
  devotee_name: 'Asha',
  contact_info: 'asha@example.com',
  party_size: 2,
  created_at: '2099-11-01T06:00:00Z',
}

export function chatBody(overrides: Partial<ChatResponse>): ChatResponse {
  return { answer: '', citations: [], mode: 'generated', model_used: null, passages: null, ...overrides }
}

export const event = (overrides: Partial<ShrineEventOut>): ShrineEventOut => ({
  id: 1,
  event_date: '2099-12-03',
  title: 'Tuesday Darshan',
  lunar_tithi: null,
  description: 'Weekly darshan.',
  requires_slot_booking: true,
  ritual_schedule_json: null,
  ...overrides,
})

/** A fetch mock that answers with a JSON body and status. */
export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}
