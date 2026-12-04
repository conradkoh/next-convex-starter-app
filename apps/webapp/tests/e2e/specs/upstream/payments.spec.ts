import { expect, test } from '@playwright/test';

import { test as adminTest } from '../../fixtures/admin.fixture';
import { TAG_NAV, TAG_UPSTREAM } from '../../support/tags';

test.describe('Payments default-off', { tag: [TAG_UPSTREAM, TAG_NAV] }, () => {
  test('landing page has no Pricing link', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Pricing', exact: true })).toHaveCount(0);
  });

  test('/pricing shows neutral unavailable state', async ({ page }) => {
    await page.goto('/pricing');
    await expect(page.getByText('Plans are not available', { exact: true })).toBeVisible();
    await expect(page.getByText(/\$/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /subscribe|checkout/i })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /subscribe|checkout/i })).toHaveCount(0);
  });
});

adminTest.describe('Payments default-off admin state', { tag: [TAG_UPSTREAM, TAG_NAV] }, () => {
  adminTest(
    'system admin sees Payments status and locked config route',
    async ({ systemAdminPage }) => {
      await systemAdminPage.goto('/app/system-admin');
      await expect(
        systemAdminPage.getByText('Payments are off in this deployment', { exact: true })
      ).toBeVisible();
      const paymentsCard = systemAdminPage
        .locator('[data-slot="card"]')
        .filter({
          has: systemAdminPage.getByText('Payments are off in this deployment', { exact: true }),
        });
      await expect(paymentsCard.getByText('Payments', { exact: true })).toBeVisible();
      await expect(paymentsCard.getByText('Disabled', { exact: true })).toBeVisible();

      const paymentsRow = systemAdminPage.getByText('Payments:', { exact: true }).locator('..');
      await expect(paymentsRow.getByText('Disabled', { exact: true })).toBeVisible();
      await expect(
        systemAdminPage.getByRole('link', { name: 'Payments', exact: true })
      ).toHaveCount(0);

      await systemAdminPage.goto('/app/system-admin/payments');
      await expect(
        systemAdminPage.getByRole('heading', { name: 'Payment Configuration', exact: true })
      ).toBeVisible();
      await expect(
        systemAdminPage.getByText('Payments are disabled in this deployment', { exact: true })
      ).toBeVisible();
    }
  );
});
