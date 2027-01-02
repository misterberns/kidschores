import { Page, Locator, expect } from '@playwright/test';

/**
 * Page Object Model for the Chores page (v0.20.0)
 *
 * "Today" shows one kid's chores in three groups (To do, Waiting for a parent, Done);
 * a tap on the circle marks a chore done and is sent five seconds later, unless undone.
 * "All" lists every chore with the kids it belongs to.
 */
export class ChoresPage {
  readonly page: Page;

  // Page elements
  readonly pageTitle: Locator;
  readonly choreCards: Locator;
  readonly emptyState: Locator;
  readonly loadingIndicator: Locator;

  readonly undoButton: Locator;

  constructor(page: Page) {
    this.page = page;

    // Main elements
    this.pageTitle = page.getByText(/chores/i).first();
    this.choreCards = page.locator('[data-testid^="chore-card-"]');
    this.emptyState = page.getByText(/no chores/i);
    this.loadingIndicator = page.getByText(/loading/i);

    this.undoButton = page.getByTestId('undo-bar').getByRole('button', { name: 'Undo' });
  }

  /**
   * Navigate to the chores page
   */
  async goto(): Promise<void> {
    await this.page.goto('/chores');
    await this.page.waitForLoadState('networkidle');
  }

  /**
   * Get chore card from list (broader selector)
   */
  getChoreCardByText(name: string): Locator {
    return this.choreCards.filter({ hasText: name });
  }

  /** Show one kid's day. With a single kid there is nothing to pick. */
  async selectKid(kidName: string): Promise<void> {
    const chips = this.page.getByRole('group', { name: 'Select kid' });
    if (await chips.isVisible()) await chips.getByRole('button', { name: kidName }).click();
  }

  /** Switch between "Today" and "All" */
  async show(view: 'Today' | 'All'): Promise<void> {
    await this.page.getByRole('group', { name: 'Which chores' }).getByRole('button', { name: view }).click();
  }

  /** Tap "I did it" and wait until the server has it. */
  async claimChore(choreName: string, kidName: string): Promise<void> {
    await this.selectKid(kidName);
    const sent = this.page.waitForResponse(
      (resp) => resp.url().includes('/claim') && resp.request().method() === 'POST',
      { timeout: 10000 }
    );
    await this.page.getByRole('button', { name: `I did it: ${choreName}` }).click();
    await expect(this.page.getByTestId('group-claimed').getByText(choreName)).toBeVisible();
    expect((await sent).ok()).toBe(true);
  }

  /** Which group a chore is in today */
  async getChoreStatus(choreName: string): Promise<'pending' | 'claimed' | 'approved'> {
    await expect(this.getChoreCardByText(choreName)).toBeVisible();
    for (const status of ['pending', 'claimed', 'approved'] as const) {
      if (await this.page.getByTestId(`group-${status}`).getByText(choreName).isVisible()) return status;
    }
    throw new Error(`${choreName} is in no group`);
  }

  /**
   * Get the points value for a chore
   */
  async getChorePoints(choreName: string): Promise<number> {
    const card = this.getChoreCardByText(choreName);
    await expect(card).toBeVisible();

    const cardText = await card.textContent();
    const match = cardText?.match(/(\d+)\s*(?:points|pts)/i);
    return match ? parseInt(match[1], 10) : 0;
  }

  /**
   * Check if a chore is visible
   */
  async isChoreVisible(choreName: string): Promise<boolean> {
    const card = this.getChoreCardByText(choreName);
    return await card.isVisible();
  }

  /**
   * Get all visible chore names
   */
  async getVisibleChoreNames(): Promise<string[]> {
    return this.page.locator('[data-testid^="chore-name-"]').allTextContents();
  }

  /**
   * Check if chores page shows empty state
   */
  async hasNoChores(): Promise<boolean> {
    return await this.emptyState.isVisible();
  }

  /**
   * Get the count of visible chore cards
   */
  async getChoreCount(): Promise<number> {
    return await this.choreCards.count();
  }

  /**
   * Wait for chores to load
   */
  async waitForChoresToLoad(): Promise<void> {
    await Promise.race([
      this.choreCards.first().waitFor({ state: 'visible', timeout: 10000 }),
      this.emptyState.waitFor({ state: 'visible', timeout: 10000 }),
    ]);
  }

  /** The kids a chore belongs to ("All" view) */
  async getAssignedKids(choreName: string): Promise<string[]> {
    await this.show('All');
    const text = await this.getChoreCardByText(choreName).locator('[data-testid^="chore-assigned-"]').textContent();
    return (text ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  }
}
