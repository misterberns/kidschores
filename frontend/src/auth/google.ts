const AFTER_KEY = 'kc_after_google';

/** Leave for Google's sign-in. False when this server has none. `after`: where to come back to. */
export function goToGoogle(after?: string): boolean {
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
  if (!clientId) return false;
  if (after) sessionStorage.setItem(AFTER_KEY, after);
  else sessionStorage.removeItem(AFTER_KEY);
  const googleOrigin = import.meta.env.VITE_GOOGLE_REDIRECT_ORIGIN || window.location.origin;
  const redirectUri = encodeURIComponent(`${googleOrigin}/auth/google/callback`);
  const scope = encodeURIComponent('openid email profile');
  window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${clientId}&redirect_uri=${redirectUri}&response_type=code&scope=${scope}&access_type=offline&prompt=consent`;
  return true;
}

/** Only ever a page of our own: nothing outside the app writes this. */
export function takeAfterGoogle(): string {
  const after = sessionStorage.getItem(AFTER_KEY);
  sessionStorage.removeItem(AFTER_KEY);
  return after === '/passkeys' ? after : '/';
}
