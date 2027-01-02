/**
 * Listens for "something changed" from the server (backend/app/routers/live.py).
 *
 * The message carries no data: the app reads the lists again. The usual check every 30
 * seconds stays, so nothing is lost when this cannot connect.
 */
import { API_URL } from '../api/client';
import { checkConnection, isOffline, onReconnect } from '../offline/connection';

/** The server says "still here" every 20 seconds. */
const SILENCE_MS = 50_000;
const HIDDEN_MS = 60_000;
const GATHER_MS = 300;
const RETRY_MS = [1000, 3000, 10_000, 30_000];

export function startLiveUpdates(onChange: () => void, refreshSession: () => Promise<boolean>): () => void {
  let stopped = false;
  let abort: AbortController | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let hide: ReturnType<typeof setTimeout> | undefined;
  let gather: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let missed = false; // something may have changed while nobody listened

  const changed = () => {
    if (stopped) return;
    clearTimeout(gather);
    gather = setTimeout(onChange, GATHER_MS);
  };

  async function listen(signal: AbortSignal, giveUp: () => void): Promise<'ended' | 'refused' | 'failed'> {
    let silence = setTimeout(giveUp, SILENCE_MS);
    try {
      const res = await fetch(`${API_URL}/live`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('kc_access_token')}` },
        cache: 'no-store',
        signal,
      });
      if (res.status === 401) return 'refused';
      if (!res.ok || !res.body) return 'failed';
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return 'ended';
        clearTimeout(silence);
        silence = setTimeout(giveUp, SILENCE_MS);
        text += value;
        const messages = text.split('\n\n');
        text = messages.pop() ?? '';
        for (const message of messages) {
          if (message === 'data: ready') {
            failures = 0;
            if (missed) changed();
            missed = false;
          } else if (message === 'data: changed') {
            changed();
          }
        }
      }
    } catch {
      return 'failed';
    } finally {
      clearTimeout(silence);
    }
  }

  async function connect() {
    clearTimeout(retry);
    if (stopped || abort || isOffline()) return;
    const mine = new AbortController();
    abort = mine;
    const result = await listen(mine.signal, () => mine.abort());
    if (abort === mine) abort = null;
    missed = true;
    if (stopped || document.visibilityState === 'hidden') return;
    if (result === 'refused' && !(await refreshSession())) return;
    if (result === 'failed') checkConnection();
    const wait = result === 'ended' ? 0 : RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)];
    clearTimeout(retry);
    retry = setTimeout(connect, wait);
  }

  // A page nobody looks at lets go after a minute, and catches up when it is back.
  const onVisibility = () => {
    clearTimeout(hide);
    if (document.visibilityState === 'hidden') hide = setTimeout(() => abort?.abort(), HIDDEN_MS);
    else void connect();
  };
  document.addEventListener('visibilitychange', onVisibility);
  const offReconnect = onReconnect(() => void connect());
  void connect();

  return () => {
    stopped = true;
    [retry, hide, gather].forEach(clearTimeout);
    document.removeEventListener('visibilitychange', onVisibility);
    offReconnect();
    abort?.abort();
  };
}
