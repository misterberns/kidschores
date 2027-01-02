/**
 * Instant taps with Undo (v1.0.0).
 *
 * A tap shows its result at once and is sent five seconds later, so Undo means
 * "never sent" and needs no reverse call on the server. The next tap sends the one
 * before it right away (its Undo is gone from the screen), and sends run one after
 * the other. Leaving the app or signing out sends whatever is still waiting.
 *
 * The result stays on screen until the lists have been read again, so a row never
 * jumps back for a moment. If sending fails, it does go back, with a message.
 *
 * "I did it" also works without a connection (v1.1.0). Each of those taps is written to
 * the device first and crossed off once the server has answered, so none is lost when
 * the app closes. The server knows a tap by its id, so sending one twice is harmless.
 * Answers from a parent are never kept: by the time they arrive, they may be wrong.
 */
import { useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { API_URL, approvalsApi, choresApi } from '../api/client';
import type { Decision } from '../api/client';
import { isOffline, onReconnect } from '../offline/connection';
import { deviceKind } from '../utils/device';

export const UNDO_MS = 5000;
const TRY_AGAIN_MS = 30000;

export type PendingAction =
  | { type: 'claim'; choreId: string; kidId: string; tapId?: string }
  | ({ type: 'decide' } & Decision);

/** "I did it", as it is kept on the device until the server has it. */
interface Tap {
  tapId: string;
  user: string;
  choreId: string;
  kidId: string;
  name: string;
  at: number;
}

interface NotSent {
  tapId: string;
  user: string;
  name: string;
  why: string;
}

interface Batch {
  /** Who tapped. It is never sent as anybody else. */
  user: string | null;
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
  /** Kept on this device, to be sent when there is a connection. */
  unsent: Tap[];
  /** The server would not take these any more. */
  notSent: NotSent[];
  /** A short message without anything to undo. */
  note: string | null;
}

const UNSENT_KEY = 'kc_unsent';
const NOT_SENT_KEY = 'kc_not_sent';

function readList<T>(key: string): T[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(list) ? (list as T[]) : [];
  } catch {
    return [];
  }
}

function writeList(key: string, list: unknown[]) {
  try {
    if (list.length) localStorage.setItem(key, JSON.stringify(list));
    else localStorage.removeItem(key);
  } catch {
    /* no storage: the tap still goes out the normal way */
  }
}

let state: PendingState = { batches: [], undo: null, unsent: [], notSent: [], note: null };
/** Whose taps these are. Another person on the same device must not send them. */
let user: string | null = '';
let noteTimer: ReturnType<typeof setTimeout> | undefined;
let againTimer: ReturnType<typeof setTimeout> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let nextId = 1;
let queue: Promise<void> = Promise.resolve();
let client: QueryClient | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<PendingState>) {
  state = { ...state, ...next };
  const inHand = new Set(state.batches.flatMap((b) => b.actions.map((a) => (a.type === 'claim' ? a.tapId : undefined))));
  state.unsent = readList<Tap>(UNSENT_KEY).filter((t) => t.user === user && !inHand.has(t.tapId));
  state.notSent = readList<NotSent>(NOT_SENT_KEY).filter((n) => n.user === user);
  listeners.forEach((l) => l());
}

function crossOff(tapIds: (string | undefined)[]) {
  writeList(UNSENT_KEY, readList<Tap>(UNSENT_KEY).filter((t) => !tapIds.includes(t.tapId)));
}

/** Who is signed in now (null: nobody). Sends what this person could not send before. */
export function setPendingUser(id: string | null) {
  if (id === user) return;
  user = id;
  set({});
  sendUnsent();
}

export function dismissNotSent(tapId: string) {
  writeList(NOT_SENT_KEY, readList<NotSent>(NOT_SENT_KEY).filter((n) => n.tapId !== tapId));
  set({});
}

function say(note: string) {
  clearTimeout(noteTimer);
  set({ note });
  noteTimer = setTimeout(() => set({ note: null }), UNDO_MS);
}

/** Only available on https; anything unlikely to repeat will do. */
const newTapId = () => crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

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
  const batch: Batch = {
    user,
    id: nextId++,
    actions: actions.map((a) => (a.type === 'claim' ? { ...a, tapId: newTapId() } : a)),
    names,
    points,
  };
  const taps = batch.actions.flatMap((a, i): Tap[] =>
    a.type === 'claim' && user !== null
      ? [{ tapId: a.tapId!, user, choreId: a.choreId, kidId: a.kidId, name: names[i], at: Date.now() }]
      : []
  );
  if (taps.length) writeList(UNSENT_KEY, [...readList<Tap>(UNSENT_KEY), ...taps]);
  set({ batches: [...state.batches, batch], undo: { id: batch.id, message } });
  timer = setTimeout(() => flushPending(), UNDO_MS);
}

export function undoLast() {
  const id = state.undo?.id;
  if (id === undefined) return;
  clearTimeout(timer);
  crossOff(tapIds(state.batches.find((b) => b.id === id)));
  set({ batches: state.batches.filter((b) => b.id !== id), undo: null });
}

const tapIds = (batch?: Batch) => (batch?.actions ?? []).flatMap((a) => (a.type === 'claim' ? [a.tapId] : []));

/** Send the waiting tap now. `leaving`: the page may close before a normal request finishes. */
export function flushPending(leaving = false) {
  const batch = state.batches.find((b) => b.id === state.undo?.id);
  if (!batch) return;
  clearTimeout(timer);
  if (batch.actions[0].type === 'claim' && isOffline()) {
    // Already written down. It goes out when the connection is back.
    set({ undo: null, batches: state.batches.filter((b) => b.id !== batch.id) });
    return;
  }
  set({ undo: null });
  const early = leaving ? sendKeepalive(batch.actions) : null;
  early?.catch(() => {}); // handled below, once earlier sends are through
  queue = queue.then(async () => {
    if (!early && batch.user !== user) {
      // Somebody else signed in meanwhile. A chore stays on the device for its owner.
      set({ batches: state.batches.filter((b) => b.id !== batch.id) });
      return;
    }
    try {
      const sent = early ? await early : null;
      if (!sent && batch.user !== user) throw new Error('signed out');
      // A page that is still open can retry what the quick send could not do
      // (an expired session, which the normal client refreshes).
      reportRefused(batch, sent ?? (await send(batch.actions)));
    } catch (error) {
      if (batch.actions[0].type === 'claim' && isNoAnswer(error)) {
        set({ batches: state.batches.filter((b) => b.id !== batch.id) });
        tryAgainLater();
        return;
      }
      reportError(batch, error);
    }
    await refresh();
    crossOff(tapIds(batch));
    set({ batches: state.batches.filter((b) => b.id !== batch.id) });
  });
}

interface Refusal {
  response?: { status: number; data?: { detail?: unknown } };
}

/** The server did not get to decide: no connection, trouble on its side, a session to
 *  renew, or an answer that is not from this app at all (a proxy, while it restarts). */
function isNoAnswer(error: unknown): boolean {
  const response = (error as Refusal)?.response;
  if (!response?.data?.detail) return true;
  return response.status === 401 || response.status === 429 || response.status >= 500;
}

function tryAgainLater(ms = TRY_AGAIN_MS) {
  clearTimeout(againTimer);
  againTimer = setTimeout(sendUnsent, ms);
}

/** Send the taps kept on this device, oldest first. */
export function sendUnsent() {
  queue = queue.then(async () => {
    const sent: string[] = [];
    const done: string[] = [];
    for (const tap of state.unsent) {
      if (isOffline() || tap.user !== user) break;
      if (Date.now() - tap.at < UNDO_MS) {
        // Made a moment ago, perhaps in another tab, where it can still be undone.
        tryAgainLater(UNDO_MS);
        break;
      }
      // The time passed since, not the time of day: this device's clock may be wrong.
      const seconds_ago = Math.max(0, Math.round((Date.now() - tap.at) / 1000));
      try {
        await choresApi.claim(tap.choreId, tap.kidId, { tap_id: tap.tapId, seconds_ago });
        sent.push(tap.name);
      } catch (error) {
        if (isNoAnswer(error)) {
          tryAgainLater();
          break;
        }
        const detail = (error as Refusal).response?.data?.detail;
        // Somebody marked it on another device meanwhile: it is where it should be.
        if (detail === 'Chore already claimed today') sent.push(tap.name);
        else {
          const why =
            detail === 'That day is over'
              ? `This ${deviceKind()} came back online after the day was over.`
              : `${typeof detail === 'string' ? detail.replace(/\.$/, '') : 'Something went wrong'}.`;
          const { tapId, name } = tap;
          const before = readList<NotSent>(NOT_SENT_KEY).filter((n) => n.tapId !== tapId);
          writeList(NOT_SENT_KEY, [...before, { tapId, user: tap.user, name, why }]);
        }
      }
      done.push(tap.tapId);
    }
    if (!done.length) return;
    await refresh();
    crossOff(done);
    set({});
    if (sent.length) say(`Back online. ${sent.length === 1 ? `${sent[0]} was` : `${sent.length} chores were`} sent.`);
  });
}

/** One entry per action: null when it went through, or the server's reason. */
type Outcome = (string | null)[];

function request(actions: PendingAction[]) {
  const first = actions[0];
  return first.type === 'claim'
    ? { url: `/chores/${first.choreId}/claim`, body: { kid_id: first.kidId, tap_id: first.tapId } }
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
    await choresApi.claim(first.choreId, first.kidId, { tap_id: first.tapId });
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

export type ShownStatus = 'pending' | 'unsent' | 'claimed' | 'approved';

/** Chores marked done that the server doesn't know about yet. */
export function countUnsent(s: PendingState): number {
  const inHand = s.batches.filter((b) => b.actions[0].type === 'claim').length;
  return s.unsent.length + (isOffline() ? inHand : 0);
}

/** Today's status of a chore for a kid, with waiting taps applied. */
export function shownStatus(s: PendingState, choreId: string, kidId: string, status?: string): ShownStatus {
  let shown = status;
  if (shown !== 'claimed' && shown !== 'approved' && s.unsent.some((t) => t.choreId === choreId && t.kidId === kidId)) {
    shown = 'unsent';
  }
  for (const b of s.batches) {
    for (const a of b.actions) {
      if (a.type === 'claim' && a.choreId === choreId && a.kidId === kidId) shown = isOffline() ? 'unsent' : 'claimed';
      if (a.type === 'decide' && a.kind === 'chore' && a.id === choreId && a.kid_id === kidId) {
        shown = a.approve ? 'approved' : 'pending';
      }
    }
  }
  return shown === 'unsent' || shown === 'claimed' || shown === 'approved' ? shown : 'pending';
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
  onReconnect(sendUnsent);
  // Another tab of the app sent or added something.
  window.addEventListener('storage', (e) => {
    if (e.key === UNSENT_KEY || e.key === NOT_SENT_KEY) set({});
  });
  const leave = () => flushPending(true);
  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') leave();
  });
}
