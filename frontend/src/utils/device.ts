/** What a person would call this device. */
export function deviceName(ua = navigator.userAgent, touch = navigator.maxTouchPoints): string {
  if (/iPhone/.test(ua)) return 'iPhone';
  // An iPad says it is a Mac, but no Mac has a touch screen.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows computer';
  return 'This device';
}

/** "phone", "tablet" or "computer", for "Saved on this ...". */
export function deviceKind(name = deviceName()): string {
  if (/phone/i.test(name)) return 'phone';
  if (/ipad|tablet/i.test(name)) return 'tablet';
  return name === 'This device' ? 'device' : 'computer';
}
