/** The number on the installed app's icon: requests waiting for a parent. */
export function setIconNumber(n: number) {
  // Only an installed app has an icon; elsewhere this does nothing or is refused.
  const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void> };
  nav.setAppBadge?.(n).catch(() => {});
}

export function clearIconNumber() {
  const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
  nav.clearAppBadge?.().catch(() => {});
}
