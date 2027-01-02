import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startLiveUpdates } from '../stream'

vi.mock('../../offline/connection', () => ({ isOffline: () => false, onReconnect: () => () => {}, checkConnection: vi.fn() }))

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** One connection per entry: the pieces the server sends, then open (or closed). */
function server(...connections: { status?: number; send?: string[]; close?: boolean }[]) {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<unknown>>(() => {
    const c = connections.shift() ?? { send: [] }
    const body = new ReadableStream<Uint8Array>({
      start(out) {
        for (const s of c.send ?? []) out.enqueue(new TextEncoder().encode(s))
        if (c.close) out.close()
      },
    })
    const status = c.status ?? 200
    return Promise.resolve({ ok: status < 400, status, body })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

let stop = () => {}
const changed = vi.fn()
const refresh = vi.fn()

describe('live updates', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    changed.mockReset()
    refresh.mockReset().mockResolvedValue(true)
    localStorage.setItem('kc_access_token', 'tok')
  })
  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('reads the lists again once for several changes together', async () => {
    const f = server({ send: ['data: ready\n\n', 'data: chan', 'ged\n\ndata: changed\n\n', ': still here\n\n'] })
    stop = startLiveUpdates(changed, refresh)
    await pass(400)
    expect(changed).toHaveBeenCalledOnce()
    const [url, init] = f.mock.calls[0]
    expect(url).not.toContain('tok') // never in an address, which ends up in logs
    expect(init.headers).toEqual({ Authorization: 'Bearer tok' })
  })

  it('connects again when the connection ends, and catches up', async () => {
    const f = server({ send: ['data: ready\n\n'], close: true }, { send: ['data: ready\n\n'] })
    stop = startLiveUpdates(changed, refresh)
    await pass(1500)
    expect(f).toHaveBeenCalledTimes(2)
    expect(changed).toHaveBeenCalledOnce()
  })

  it('renews the session when it has expired, and gives up when that fails', async () => {
    const f = server({ status: 401 }, { status: 401 })
    refresh.mockResolvedValueOnce(true).mockResolvedValue(false)
    stop = startLiveUpdates(changed, refresh)
    await pass(120_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('waits longer each time the server has trouble', async () => {
    const f = server(...Array.from({ length: 50 }, () => ({ status: 503 })))
    stop = startLiveUpdates(changed, refresh)
    await pass(60_000)
    expect(f.mock.calls.length).toBeLessThan(7)
    expect(f.mock.calls.length).toBeGreaterThan(3)
  })

  it('stops for good when asked', async () => {
    const f = server({ send: ['data: ready\n\n', 'data: changed\n\n'] })
    startLiveUpdates(changed, refresh)()
    await pass(60_000)
    expect(changed).not.toHaveBeenCalled()
    expect(f).toHaveBeenCalledOnce()
  })
})
