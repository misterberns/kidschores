/**
 * Instant taps with Undo: what is shown, what is sent, and when.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { approvalsApi, choresApi } from '../../api/client'
import {
  UNDO_MS, act, bindPendingActions, flushPending, getPendingState, isDecided, shownPoints, shownStatus, undoLast,
} from '../pendingActions'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/client')>()),
  choresApi: { claim: vi.fn() },
  approvalsApi: { decide: vi.fn() },
}))

const claim = (choreId: string) => act([{ type: 'claim', choreId, kidId: 'ava' }], `${choreId}: sent to a parent`, [choreId])
const approve = (id: string, kid_id = 'ava') => ({ type: 'decide', kind: 'chore', id, kid_id, approve: true }) as const
const settle = () => vi.advanceTimersByTimeAsync(0)
const client = new QueryClient()

beforeEach(() => {
  vi.useFakeTimers()
  bindPendingActions(client)
  vi.mocked(choresApi.claim).mockReset().mockResolvedValue({} as never)
  vi.mocked(approvalsApi.decide).mockReset().mockResolvedValue({ data: { results: [{ ok: true }] } } as never)
  vi.mocked(toast.error).mockReset()
})

afterEach(async () => {
  flushPending()
  await settle()
  expect(getPendingState()).toMatchObject({ batches: [], undo: null, unsent: [] })
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('pending actions', () => {
  it('shows a tap at once and sends it after five seconds', async () => {
    claim('dishes')
    expect(shownStatus(getPendingState(), 'dishes', 'ava', 'pending')).toBe('claimed')
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1)
    expect(choresApi.claim).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(choresApi.claim).toHaveBeenCalledExactlyOnceWith('dishes', 'ava', { tap_id: expect.any(String) })
  })

  it('undo means the tap is never sent', async () => {
    claim('dishes')
    undoLast()
    expect(shownStatus(getPendingState(), 'dishes', 'ava', 'pending')).toBe('pending')
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2)
    expect(choresApi.claim).not.toHaveBeenCalled()
  })

  it('a second tap sends the first right away and only the second can be undone', async () => {
    claim('dishes')
    claim('trash')
    await settle()
    expect(choresApi.claim).toHaveBeenCalledExactlyOnceWith('dishes', 'ava', { tap_id: expect.any(String) })
    undoLast()
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2)
    expect(choresApi.claim).toHaveBeenCalledTimes(1)
  })

  it('keeps showing the result until the lists are read again', async () => {
    let reread!: () => void
    const refetch = vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise((r) => { reread = () => r() }))
    claim('dishes')
    flushPending()
    await settle()
    expect(choresApi.claim).toHaveBeenCalled()
    expect(shownStatus(getPendingState(), 'dishes', 'ava', 'pending')).toBe('claimed')
    reread()
    await settle()
    expect(shownStatus(getPendingState(), 'dishes', 'ava', 'pending')).toBe('pending')
    refetch.mockRestore()
  })

  it('a refused tap goes back, with the reason', async () => {
    vi.mocked(choresApi.claim).mockRejectedValue({ response: { status: 400, data: { detail: 'Already claimed today' } } })
    claim('dishes')
    flushPending()
    await settle()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('dishes: Already claimed today')
    expect(shownStatus(getPendingState(), 'dishes', 'ava', 'pending')).toBe('pending')
  })

  it('names only the answer that failed when several were sent together', async () => {
    vi.mocked(approvalsApi.decide).mockResolvedValue({
      data: { results: [{ ok: true }, { ok: false, detail: 'No pending claim found for this chore' }] },
    } as never)
    act([approve('dishes'), approve('trash', 'miles')], '2 chores approved', ['Dishes', 'Trash'])
    flushPending()
    await settle()
    expect(approvalsApi.decide).toHaveBeenCalledExactlyOnceWith([
      { kind: 'chore', id: 'dishes', kid_id: 'ava', approve: true },
      { kind: 'chore', id: 'trash', kid_id: 'miles', approve: true },
    ])
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Trash: No pending claim found for this chore')
  })

  it("answers belong to one kid: the same chore stays open for the other", () => {
    act([approve('dishes', 'ava')], '+10 points for Ava', ['Dishes'], { ava: 110 })
    const s = getPendingState()
    expect(isDecided(s, 'chore', 'dishes', 'ava')).toBe(true)
    expect(isDecided(s, 'chore', 'dishes', 'miles')).toBe(false)
    expect(shownPoints(s, 'ava', 100)).toBe(110)
    expect(shownPoints(s, 'miles', 100)).toBe(100)
    // Already counted by the server: not added a second time
    expect(shownPoints(s, 'ava', 110)).toBe(110)
  })

  describe('leaving the app', () => {
    const leave = (status: number, data: unknown = {}) => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: status < 400, status, json: () => Promise.resolve(data) })
      vi.stubGlobal('fetch', fetchMock)
      localStorage.setItem('kc_access_token', 'tok')
      claim('dishes')
      window.dispatchEvent(new Event('pagehide'))
      return fetchMock
    }

    it('sends the waiting tap with a request that outlives the page, once', async () => {
      const fetchMock = leave(200)
      await vi.advanceTimersByTimeAsync(UNDO_MS * 2)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toMatch(/\/chores\/dishes\/claim$/)
      expect(init).toMatchObject({ method: 'POST', keepalive: true })
      expect(JSON.parse(init.body)).toEqual({ kid_id: 'ava', tap_id: expect.any(String) })
      expect(init.headers.Authorization).toBe('Bearer tok')
      expect(choresApi.claim).not.toHaveBeenCalled()
    })

    it('retries the normal way when the session had expired', async () => {
      leave(401)
      await settle()
      expect(choresApi.claim).toHaveBeenCalledExactlyOnceWith('dishes', 'ava', { tap_id: expect.any(String) })
    })

    it('does not retry a refusal', async () => {
      leave(400, { detail: 'Already claimed today' })
      await settle()
      expect(choresApi.claim).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalledExactlyOnceWith('dishes: Already claimed today')
    })
  })
})
