/** "I did it" without a connection: kept on the device, sent once, never lost. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { approvalsApi, choresApi } from '../../api/client'
import {
  UNDO_MS, act, bindPendingActions, countUnsent, dismissNotSent, getPendingState, sendUnsent, setPendingUser, shownStatus, undoLast,
} from '../pendingActions'

const line = vi.hoisted(() => ({ offline: false, back: () => {} }))
vi.mock('../../offline/connection', () => ({
  isOffline: () => line.offline,
  onReconnect: (l: () => void) => { line.back = l; return () => {} },
  checkConnection: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/client')>()),
  choresApi: { claim: vi.fn() },
  approvalsApi: { decide: vi.fn() },
}))

const claimed = vi.mocked(choresApi.claim)
const mark = (id: string) => act([{ type: 'claim', choreId: id, kidId: 'ava' }], id, [id])
const status = (id: string) => shownStatus(getPendingState(), id, 'ava', 'pending')
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const no = (code: number, detail?: string) => ({ response: { status: code, data: { detail } } })
const stored = () => JSON.parse(localStorage.getItem('kc_unsent') ?? '[]')
const reconnect = async () => { line.offline = false; line.back(); await pass(0) }

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  line.offline = false
  bindPendingActions(new QueryClient())
  setPendingUser(null)
  setPendingUser('mum')
  claimed.mockReset().mockResolvedValue({} as never)
  vi.mocked(toast.error).mockReset()
})
afterEach(async () => {
  await pass(UNDO_MS * 20)
  vi.useRealTimers()
})

describe('marking a chore done without a connection', () => {
  it('is kept, shown as waiting to send, and sent once when back', async () => {
    line.offline = true
    mark('trash')
    expect(status('trash')).toBe('unsent')
    expect(countUnsent(getPendingState())).toBe(1)
    await pass(UNDO_MS)
    expect(claimed).not.toHaveBeenCalled()
    expect(stored()).toHaveLength(1)

    await pass(55_000)
    await reconnect()
    expect(claimed).toHaveBeenCalledExactlyOnceWith('trash', 'ava', { tap_id: expect.any(String), seconds_ago: 60 })
    expect(stored()).toEqual([])
    expect(getPendingState().note).toBe('Back online. trash was sent.')
    await pass(UNDO_MS)
    expect(getPendingState().note).toBeNull()
  })

  it('is written down at the tap, so closing the app at once loses nothing', () => {
    line.offline = true
    mark('trash')
    expect(stored()).toMatchObject([{ choreId: 'trash', kidId: 'ava', user: 'mum' }])
  })

  it('can be undone', async () => {
    line.offline = true
    mark('trash')
    undoLast()
    expect(stored()).toEqual([])
    await reconnect()
    expect(claimed).not.toHaveBeenCalled()
  })

  it('counts several in one message', async () => {
    line.offline = true
    mark('trash')
    mark('dishes')
    await pass(UNDO_MS)
    await reconnect()
    expect(claimed.mock.calls.map(([id]) => id)).toEqual(['trash', 'dishes'])
    expect(getPendingState().note).toBe('Back online. 2 chores were sent.')
  })

  it('a connection lost while sending keeps the tap, with the same id', async () => {
    claimed.mockRejectedValueOnce(new Error('Network Error'))
    mark('trash')
    await pass(UNDO_MS)
    expect(status('trash')).toBe('unsent')
    expect(toast.error).not.toHaveBeenCalled()
    await reconnect()
    const ids = claimed.mock.calls.map((c) => c[2]?.tap_id)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
  })

  it('tries again by itself after trouble on the server', async () => {
    claimed.mockRejectedValueOnce(no(503))
    mark('trash')
    await pass(UNDO_MS)
    expect(stored()).toHaveLength(1)
    await pass(30_000)
    expect(stored()).toEqual([])
  })

  it("keeps the tap when a proxy answers for a server that is restarting", async () => {
    claimed.mockRejectedValueOnce({ response: { status: 404, data: '404 page not found' } })
    mark('trash')
    await pass(UNDO_MS)
    expect(stored()).toHaveLength(1)
  })

  it('says so when the day was over, until somebody taps OK', async () => {
    line.offline = true
    mark('trash')
    await pass(UNDO_MS)
    claimed.mockRejectedValue(no(409, 'That day is over'))
    await reconnect()
    expect(stored()).toEqual([])
    const [n] = getPendingState().notSent
    expect(n).toMatchObject({ name: 'trash', why: 'This device came back online after the day was over.' })
    dismissNotSent(n.tapId)
    expect(getPendingState().notSent).toEqual([])
  })

  it('a chore already marked on another device counts as sent', async () => {
    line.offline = true
    mark('trash')
    await pass(UNDO_MS)
    claimed.mockRejectedValue(no(400, 'Chore already claimed today'))
    await reconnect()
    expect(getPendingState().notSent).toEqual([])
    expect(getPendingState().note).toBe('Back online. trash was sent.')
  })

  it('belongs to the person who tapped it', async () => {
    line.offline = true
    mark('trash')
    await pass(UNDO_MS)
    setPendingUser('dad')
    await reconnect()
    expect(claimed).not.toHaveBeenCalled()
    expect(getPendingState().unsent).toEqual([])
    setPendingUser('mum')
    await pass(0)
    expect(claimed).toHaveBeenCalledOnce()
  })

  it('a slow send does not carry the next tap into another session', async () => {
    let finish = () => {}
    claimed.mockReturnValueOnce(new Promise((r) => { finish = () => r({} as never) }))
    mark('trash')
    await pass(UNDO_MS)
    mark('dishes')
    await pass(UNDO_MS)
    setPendingUser('dad')
    finish()
    await pass(0)
    expect(claimed).toHaveBeenCalledOnce()
    expect(stored()).toMatchObject([{ choreId: 'dishes', user: 'mum' }])
  })

  it('leaves a tap alone that another tab can still undo', async () => {
    localStorage.setItem('kc_unsent', JSON.stringify([{ tapId: 'other-tab', user: 'mum', choreId: 'trash', kidId: 'ava', name: 'trash', at: Date.now() }]))
    setPendingUser(null)
    setPendingUser('mum')
    await pass(1000)
    expect(claimed).not.toHaveBeenCalled()
    await pass(UNDO_MS)
    expect(claimed).toHaveBeenCalledOnce()
  })

  it("a parent's answer is never kept for later", async () => {
    line.offline = true
    vi.mocked(approvalsApi.decide).mockRejectedValue(new Error('Network Error'))
    act([{ type: 'decide', kind: 'chore', id: 'trash', kid_id: 'ava', approve: true }], 'ok', ['trash'])
    await pass(UNDO_MS)
    expect(status('trash')).toBe('pending')
    vi.mocked(approvalsApi.decide).mockClear()
    await reconnect()
    expect(approvalsApi.decide).not.toHaveBeenCalled()
  })

  it('survives a broken note on the device', async () => {
    localStorage.setItem('kc_unsent', '{not json')
    sendUnsent()
    await pass(0)
    mark('trash')
    await pass(UNDO_MS)
    expect(claimed).toHaveBeenCalledOnce()
  })
})
