import { test, expect } from '../fixtures/test-database';
import { ChoresPage } from '../pages/ChoresPage';

// Generate unique names for test data to avoid conflicts with leftover data
const uniqueId = () => Date.now().toString(36) + Math.random().toString(36).substr(2, 5);

test.describe('Chores Page', () => {
  let choresPage: ChoresPage;
  let kidId: string;
  let choreId: string;
  let testId: string;
  let kidName: string;
  let choreName: string;

  test.beforeEach(async ({ authenticatedPage, authApiContext, resetDatabase }) => {
    // Try to reset, but tests should still work with leftover data
    try {
      await resetDatabase();
    } catch (e) {
      console.log('Reset failed, continuing with existing data');
    }
    choresPage = new ChoresPage(authenticatedPage);
    testId = uniqueId();
    kidName = `ChoreKid_${testId}`;
    choreName = `Chore_${testId}`;

    // Create a kid and chore via API with unique names
    const kidResp = await authApiContext.post('/api/kids', { data: { name: kidName, enable_notifications: true } });
    const kid = await kidResp.json();
    kidId = kid.id;

    const choreResp = await authApiContext.post('/api/chores', {
      data: {
        name: choreName,
        description: 'Tidy up your bedroom',
        icon: 'brush',
        default_points: 25,
        assigned_kids: [kidId],
        shared_chore: false,
        recurring_frequency: 'daily',
        allow_multiple_claims_per_day: false,
      },
    });
    const chore = await choreResp.json();
    choreId = chore.id;
  });

  test.describe('Page Load', () => {
    test('should load chores page', async ({ authenticatedPage }) => {
      await choresPage.goto();
      await expect(authenticatedPage).toHaveURL(/\/chores/);
    });

    test('should show chore cards', async ({ authenticatedPage }) => {
      await choresPage.goto();
      await choresPage.waitForChoresToLoad();

      expect(await choresPage.isChoreVisible(choreName)).toBe(true);
    });

    test('should show empty state when no chores', async ({ authenticatedPage, authApiContext }) => {
      // Delete the chore created in beforeEach
      await authApiContext.delete(`/api/chores/${choreId}`);

      await choresPage.goto();
      await choresPage.waitForChoresToLoad();

      expect(await choresPage.hasNoChores()).toBe(true);
    });
  });

  test.describe('Chore Display', () => {
    test('should show chore name and points', async ({ authenticatedPage }) => {
      await choresPage.goto();
      await choresPage.waitForChoresToLoad();

      expect(await choresPage.isChoreVisible(choreName)).toBe(true);
      // Points display: just verify the chore card contains the points value
      const card = choresPage.getChoreCardByText(choreName);
      await expect(card.getByText('25')).toBeVisible();
    });

    test('should show multiple chores', async ({ authenticatedPage, authApiContext }) => {
      // Use completely distinct name to avoid substring matching
      const homeworkChore = `Homework_${testId}`;
      await authApiContext.post('/api/chores', {
        data: {
          name: homeworkChore,
          description: 'Complete all homework assignments',
          icon: 'book-open',
          default_points: 30,
          assigned_kids: [kidId],
          shared_chore: false,
          recurring_frequency: 'daily',
          allow_multiple_claims_per_day: false,
        },
      });

      await choresPage.goto();
      await choresPage.waitForChoresToLoad();

      // Verify both chores are visible by checking for their unique names
      await expect(authenticatedPage.getByText(choreName)).toBeVisible();
      await expect(authenticatedPage.getByText(homeworkChore)).toBeVisible();
    });
  });

  test.describe('Claiming Chores', () => {
    test('should claim a chore', async ({ authenticatedPage, authApiContext }) => {
      await choresPage.goto();
      await choresPage.waitForChoresToLoad();

      await choresPage.claimChore(choreName, kidName);

      expect(await choresPage.getChoreStatus(choreName)).toBe('claimed');
      const approvalsResp = await authApiContext.get('/api/approvals/pending');
      const approvals = await approvalsResp.json();
      // API returns { chores: [...], rewards: [...] } with chore_id and kid_id fields
      const hasPendingChore = approvals.chores.some(
        (c: { chore_id: string; kid_id: string }) => c.chore_id === choreId && c.kid_id === kidId
      );
      expect(hasPendingChore).toBe(true);
    });

    test('should show claimed status in admin', async ({ authenticatedPage, authApiContext }) => {
      // Claim via API
      await authApiContext.post(`/api/chores/${choreId}/claim`, { data: { kid_id: kidId } });

      // Verify the claim appears in pending approvals API
      const approvalsResp = await authApiContext.get('/api/approvals/pending');
      const approvals = await approvalsResp.json();
      // API returns { chores: [...], rewards: [...] } with chore_id and kid_id fields
      const hasPendingChore = approvals.chores.some(
        (c: { chore_id: string; kid_id: string }) => c.chore_id === choreId && c.kid_id === kidId
      );
      expect(hasPendingChore).toBe(true);
    });

    test('undo takes a tap back and nothing is sent', async ({ authenticatedPage, authApiContext }) => {
      await choresPage.goto();
      await choresPage.waitForChoresToLoad();
      expect(await choresPage.getChoreStatus(choreName)).toBe('pending');

      await authenticatedPage.getByTestId(`claim-btn-${choreId}`).click();
      expect(await choresPage.getChoreStatus(choreName)).toBe('claimed');
      await choresPage.undoButton.click();
      expect(await choresPage.getChoreStatus(choreName)).toBe('pending');

      // Past the moment it would have been sent
      await authenticatedPage.waitForTimeout(5500);
      const approvals = await (await authApiContext.get('/api/approvals/pending')).json();
      expect(approvals.chores.filter((c: { chore_id: string }) => c.chore_id === choreId)).toHaveLength(0);
    });

    test('leaving the page sends a waiting tap', async ({ authenticatedPage, authApiContext }) => {
      await choresPage.goto();
      await authenticatedPage.getByTestId(`claim-btn-${choreId}`).click();
      await authenticatedPage.goto('about:blank');

      await expect
        .poll(async () => {
          const approvals = await (await authApiContext.get('/api/approvals/pending')).json();
          return approvals.chores.filter((c: { chore_id: string }) => c.chore_id === choreId).length;
        })
        .toBe(1);
    });

    test('a picture-mode kid gets big tiles', async ({ authenticatedPage, authApiContext }) => {
      await authApiContext.put(`/api/kids/${kidId}`, { data: { picture_mode: true } });
      await choresPage.goto();
      await expect(authenticatedPage.getByTestId('picture-tiles').getByText(choreName)).toBeVisible();
    });
  });

  test.describe('Assigned Kids', () => {
    test('should show assigned kids', async ({ authenticatedPage }) => {
      await choresPage.goto();
      await choresPage.waitForChoresToLoad();

      const assignedKids = await choresPage.getAssignedKids(choreName);
      expect(assignedKids.length).toBeGreaterThan(0);
      expect(assignedKids).toContain(kidName);
    });
  });
});
