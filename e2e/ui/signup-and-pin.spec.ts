import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { ApiHelpers } from '../fixtures/api-helpers';
import { authenticatePage, getAuthApiContext } from '../fixtures/cached-auth';

/** v1.2.0: sign-up by invitation only, and the current PIN before a new one. */

for (const theme of ['light', 'dark']) {
  test(`closed sign-up says so, readable (${theme})`, async ({ page }) => {
    await page.addInitScript((m) => localStorage.setItem('kidschores-theme-mode', m), theme);
    await page.route('**/api/auth/signup', (r) => r.fulfill({ json: { open: false } }));
    await page.goto('/login');
    await expect(page.getByText('Ask a parent in your family to invite you.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign up' })).toBeHidden();
    await page.goto('/register');
    await expect(page.getByRole('heading', { name: 'New accounts are by invitation only' })).toBeVisible();
    await expect(page.getByLabel('Email')).toBeHidden();
    const { violations } = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
    expect(violations).toEqual([]);
    await page.getByRole('link', { name: 'Back to sign in' }).click();
    await expect(page).toHaveURL(/login$/);
  });
}

test('sign-up is offered while it is open', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('link', { name: 'Sign up' })).toBeVisible();
});

test('a new PIN needs the current one', async ({ page, playwright }) => {
  const name = `Pin-${Date.now()}`;
  const ctx = await getAuthApiContext(playwright);
  if ((await new ApiHelpers(ctx).listKids()).length === 0) await new ApiHelpers(ctx).createKid({ name: 'Pin kid' });
  const made = await (await ctx.post('/api/parents', { data: { name, pin: '1111' } })).json();
  await authenticatePage(page, playwright);
  await page.goto('/admin');
  await page.getByTestId('tab-parents').click();
  const card = page.getByTestId(`entity-parent-${made.id}`);
  await expect(card).toContainText('PIN set');
  await card.getByRole('button', { name: 'Edit' }).click();
  const save = page.getByRole('button', { name: 'Save' });
  await page.getByLabel(/^New PIN/).fill('2222');
  await expect(save).toBeDisabled();
  await page.getByLabel('Current PIN, or your own password').fill('9999');
  await save.click();
  await expect(page.getByText('enter the current PIN or your own password')).toBeVisible();
  await page.getByLabel('Current PIN, or your own password').fill('1111');
  await save.click();
  await expect(page.getByLabel(/^New PIN/)).toBeHidden();
  expect((await ctx.post(`/api/parents/${made.id}/verify-pin`, { data: { pin: '2222' } })).ok()).toBe(true);

  const me = await (await ctx.get('/api/auth/me')).json();
  if (me.parent) {
    await page.getByTestId(`entity-parent-${me.parent.id}`).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete' }).last().click();
    await expect(page.getByText("You can't remove yourself")).toBeVisible();
  }
  await ctx.delete(`/api/parents/${made.id}`);
  await ctx.dispose();
});
