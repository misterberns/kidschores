import { afterEach, expect, it, vi } from 'vitest'
import { startServiceWorker } from '../serviceWorker'

afterEach(() => vi.useRealTimers())

it('starts only once the page has been open for a moment, then saves the app', async () => {
  vi.useFakeTimers()
  const active = { postMessage: vi.fn() }
  const register = vi.fn().mockResolvedValue({ active })
  vi.stubGlobal('navigator', { serviceWorker: { register, ready: Promise.resolve({ active }) } })
  void startServiceWorker()
  await vi.advanceTimersByTimeAsync(2000)
  expect(register).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2000)
  expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js')
  expect(active.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SAVE_APP' })
})
