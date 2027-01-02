import { Page } from '@playwright/test';

/**
 * Live updates keep one request open for as long as the page is, so the network is never
 * idle and `waitForLoadState('networkidle')` would wait forever. Tests that use it switch
 * live updates off; ui/live-updates.spec.ts covers them.
 */
export async function liveUpdatesOff(page: Page): Promise<void> {
  await page.route('**/api/live', (route) => route.fulfill({ status: 503 }));
}
