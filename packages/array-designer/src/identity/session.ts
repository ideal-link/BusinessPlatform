import { useCallback, useEffect, useRef, useState } from 'react'
import type { SiteSession } from '@ideal-link/contracts/shared'
import { IdentityError, type SiteClient } from './client.js'

type Snapshot = {
  client: SiteClient
  status: 'checking' | 'guest' | 'unavailable' | 'denied' | 'active'
  session?: SiteSession
}

export function useSiteSession(client: SiteClient) {
  const [state, set] = useState<Snapshot>({ client, status: 'checking' })
  const pending = useRef<AbortController | null>(null)
  const cancel = useCallback(() => {
    pending.current?.abort()
    pending.current = null
  }, [])
  const refresh = useCallback(async (silent = false) => {
    if (silent && pending.current) return
    cancel()
    const request = new AbortController()
    pending.current = request
    if (!silent) set({ client, status: 'checking' })
    try {
      const session = await client.send({ action: 'session' }, request.signal)
      if (request.signal.aborted) return
      set(previous => previous.client === client &&
          JSON.stringify(previous.session) === JSON.stringify(session)
        ? previous : { client, status: 'active', session })
    } catch (e) {
      if (request.signal.aborted) return
      const status = e instanceof IdentityError ? e.status : 0
      set({ client, status: status === 401 ? 'guest' : status === 403 ? 'denied' : 'unavailable' })
    } finally {
      if (pending.current === request) pending.current = null
    }
  }, [client, cancel])
  useEffect(() => {
    const hide = () => {
      cancel()
      set({ client, status: 'unavailable' })
    }
    const resume = () => {
      if (document.hidden || !navigator.onLine) hide()
      else void refresh()
    }
    const poll = setInterval(() => {
      if (!document.hidden && navigator.onLine) void refresh(true)
    }, 5000)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', resume)
    window.addEventListener('offline', hide)
    window.addEventListener('online', resume)
    resume()
    return () => {
      cancel()
      clearInterval(poll)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('offline', hide)
      window.removeEventListener('online', resume)
    }
  }, [cancel, refresh])
  const logout = useCallback(async () => {
    cancel()
    const request = new AbortController()
    pending.current = request
    set({ client, status: 'checking' })
    try {
      await client.send({ action: 'logout' }, request.signal)
    } finally {
      if (!request.signal.aborted) await refresh()
    }
  }, [client, cancel, refresh])
  return {
    status: state.client === client ? state.status : 'checking',
    session: state.client === client ? state.session : undefined,
    refresh: () => refresh(),
    logout,
  }
}
