/** "at 4:12 PM", with the day when that wasn't today. */
export function savedAt(ms: number, now = new Date()): string {
  const then = new Date(ms);
  const time = then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (then.toDateString() === now.toDateString()) return `at ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (then.toDateString() === yesterday.toDateString()) return `yesterday at ${time}`;
  return `${then.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} at ${time}`;
}
