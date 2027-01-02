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
import { authenticatePage } from '../fixtures/cached-auth';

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
