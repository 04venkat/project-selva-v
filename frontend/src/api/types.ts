/**
 * Wire types. These mirror backend/app/schemas.py field for field.
 * Keep them in sync: scripts/check-api-types.mjs compares them with GET /openapi.json.
 */

export interface SlotOut {
  id: number
  slot_date: string // YYYY-MM-DD
  start_time: string // HH:MM:SS
  end_time: string // HH:MM:SS
  max_capacity: number
  booked_count: number
  available: number
  status: string
}

export interface BookingCreate {
  slot_id: number
  devotee_name: string // 1-120
  contact_info: string // 3-255
  party_size: number // 1-6
}

export interface BookingOut {
  booking_code: string
  status: string
  slot_id: number
  slot_date: string
  start_time: string
  end_time: string
  devotee_name: string
  contact_info: string
  party_size: number
  created_at: string // ISO-8601 datetime
}

/** Required to cancel. The same contact details used at booking. */
export interface BookingCancel {
  contact_info: string // 3-255
}

export interface ShrineEventOut {
  id: number
  event_date: string
  title: string
  lunar_tithi: string | null
  description: string | null
  requires_slot_booking: boolean
  ritual_schedule_json: Record<string, unknown> | unknown[] | null
}

export interface HeritageOut {
  section_key: string
  title: string
  subtitle: string | null
  body_markdown: string
  display_order: number
}

export type ChatRole = 'user' | 'assistant'

/** One earlier message in the conversation. The server accepts at most six. */
export interface ChatTurn {
  role: ChatRole
  content: string // 1-2000
}

export interface ChatRequest {
  question: string // 3-500
  history?: ChatTurn[] // at most 6; the server uses the last 4 to resolve references
}

export interface Citation {
  source_doc: string
  section_title: string | null
}

export interface Passage extends Citation {
  content: string
  distance: number
}

/** generated/cached = grounded answer; refused = outside the documents; degraded = LLM down. */
export type ChatMode = 'generated' | 'cached' | 'degraded' | 'refused'

export interface ChatResponse {
  answer: string
  citations: Citation[]
  mode: ChatMode
  model_used: string | null
  passages: Passage[] | null
}
