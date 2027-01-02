/**
 * What Home, Chores and Rewards showed last, kept on this device so they open without a
 * connection. It belongs to one signed-in person and is deleted when they sign out.
 */
import { dehydrate, hydrate, type DehydratedState, type QueryClient } from '@tanstack/react-query';

const SESSION_KEY = 'kc_session';
const PAGES_KEY = 'kc_saved_pages';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SAVE_EVERY_MS = 1000;
/** Everything those pages read. Nothing else is kept. */
const KEPT = ['kids', 'chores', 'categories', 'rewards', 'approvals', 'goals', 'challenges'];

interface SavedPages {
  version: string;
  user: string;
  at: number;
  state: DehydratedState;
}

let client: QueryClient | null = null;
/** Whose pages this tab holds. Another tab may have signed in somebody else since. */
let owner: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Full or switched off: the app works, just not without a connection.
    localStorage.removeItem(key);
  }
}

interface Session {
  user: { id: string };
}

export function readSession<T extends Session>(): T | null {
  return read<T>(SESSION_KEY);
}

export function saveSession(me: Session) {
  // Somebody else signed in: what the last person saw is not theirs.
  const before = owner ?? readSession()?.user.id;
  if (before && before !== me.user.id) forgetSavedPages();
  owner = me.user.id;
  write(SESSION_KEY, me);
}

export function forgetSavedPages() {
  clearTimeout(timer);
  timer = undefined;
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(PAGES_KEY);
  owner = null;
  client?.clear();
}

function save() {
  clearTimeout(timer);
  timer = undefined;
  const user = readSession()?.user.id;
  if (!client || !user || user !== owner) return;
  const state = dehydrate(client, {
    shouldDehydrateMutation: () => false,
    shouldDehydrateQuery: (q) => q.state.status === 'success' && KEPT.includes(String(q.queryKey[0])),
  });
  write(PAGES_KEY, { version: __APP_VERSION__, user, at: Date.now(), state } satisfies SavedPages);
}

/** Put back what was saved, then keep saving. */
export function bindSavedPages(queryClient: QueryClient) {
  client = queryClient;
  owner = readSession()?.user.id ?? null;
  const saved = read<SavedPages>(PAGES_KEY);
  const mine = saved && saved.user === owner;
  // Another version may expect other data.
  if (saved && mine && saved.version === __APP_VERSION__ && Date.now() - saved.at < MAX_AGE_MS) {
    hydrate(queryClient, saved.state);
  } else {
    localStorage.removeItem(PAGES_KEY);
  }
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    timer ??= setTimeout(save, SAVE_EVERY_MS);
  });
  // Signed out, or somebody else signed in, in another tab: start over as they are now.
  window.addEventListener('storage', (e) => {
    if (e.key === SESSION_KEY && owner && readSession()?.user.id !== owner) window.location.reload();
  });
  // A short look at the app counts too.
  window.addEventListener('pagehide', () => {
    if (timer) save();
  });
}
