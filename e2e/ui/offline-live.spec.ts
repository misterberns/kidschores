import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { ApiHelpers } from '../fixtures/api-helpers';
import { getAuthApiContext, getOrCacheTokens } from '../fixtures/cached-auth';

/** v1.1.0: use without a connection, and changes that show up on other devices. */

const RUN = Date.now().toString(36);
const KID = `Off-${RUN}`;

let kidId: string;
const chore: Record<'trash' | 'dishes' | 'asked' | 'live', string> = { trash: '', dishes: '', asked: '', live: '' };

test.beforeAll(async ({ playwright }) => {
  const ctx = await getAuthApiContext(playwright);
  const api = new ApiHelpers(ctx);
  kidId = (await api.createKid({ name: KID })).id;
  await api.createKid({ name: `Sib-${RUN}` }); // one kid alone gets no buttons to pick from
  for (const key of Object.keys(chore) as (keyof typeof chore)[]) {
    const made = await api.createChore({
      name: `${key} ${RUN}`,
      icon: 'brush',
      default_points: 5,
      assigned_kids: [kidId],
      recurring_frequency: 'daily',
    });
    chore[key] = made.id;
  }
  await api.claimChore(chore.asked, kidId);
  await ctx.dispose();
});

/** A signed-in device with live updates on, unlike the shared fixtures. */
async function device(context: BrowserContext, playwright: unknown): Promise<Page> {
  const tokens = await getOrCacheTokens(playwright);
  const page = await context.newPage();
  await page.goto('/login');
  await page.evaluate((t) => {
    localStorage.setItem('kc_access_token', t.accessToken);
    localStorage.setItem('kc_refresh_token', t.refreshToken);
  }, tokens);
  return page;
}

async function today(page: Page) {
  await page.goto('/chores');
  await page.getByRole('button', { name: KID }).first().click();
  await expect(page.getByTestId('group-pending')).toBeVisible();
}

/** The app's files and what the page showed are on the device. */
async function saved(page: Page) {
  await expect
    .poll(() => page.evaluate(async () => ({
      files: !!(await caches.match('/index.html')),
      pages: !!localStorage.getItem('kc_saved_pages'),
    })), { timeout: 15000 })
    .toEqual({ files: true, pages: true });
}

test('works without a connection, and sends what was marked done', async ({ context, playwright }) => {
  const page = await device(context, playwright);
  await page.goto('/');
  await expect(page.getByTestId(`approve-chore-btn-${chore.asked}`)).toBeVisible();
  await today(page);
  await saved(page);

  await context.setOffline(true);
  const strip = page.getByTestId('offline-strip');
  await expect(strip).toContainText("You're offline. Showing what was saved at");

  // Open the app again: it comes up, signed in, with what it knew.
  await page.goto('/');
  await expect(strip).toContainText('You can approve again once you');
  await expect(page.getByTestId(`approve-chore-btn-${chore.asked}`)).toBeDisabled();
  await expect(page.getByTestId(`deny-chore-btn-${chore.asked}`)).toBeDisabled();

  // Pages that are not saved say so.
  await page.goto('/allowance');
  await expect(page.getByTestId('needs-connection')).toBeVisible();

  await today(page);
  await page.getByTestId(`claim-btn-${chore.trash}`).click();
  const unsent = page.getByTestId('group-unsent');
  await expect(unsent).toContainText(`trash ${RUN}`);
  await expect(unsent).toContainText(/Saved on this (phone|tablet|computer)/);
  await expect(strip).toContainText("1 chore will send when you're back.");

  // Closing the app does not lose it.
  await page.waitForTimeout(5500);
  await today(page);
  await expect(unsent).toContainText(`trash ${RUN}`);

  await context.setOffline(false);
  await expect(page.getByTestId('note-bar')).toHaveText(`Back online. trash ${RUN} was sent.`, { timeout: 15000 });
  await expect(strip).toBeHidden();
  await expect(page.getByTestId('group-claimed')).toContainText(`trash ${RUN}`);
  await expect(unsent).toBeHidden();

  // Once, and only once.
  const ctx = await getAuthApiContext(playwright);
  const waiting = await new ApiHelpers(ctx).getPendingApprovals();
  expect(waiting.chores.filter((c) => c.chore_id === chore.trash)).toHaveLength(1);
  await ctx.dispose();
});

test('says so when a chore came too late', async ({ context, playwright }) => {
  const page = await device(context, playwright);
  await today(page);
  await saved(page);
  await context.setOffline(true);
  await expect(page.getByTestId('offline-strip')).toBeVisible();
  await page.getByTestId(`claim-btn-${chore.dishes}`).click();
  await page.waitForTimeout(5500);
  // Two days go by.
  await page.evaluate(() => {
    const taps = JSON.parse(localStorage.getItem('kc_unsent')!);
    localStorage.setItem('kc_unsent', JSON.stringify(taps.map((t: { at: number }) => ({ ...t, at: t.at - 2 * 86400000 }))));
  });
  await today(page);
  await context.setOffline(false);
  const notice = page.getByTestId('not-sent');
  await expect(notice).toContainText(new RegExp(`Not sent: dishes ${RUN}\\. This \\w+ came back online after the day was over\\.`), { timeout: 15000 });
  await notice.getByRole('button').click();
  await expect(notice).toBeHidden();
  await today(page);
  await expect(notice).toBeHidden();
});

test('signing out deletes the saved pages', async ({ context, playwright }) => {
  const page = await device(context, playwright);
  await today(page);
  await saved(page);
  // The shared session must survive this test.
  await page.route('**/api/auth/logout', (r) => r.fulfill({ status: 200, json: {} }));
  await page.goto('/'); // phones have the account button only here
  await page.getByTestId('account-button').click();
  await page.getByText('Sign out').click();
  await page.waitForURL('**/login');
  await page.waitForTimeout(1500);
  const kept = await page.evaluate(() => Object.keys(localStorage).filter((k) => /session|saved|token/.test(k)));
  expect(kept).toEqual([]);
  expect(await page.evaluate(async () => {
    const urls = (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)))).flat();
    return urls.filter((u) => u.includes('/api/'));
  })).toEqual([]);
});

test('a change on one device shows on the other within seconds', async ({ browser, playwright }: { browser: Browser; playwright: unknown }) => {
  const [a, b] = await Promise.all([browser.newContext(), browser.newContext()]);
  const [parent, kid] = await Promise.all([device(a, playwright), device(b, playwright)]);
  await parent.addInitScript(() => {
    (window as unknown as { shown: number[] }).shown = [];
    Object.defineProperty(navigator, 'setAppBadge', {
      value: async (n: number) => void (window as unknown as { shown: number[] }).shown.push(n),
    });
  });
  await parent.goto('/');
  await expect(parent.getByTestId(`approve-chore-btn-${chore.asked}`)).toBeVisible();
  const before = await parent.evaluate(() => (window as unknown as { shown: number[] }).shown.at(-1));
  await today(kid);
  await kid.waitForTimeout(1000);

  await kid.getByTestId(`claim-btn-${chore.live}`).click();
  // 5 seconds to undo, then it is sent. The usual check would take up to 30.
  await expect(parent.getByTestId(`approve-chore-btn-${chore.live}`)).toBeVisible({ timeout: 9000 });
  await expect.poll(() => parent.evaluate(() => (window as unknown as { shown: number[] }).shown.at(-1))).toBe(before! + 1);

  await parent.getByTestId(`approve-chore-btn-${chore.live}`).click();
  await expect(kid.getByTestId('group-approved')).toContainText(`live ${RUN}`, { timeout: 9000 });
  await Promise.all([a.close(), b.close()]);
});
