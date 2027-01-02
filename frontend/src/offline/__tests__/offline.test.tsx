/** What stays on the device, when the app calls itself offline, and who stays signed in. */
import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, onlineManager } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/client'
import { AuthProvider, useAuth } from '../../auth/AuthContext'
import { checkConnection, isOffline, onReconnect } from '../connection'
import { savedAt } from '../savedAt'
import { bindSavedPages, forgetSavedPages, readSession, saveSession } from '../savedPages'

const me = (id: string) => ({ user: { id, email: `${id}@example.com`, display_name: id }, parent: null, kids: [], role: 'parent' })
const answer = (ok: boolean) => vi.stubGlobal('fetch', ok ? vi.fn().mockResolvedValue({ ok: true }) : vi.fn().mockRejectedValue(new Error('down')))
const settle = async (off: boolean) => {
  answer(!off)
  checkConnection()
  await waitFor(() => expect(isOffline()).toBe(off))
}

beforeEach(async () => {
  await settle(false)
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('connection', () => {
  it('asks the server before saying offline, and tells everyone when it is back', async () => {
    const back = vi.fn()
    const stop = onReconnect(back)
    await settle(true)
    expect(onlineManager.isOnline()).toBe(false)
    expect(back).not.toHaveBeenCalled()
    await settle(false)
    expect(onlineManager.isOnline()).toBe(true)
    expect(back).toHaveBeenCalledOnce()
    stop()
  })

  it('one failed request is not offline when the server still answers', async () => {
    answer(true)
    checkConnection()
    await act(async () => {})
    expect(isOffline()).toBe(false)
  })
})

describe('saved pages', () => {
  const fill = async (user: string) => {
    saveSession(me(user))
    const client = new QueryClient()
    bindSavedPages(client)
    vi.useFakeTimers()
    client.setQueryData(['kids'], [{ id: 'ava' }])
    client.setQueryData(['passkeys'], ['private'])
    vi.advanceTimersByTime(1500)
    vi.useRealTimers()
  }
  const reopen = () => {
    const client = new QueryClient()
    bindSavedPages(client)
    return client
  }

  it('come back after the app is opened again, and only the pages that need it', async () => {
    await fill('mum')
    const client = reopen()
    expect(client.getQueryData(['kids'])).toEqual([{ id: 'ava' }])
    expect(client.getQueryData(['passkeys'])).toBeUndefined()
    expect(localStorage.getItem('kc_saved_pages')).not.toContain('private')
  })

  it('are saved when the app is closed right after it opened', () => {
    saveSession(me('mum'))
    reopen().setQueryData(['kids'], [{ id: 'ava' }])
    window.dispatchEvent(new Event('pagehide'))
    expect(reopen().getQueryData(['kids'])).toEqual([{ id: 'ava' }])
  })

  it('are deleted when signing out', async () => {
    await fill('mum')
    forgetSavedPages()
    expect(localStorage.length).toBe(0)
    expect(reopen().getQueryData(['kids'])).toBeUndefined()
  })

  it('are never shown to the next person', async () => {
    await fill('mum')
    saveSession(me('dad'))
    expect(localStorage.getItem('kc_saved_pages')).toBeNull()
  })

  it('of this tab are not filed under somebody who signed in in another tab', () => {
    saveSession(me('mum'))
    const client = reopen()
    localStorage.setItem('kc_session', JSON.stringify(me('kid'))) // the other tab
    client.setQueryData(['approvals'], ['for mum'])
    window.dispatchEvent(new Event('pagehide'))
    expect(localStorage.getItem('kc_saved_pages')).toBeNull()
  })

  it('from another version are dropped', async () => {
    await fill('mum')
    const saved = JSON.parse(localStorage.getItem('kc_saved_pages')!)
    localStorage.setItem('kc_saved_pages', JSON.stringify({ ...saved, version: '0.0.1' }))
    expect(reopen().getQueryData(['kids'])).toBeUndefined()
  })
})

describe('staying signed in', () => {
  const Who = () => {
    const { isLoading, isAuthenticated, user } = useAuth()
    return <p>{isLoading ? 'loading' : isAuthenticated ? `in ${user?.id}` : 'out'}</p>
  }
  const open = () => render(<AuthProvider><Who /></AuthProvider>)
  const signIn = () => {
    localStorage.setItem('kc_access_token', 'a')
    localStorage.setItem('kc_refresh_token', 'r')
    saveSession(me('mum'))
  }

  it('without a connection, yes', async () => {
    signIn()
    vi.spyOn(api, 'get').mockRejectedValue(new Error('Network Error'))
    open()
    expect(await screen.findByText('in mum')).toBeInTheDocument()
    expect(localStorage.getItem('kc_refresh_token')).toBe('r')
  })

  it('when the server has trouble, yes', async () => {
    signIn()
    vi.spyOn(api, 'get').mockRejectedValue({ response: { status: 502 } })
    open()
    expect(await screen.findByText('in mum')).toBeInTheDocument()
  })

  it('when the server says no, no: and the saved pages go too', async () => {
    signIn()
    vi.spyOn(api, 'get').mockRejectedValue({ response: { status: 401 } })
    vi.spyOn(api, 'post').mockRejectedValue({ response: { status: 401 } })
    open()
    expect(await screen.findByText('out')).toBeInTheDocument()
    expect(localStorage.getItem('kc_access_token')).toBeNull()
    expect(readSession()).toBeNull()
  })

  it('a slow answer does not bring back somebody who signed out', async () => {
    signIn()
    let answerLate: (me: unknown) => void = () => {}
    vi.spyOn(api, 'get').mockReturnValue(new Promise((r) => { answerLate = r }) as never)
    open()
    localStorage.removeItem('kc_access_token')
    localStorage.removeItem('kc_session')
    await act(async () => answerLate({ data: me('mum') }))
    expect(screen.queryByText('in mum')).not.toBeInTheDocument()
    expect(readSession()).toBeNull()
  })

  it('is checked again when the connection is back', async () => {
    signIn()
    const get = vi.spyOn(api, 'get').mockRejectedValue(new Error('Network Error'))
    await settle(true)
    open()
    await screen.findByText('in mum')
    get.mockRejectedValue({ response: { status: 401 } })
    vi.spyOn(api, 'post').mockRejectedValue({ response: { status: 401 } })
    await act(() => settle(false))
    expect(await screen.findByText('out')).toBeInTheDocument()
  })
})

it('says which day the saved page is from', () => {
  const now = new Date(2027, 0, 2, 9, 0)
  expect(savedAt(new Date(2027, 0, 2, 8, 5).getTime(), now)).toBe('at 8:05 AM')
  expect(savedAt(new Date(2027, 0, 1, 16, 12).getTime(), now)).toBe('yesterday at 4:12 PM')
  expect(savedAt(new Date(2026, 11, 30, 16, 12).getTime(), now)).toBe('Dec 30 at 4:12 PM')
})
