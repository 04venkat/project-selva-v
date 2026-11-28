import { describe, expect, it } from 'vitest'
import { ApiError } from '../api/client'
import { chatBody } from '../test/fixtures'
import { buildHistory, MAX_HISTORY_TURNS, type Turn } from './conversation'

const user = (id: number, text: string): Turn => ({ id, role: 'user', text })
const answer = (id: number, mode: 'generated' | 'cached' | 'degraded' | 'refused', text = `answer ${id}`): Turn => ({
  id,
  role: 'assistant',
  response: chatBody({ answer: text, mode }),
})
const error = (id: number): Turn => ({ id, role: 'error', error: new ApiError('network', 'down') })

describe('buildHistory', () => {
  it('keeps complete grounded exchanges, generated and cached alike', () => {
    const turns = [user(1, 'Q1'), answer(2, 'generated', 'A1'), user(3, 'Q2'), answer(4, 'cached', 'A2')]
    expect(buildHistory(turns)).toEqual([
      { role: 'user', content: 'Q1' },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: 'Q2' },
      { role: 'assistant', content: 'A2' },
    ])
  })

  it('drops a refused exchange together with its question', () => {
    const turns = [user(1, 'Q1'), answer(2, 'generated', 'A1'), user(3, 'Apple price?'), answer(4, 'refused')]
    expect(buildHistory(turns)).toEqual([
      { role: 'user', content: 'Q1' },
      { role: 'assistant', content: 'A1' },
    ])
  })

  it('drops degraded exchanges, whose text is a service notice rather than an answer', () => {
    const turns = [user(1, 'Q1'), answer(2, 'degraded', 'The answer service is busy.')]
    expect(buildHistory(turns)).toEqual([])
  })

  it('drops questions that never got an answer', () => {
    expect(buildHistory([user(1, 'Q1'), error(2)])).toEqual([])
  })

  it(`sends at most ${MAX_HISTORY_TURNS} messages, the most recent ones`, () => {
    const turns: Turn[] = []
    for (let i = 0; i < 5; i++) turns.push(user(i * 2 + 1, `Q${i}`), answer(i * 2 + 2, 'generated', `A${i}`))
    const history = buildHistory(turns)
    expect(history).toHaveLength(MAX_HISTORY_TURNS)
    expect(history.at(-1)).toEqual({ role: 'assistant', content: 'A4' })
  })
})
