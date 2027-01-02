import { Page, Locator, expect } from '@playwright/test';

/**
 * Page Object Model for the Rewards page
 *
 * This page displays:
 * - Available rewards that can be redeemed
 * - Point costs for each reward
 * - Redeem buttons
 */
export class RewardsPage {
  readonly page: Page;

  // Page elements
  readonly pageTitle: Locator;
  readonly rewardCards: Locator;
  readonly emptyState: Locator;
  readonly loadingIndicator: Locator;

  constructor(page: Page) {
    this.page = page;

    // Main elements
    this.pageTitle = page.getByText(/rewards/i).first();
    this.rewardCards = page.locator('[data-testid^="reward-card-"]');
    this.emptyState = page.getByText(/no rewards|reward shop is empty/i);
    this.loadingIndicator = page.getByText(/loading/i);
  }

  /**
   * Navigate to the rewards page
   */
  async goto(): Promise<void> {
    await this.page.goto('/rewards');
    await this.page.waitForLoadState('networkidle');
  }

  /**
   * Get reward card from list (broader selector)
   */
  getRewardCardByText(name: string): Locator {
    return this.rewardCards.filter({ hasText: name });
  }

  /** Ask for a reward: "Get it", then "Ask a parent" */
  async redeemReward(rewardName: string, kidName: string): Promise<void> {
    const chips = this.page.getByRole('group', { name: 'Select kid' });
    if (await chips.isVisible()) await chips.getByRole('button', { name: kidName }).click();

    await this.page.getByRole('button', { name: `Get it: ${rewardName}` }).click();
    const sheet = this.page.getByRole('dialog');
    await expect(sheet.getByText(new RegExp(`${kidName} will have`))).toBeVisible();
    await sheet.getByRole('button', { name: 'Ask a parent' }).click();
    await expect(sheet.getByText('Sent to a parent')).toBeVisible();
    await sheet.getByRole('button', { name: 'OK' }).click();
  }

  /**
   * Get the cost (in points) of a reward
   */
  async getRewardCost(rewardName: string): Promise<number> {
    const text = await this.getRewardCardByText(rewardName).locator('[data-testid^="reward-cost-"]').textContent();
    return parseInt((text ?? '').replace(/,/g, ''), 10);
  }

  /**
   * Check if a reward is visible
   */
  async isRewardVisible(rewardName: string): Promise<boolean> {
    const card = this.getRewardCardByText(rewardName);
    return await card.isVisible();
  }

  /**
   * Get all visible reward names
   */
  async getVisibleRewardNames(): Promise<string[]> {
    return this.page.locator('[data-testid^="reward-name-"]').allTextContents();
  }

  /**
   * Check if rewards page shows empty state
   */
  async hasNoRewards(): Promise<boolean> {
    return await this.emptyState.isVisible();
  }

  /**
   * Get the count of visible reward cards
   */
  async getRewardCount(): Promise<number> {
    return await this.rewardCards.count();
  }

  /**
   * Wait for rewards to load
   */
  async waitForRewardsToLoad(): Promise<void> {
    await Promise.race([
      this.rewardCards.first().waitFor({ state: 'visible', timeout: 10000 }),
      this.emptyState.waitFor({ state: 'visible', timeout: 10000 }),
    ]);
  }

  /** "Get it" when the selected kid has the points, "… to go · Save" when not */
  async canRedeem(rewardName: string): Promise<boolean> {
    const card = this.getRewardCardByText(rewardName);
    await expect(card).toBeVisible();
    return card.getByRole('button', { name: `Get it: ${rewardName}` }).isVisible();
  }
}
