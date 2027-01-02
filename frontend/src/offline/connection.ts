/**
 * Can the server be reached right now?
 *
 * The browser only knows whether there is a network at all, so a request that got no
 * answer is checked with a small one of our own before the app calls itself offline.
 * From then on that small request is repeated until it is answered.
 *
 * TanStack Query follows this: reading pauses while offline and runs again afterwards.
 */
import { useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';

const HEALTH = `${import.meta.env.VITE_API_URL || '/api'}/health`;
export const RETRY_MS = 5000;

let offline = typeof navigator !== 'undefined' && navigator.onLine === false;
let checking: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const reconnected = new Set<() => void>();

// Our answer, not the browser's.
onlineManager.setEventListener(() => () => {});
onlineManager.setOnline(!offline);

function set(next: boolean) {
  if (next === offline) return;
  offline = next;
  onlineManager.setOnline(!offline);
  listeners.forEach((l) => l());
  if (!offline) reconnected.forEach((l) => l());
}

async function check() {
  const answered = await fetch(HEALTH, { cache: 'no-store', signal: AbortSignal.timeout?.(5000) })
    .then((r) => r.ok)
    .catch(() => false);
  set(!answered);
  clearTimeout(timer);
  if (!answered) timer = setTimeout(checkConnection, RETRY_MS);
}

/** A request got no answer, or something says the connection may have changed. */
export function checkConnection() {
  checking ??= check().finally(() => {
    checking = null;
  });
}

export const isOffline = () => offline;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOffline(): boolean {
  return useSyncExternalStore(subscribe, isOffline);
}

/** Runs each time the connection comes back. Returns the way to stop. */
export function onReconnect(listener: () => void): () => void {
  reconnected.add(listener);
  return () => {
    reconnected.delete(listener);
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => {
    set(true);
    checkConnection();
  });
  window.addEventListener('online', checkConnection);
  document.addEventListener('visibilitychange', () => {
    if (offline && document.visibilityState === 'visible') checkConnection();
  });
  if (offline) checkConnection();
}
