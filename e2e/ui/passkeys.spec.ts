import { test, expect, type Page } from '@playwright/test';
import { TEST_USER, getAuthApiContext, getOrCacheTokens } from '../fixtures/cached-auth';
import { ApiHelpers } from '../fixtures/api-helpers';

/**
 * v1.1.0: sign in with a fingerprint or face, using Chromium's virtual authenticator.
 * The server must run with PASSKEY_ORIGIN set to this suite's FRONTEND_URL.
 */
test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chromium has a virtual authenticator');

async function fingerprint(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    },
  });
  return (ok: boolean) => cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: ok });
}

test('offered after the password, set up, used, refused, removed', async ({ page, playwright }) => {
  await getOrCacheTokens(playwright); // makes the account
  const ctx = await getAuthApiContext(playwright);
  if ((await new ApiHelpers(ctx).listKids()).length === 0) await new ApiHelpers(ctx).createKid({ name: 'Key' });
  expect((await (await ctx.get('/api/auth/passkeys/config')).json()).origin, 'PASSKEY_ORIGIN on the server').toBe(
    new URL(page.url() === 'about:blank' ? process.env.FRONTEND_URL || 'http://localhost:3103' : page.url()).origin
  );
  const verified = await fingerprint(page);

  // Signing out revokes this session only, so the suite's shared one stays valid.
  await page.goto('/login');
  await page.getByPlaceholder('you@example.com').fill(TEST_USER.email);
  await page.getByPlaceholder('••••••••').fill(TEST_USER.password);
  await page.locator('button[type=submit]').click();

  const offer = page.getByTestId('passkey-offer');
  await expect(offer).toBeVisible();
  await offer.getByRole('button', { name: 'Set it up' }).click();
  await expect(page.getByRole('heading', { name: /Fingerprint or face/ })).toBeVisible();

  const password = page.getByLabel('Your password');
  await password.fill('not the password');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong password');
  await password.fill(TEST_USER.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  const added = page.getByTestId('passkey-device');
  await expect(added).toContainText('Added today · Not used yet');

  // The same device twice
  await password.fill(TEST_USER.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toHaveText('This device is already set up.');

  const signOut = async () => {
    await page.getByTestId('account-button').click();
    await page.getByText('Sign out').click();
    await expect(page.getByTestId('passkey-login')).toBeVisible();
  };
  await signOut();
  await verified(false);
  await page.getByTestId('passkey-login').click();
  await expect(page.getByText("That didn't go through")).toBeVisible();
  await verified(true);
  await page.getByTestId('passkey-login').click();
  await expect(page.getByTestId('account-button')).toBeVisible();
  // Nothing to offer any more
  await expect(offer).toBeHidden();

  await page.goto('/passkeys');
  await expect(added).toContainText('Last used today');
  await added.getByRole('button', { name: /^Remove/ }).click();
  await added.getByRole('button', { name: 'Remove?' }).click();
  await expect(added).toHaveCount(0);

  await signOut();
  await page.getByTestId('passkey-login').click();
  await expect(page.getByText(/not set up|no longer|isn't/i)).toBeVisible();
  await ctx.dispose();
});
