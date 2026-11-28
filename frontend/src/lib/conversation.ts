import type { ApiError } from '../api/client'
import type { ChatResponse, ChatTurn } from '../api/types'

/** One bubble in the assistant drawer. */
export type Turn =
  | { id: number; role: 'user'; text: string }
  | { id: number; role: 'assistant'; response: ChatResponse }
  | { id: number; role: 'error'; error: ApiError }

/** The most turns the server accepts. A seventh is rejected with 422. */
export const MAX_HISTORY_TURNS = 6

/**
 * The history to send with the next question: complete exchanges only.
 *
 * A question is kept only together with its answer, and only when the answer was
 * grounded (generated or cached). Dropped:
 * - refused exchanges: the refused question would steer the next query toward an
 *   out-of-scope topic;
 * - degraded exchanges: their text is the "service is busy" notice, not an answer;
 * - error bubbles: no answer exists.
 */
export function buildHistory(turns: Turn[]): ChatTurn[] {
  const history: ChatTurn[] = []
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]
    const next = turns[i + 1]
    if (turn.role !== 'user' || !next || next.role !== 'assistant') continue
    const grounded = next.response.mode === 'generated' || next.response.mode === 'cached'
    if (!grounded) continue
    history.push({ role: 'user', content: turn.text }, { role: 'assistant', content: next.response.answer })
  }
  return history.slice(-MAX_HISTORY_TURNS)
}
