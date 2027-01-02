/** Long enough for somebody who goes straight on to Google's sign-in page to be gone. */
const SETTLED_MS = 3000;

/**
 * Starts the service worker and has it keep this version's files, so the app opens
 * without a connection.
 *
 * Not right away: in Safari's engine, leaving the page during the very first start leaves
 * the worker "installing", even after a reload, and removing it from here does not help.
 */
export async function startServiceWorker(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, SETTLED_MS));
  await navigator.serviceWorker.register('/sw.js');
  const { active } = await navigator.serviceWorker.ready;
  active?.postMessage({ type: 'SAVE_APP' });
}
