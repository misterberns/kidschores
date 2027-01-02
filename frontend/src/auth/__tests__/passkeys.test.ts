import { beforeEach, describe, expect, it } from 'vitest'
import { deviceKind, deviceName } from '../../utils/device'
import { toBase64url, toBytes } from '../passkeys'
import { passkeyMessage } from '../passkeyMessage'
import { takeAfterGoogle } from '../google'

describe('passkeys', () => {
  beforeEach(() => sessionStorage.clear())

  it('converts every byte there and back, without + / or =', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i)
    for (const n of [254, 255, 256]) {
      const text = toBase64url(all.slice(0, n).buffer)
      expect(text).toMatch(/^[\w-]+$/)
      expect([...toBytes(text)]).toEqual([...all.slice(0, n)])
    }
  })

  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)', 5, 'iPhone'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5, 'iPad'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0, 'Mac'],
    ['Mozilla/5.0 (Linux; Android 16) Mobile', 5, 'Android phone'],
    ['Mozilla/5.0 (Linux; Android 16)', 5, 'Android tablet'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10, 'Windows computer'],
    ['something else', 0, 'This device'],
  ])('names the device: %s', (ua, touch, name) => expect(deviceName(ua, touch)).toBe(name))

  it('says phone, tablet or computer', () => {
    expect(['iPhone', 'Android phone', 'iPad', 'Android tablet', 'Mac', 'Windows computer', 'This device'].map(deviceKind))
      .toEqual(['phone', 'phone', 'tablet', 'tablet', 'computer', 'computer', 'device'])
  })

  it('explains what went wrong in plain words', () => {
    expect(passkeyMessage({ name: 'NotAllowedError' })).toContain('Try again')
    expect(passkeyMessage({ name: 'InvalidStateError' })).toBe('This device is already set up.')
    expect(passkeyMessage({ response: { status: 400, data: { detail: 'Wrong password' } } })).toBe('Wrong password')
  })

  it('comes back from Google to a page of ours only, once', () => {
    sessionStorage.setItem('kc_after_google', '/passkeys')
    expect(takeAfterGoogle()).toBe('/passkeys')
    expect(takeAfterGoogle()).toBe('/')
    sessionStorage.setItem('kc_after_google', 'https://evil.example')
    expect(takeAfterGoogle()).toBe('/')
  })
})
