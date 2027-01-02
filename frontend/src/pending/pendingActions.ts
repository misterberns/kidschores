/**
 * Instant taps with Undo (v0.20.0).
 *
 * A tap shows its result at once and is sent five seconds later, so Undo means
 * "never sent" and needs no reverse call on the server. The next tap sends the one
 * before it right away (its Undo is gone from the screen), and sends run one after
 * the other. Leaving the app or signing out sends whatever is still waiting.
 *
 * The result stays on screen until the lists have been read again, so a row never
 * jumps back for a moment. If sending fails, it does go back, with a message.
 */
import { useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { API_URL, approvalsApi, choresApi } from '../api/client';
import type { Decision } from '../api/client';

export const UNDO_MS = 5000;

export type PendingAction =
  | { type: 'claim'; choreId: string; kidId: string }
  | ({ type: 'decide' } & Decision);

interface Batch {
  id: number;
  actions: PendingAction[];
  /** A kid's new total as it reads on screen: absolute, so a refetch cannot add it twice. */
  points: Record<string, number>;
  /** What each action is about, for error messages (same order as actions). */
  names: string[];
}

export interface PendingState {
  batches: Batch[];
  /** The tap that can still be undone. */
  undo: { id: number; message: string } | null;
}

let state: PendingState = { batches: [], undo: null };
let timer: ReturnType<typeof setTimeout> | undefined;
let nextId = 1;
let queue: Promise<void> = Promise.resolve();
let client: QueryClient | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<PendingState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

export function bindPendingActions(queryClient: QueryClient) {
  client = queryClient;
}

export function getPendingState() {
  return state;
}

export function usePendingState(): PendingState {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, getPendingState);
}

/** Show `actions` as done now and send them in five seconds. */
export function act(
  actions: PendingAction[],
  message: string,
  names: string[],
  points: Record<string, number> = {}
) {
  flushPending();
  const batch: Batch = { id: nextId++, actions, names, points };
  set({ batches: [...state.batches, batch], undo: { id: batch.id, message } });
  timer = setTimeout(() => flushPending(), UNDO_MS);
}

export function undoLast() {
  const id = state.undo?.id;
  if (id === undefined) return;
  clearTimeout(timer);
  set({ batches: state.batches.filter((b) => b.id !== id), undo: null });
}

/** Send the waiting tap now. `leaving`: the page may close before a normal request finishes. */
export function flushPending(leaving = false) {
  const batch = state.batches.find((b) => b.id === state.undo?.id);
  if (!batch) return;
  clearTimeout(timer);
  set({ undo: null });
  const early = leaving ? sendKeepalive(batch.actions) : null;
  early?.catch(() => {}); // handled below, once earlier sends are through
  queue = queue.then(async () => {
    try {
      const sent = early ? await early : null;
      // A page that is still open can retry what the quick send could not do
      // (an expired session, which the normal client refreshes).
      reportRefused(batch, sent ?? (await send(batch.actions)));
    } catch (error) {
      reportError(batch, error);
    }
    await refresh();
    set({ batches: state.batches.filter((b) => b.id !== batch.id) });
  });
}

/** One entry per action: null when it went through, or the server's reason. */
type Outcome = (string | null)[];

function request(actions: PendingAction[]) {
  const first = actions[0];
  return first.type === 'claim'
    ? { url: `/chores/${first.choreId}/claim`, body: { kid_id: first.kidId } }
    : {
        url: '/approvals/decide',
        body: {
          decisions: actions.map((a) => {
            const { kind, id, kid_id, approve } = a as Extract<PendingAction, { type: 'decide' }>;
            return { kind, id, kid_id, approve };
          }),
        },
      };
}

function outcome(actions: PendingAction[], data: unknown): Outcome {
  const results = (data as { results?: { ok: boolean; detail?: string | null }[] } | null)?.results;
  return actions.map((_, i) => {
    const r = results?.[i];
    return !r || r.ok ? null : r.detail || 'Something went wrong';
  });
}

async function send(actions: PendingAction[]): Promise<Outcome> {
  const first = actions[0];
  if (first.type === 'claim') {
    await choresApi.claim(first.choreId, first.kidId);
    return [null];
  }
  const { body } = request(actions);
  const res = await approvalsApi.decide((body as { decisions: Decision[] }).decisions);
  return outcome(actions, res.data);
}

/** `keepalive` lets the request outlive the page. Null means "try again the normal way":
 *  the session had expired, or the connection dropped. */
async function sendKeepalive(actions: PendingAction[]): Promise<Outcome | null> {
  const { url, body } = request(actions);
  const token = localStorage.getItem('kc_access_token');
  const res = await fetch(`${API_URL}${url}`, {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!res || res.status === 401) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw { response: { status: res.status, data } };
  return outcome(actions, data);
}

function reportRefused(batch: Batch, results: Outcome) {
  results.forEach((reason, i) => {
    if (reason) toast.error(`${batch.names[i]}: ${reason}`);
  });
}

function reportError(batch: Batch, error: unknown) {
  const response = (error as { response?: { status: number; data?: { detail?: unknown } } })?.response;
  // No connection, 403 and server errors already have a message (api/client.ts).
  if (!response || response.status === 403 || response.status >= 500) return;
  const detail = response.data?.detail;
  toast.error(`${batch.names[0]}: ${typeof detail === 'string' ? detail : 'Something went wrong'}`);
}

const CHANGED = ['chores', 'kids', 'approvals', 'approvals-count', 'daily-progress', 'goals', 'streaks', 'history', 'analytics', 'challenges'];

async function refresh() {
  if (!client) return;
  await Promise.all(CHANGED.map((key) => client!.invalidateQueries({ queryKey: [key] }))).catch(() => {});
}

// ---- what the screen should show while something is waiting ----

/** Today's status of a chore for a kid, with waiting taps applied. */
export function shownStatus(s: PendingState, choreId: string, kidId: string, status?: string): 'pending' | 'claimed' | 'approved' {
  let shown = status;
  for (const b of s.batches) {
    for (const a of b.actions) {
      if (a.type === 'claim' && a.choreId === choreId && a.kidId === kidId) shown = 'claimed';
      if (a.type === 'decide' && a.kind === 'chore' && a.id === choreId && a.kid_id === kidId) {
        shown = a.approve ? 'approved' : 'pending';
      }
    }
  }
  return shown === 'claimed' || shown === 'approved' ? shown : 'pending';
}

export function shownPoints(s: PendingState, kidId: string, points: number): number {
  return Math.floor(s.batches.reduce((p, b) => b.points[kidId] ?? p, points));
}

/** Has a parent's answer to this request been tapped already? */
export function isDecided(s: PendingState, kind: Decision['kind'], id: string, kidId: string): boolean {
  return s.batches.some((b) =>
    b.actions.some((a) => a.type === 'decide' && a.kind === kind && a.id === id && a.kid_id === kidId)
  );
}

if (typeof window !== 'undefined') {
  const leave = () => flushPending(true);
  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') leave();
  });
}
