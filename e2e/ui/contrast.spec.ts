/**
 * Automated color-contrast gate (axe-core).
 *
 * Exists because v0.10.0 shipped an INVISIBLE white-on-white Allowance balance
 * card in light theme: Playwright's toBeVisible() is layout visibility, not
 * perceivability, so all behavioral tests passed. This spec runs the axe
 * `color-contrast` rule on the main pages in BOTH themes and fails CI on
 * insufficient (or zero) text contrast.
 *
 * The signed-out pages joined in v1.0.1: "Sign In" was white on bright cyan in
 * the dark theme for months because this only visited signed-in pages.
 */
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { authenticatePage, getAuthApiContext } from '../fixtures/cached-auth';
import { ApiHelpers } from '../fixtures/api-helpers';

const PAGES = ['/', '/allowance', '/chores', '/rewards', '/admin', '/help', '/notifications'];
const SIGNED_OUT = [
  '/login', '/register', '/forgot-password', '/auth/google/callback',
  // without a token these show an error, with one the form
  '/reset-password', '/reset-password?token=t', '/accept-invitation', '/accept-invitation?token=t',
];
const THEMES = ['light', 'dark'] as const;

/** Axe skips disabled buttons, and most forms start with one. */
async function expectReadable(page: Page) {
  await page.evaluate(() => document.querySelectorAll('button:disabled').forEach((b) => b.removeAttribute('disabled')));
  await page.waitForTimeout(800); // let count-up animations and color transitions settle

  const results = await new AxeBuilder({ page })
    .withRules(['color-contrast'])
    // decorative/animated layers axe can't reliably judge
    .exclude('[aria-hidden="true"]')
    .analyze();

  const violations = results.violations.map(v => ({
    rule: v.id,
    nodes: v.nodes.slice(0, 5).map(n => ({
      target: n.target.join(' '),
      summary: n.failureSummary?.split('\n')[1]?.trim(),
    })),
  }));

  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

for (const theme of THEMES) {
  for (const path of SIGNED_OUT) {
    test(`no contrast violations signed out on ${path} (${theme})`, async ({ page }) => {
      await page.addInitScript((m) => localStorage.setItem('kidschores-theme-mode', m), theme);
      await page.route(/verify-(reset|invitation)-token/, (route) =>
        route.fulfill({ json: { valid: true, email: 'demo@example.com', name: 'Demo', parent_name: 'Demo' } }));
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      if (path.includes('token=')) await expect(page.locator('input[type="password"]').first()).toBeVisible();
      await expect(page.locator('a, button').first()).toBeVisible();
      await expectReadable(page);
    });
  }

  // Each push message has its own color, and a test browser only ever shows one of them.
  for (const [state, message] of [
    ['unsupported', 'Push notifications are not supported in this browser'],
    ['on', 'Push notifications are enabled'],
    ['blocked', 'Notifications blocked'],
  ]) {
    test(`no contrast violations with push ${state} (${theme})`, async ({ page, playwright }) => {
      await authenticatePage(page, playwright);
      await page.addInitScript(([m, s]) => {
        localStorage.setItem('kidschores-theme-mode', m);
        if (s === 'unsupported') {
          delete (window as { PushManager?: unknown }).PushManager;
          return;
        }
        Object.defineProperty(Notification, 'permission', { get: () => (s === 'on' ? 'granted' : 'denied') });
        PushManager.prototype.getSubscription = async () => (s === 'on' ? ({ endpoint: 'https://example.com/push' } as PushSubscription) : null);
      }, [theme, state]);
      await page.goto('/notifications');
      await expect(page.getByText(message)).toBeVisible();
      await expectReadable(page);
    });
  }

  // v1.1.0: the messages and states without a connection, and the passkey cards.
  test.describe(() => {
    // Requests that pass through a service worker can miss the answers faked here.
    test.use({ serviceWorkers: 'block' });

    test(`no contrast violations offline (${theme})`, async ({ page, playwright }) => {
      const ctx = await getAuthApiContext(playwright);
      const api = new ApiHelpers(ctx);
      const kid = await api.createKid({ name: `Con-${Date.now()}` }); await api.createKid({ name: 'Sib' }); // one kid alone gets no buttons
      const chore = await api.createChore({ name: 'Contrast', icon: 'brush', default_points: 5, assigned_kids: [kid.id], recurring_frequency: 'daily' });
      await ctx.dispose();
      await page.addInitScript((m) => localStorage.setItem('kidschores-theme-mode', m), theme);
      await authenticatePage(page, playwright);
      await page.evaluate(([choreId, kidId]) => {
        const user = JSON.parse(localStorage.getItem('kc_session')!).user.id;
        localStorage.setItem('kc_not_sent', JSON.stringify([{ tapId: 'contrast1', user, name: 'Dishes', why: 'The day was over.' }]));
        localStorage.setItem('kc_unsent', JSON.stringify([{ tapId: 'contrast2', user, choreId, kidId, name: 'Contrast', at: Date.now() }]));
        localStorage.setItem('kc_active_kid', kidId);
      }, [chore.id, kid.id]);
      await page.route('**/api/health', (r) => r.abort());
      await page.route('**/api/chores/*/claim', (r) => r.abort());
      await page.goto('/chores');
      await page.getByRole('button', { name: kid.name }).click();
      await expect(page.getByTestId('offline-strip')).toBeVisible();
      await expect(page.getByTestId('not-sent')).toBeVisible();
      await expect(page.getByTestId('group-unsent')).toBeVisible();
      await expectReadable(page);
    });

    test(`no contrast violations with passkeys (${theme})`, async ({ page, playwright }) => {
      const origin = new URL(process.env.FRONTEND_URL || 'http://localhost:3103').origin;
      await page.addInitScript((m) => {
        localStorage.setItem('kidschores-theme-mode', m);
        sessionStorage.setItem('kc_offer_passkey', '1');
        const key = (window.PublicKeyCredential ??= function () {} as never);
        Object.defineProperty(key, 'isUserVerifyingPlatformAuthenticatorAvailable', { value: async () => true });
      }, theme);
      await page.route('**/api/auth/passkeys/config', (r) => r.fulfill({ json: { origin } }));
      await page.route('**/api/auth/passkeys', (r) => r.fulfill({
        json: { needs: 'password', google_recent: false, passkeys: [{ id: '1', name: 'iPhone', created_at: '2027-01-01T12:00:00', last_used: null }] },
      }));
      await page.goto('/login');
      await expect(page.getByTestId('passkey-login')).toBeVisible();
      await expectReadable(page);
      await authenticatePage(page, playwright);
      await expect(page.getByTestId('passkey-offer')).toBeVisible();
      await expectReadable(page);
      await page.goto('/passkeys');
      await expect(page.getByTestId('passkey-device')).toBeVisible();
      await page.getByRole('button', { name: 'Remove iPhone' }).click();
      await expectReadable(page);
    });
  });

  for (const path of PAGES) {
    test(`no contrast violations on ${path} (${theme})`, async ({ page, playwright }) => {
      await authenticatePage(page, playwright);
      await page.goto(path);
      await page.evaluate((m) => {
        localStorage.setItem('kidschores-theme-mode', m);
      }, theme);
      await page.reload();
      await page.waitForLoadState('networkidle');
      await expectReadable(page);
    });
  }
}
