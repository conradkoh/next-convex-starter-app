import { expect, test } from '@playwright/test';

import { test as adminTest } from '../../fixtures/admin.fixture';
import { getConvexUrl, getWebappBaseUrl } from '../../support/env';
import { TAG_NAV, TAG_UPSTREAM } from '../../support/tags';

function isLoopback(url: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(url).hostname);
}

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
  adminTest('closed payment pages fit a 320px viewport', async ({ systemAdminPage }) => {
    await systemAdminPage.setViewportSize({ width: 320, height: 568 });
    for (const [route, text] of [
      ['/pricing', 'Plans are not available'],
      ['/app/billing', 'Billing is not available'],
    ] as const) {
      await systemAdminPage.goto(route);
      await expect(systemAdminPage.getByText(text, { exact: true })).toBeVisible();
      await expect
        .poll(() => systemAdminPage.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(320);
    }
  });

  adminTest(
    'system admin sees Payments status and locked config route',
    async ({ systemAdminPage }) => {
      await systemAdminPage.goto('/app/system-admin');
      await expect(
        systemAdminPage.getByText('Payments are off in this deployment', { exact: true })
      ).toBeVisible();
      const paymentsCard = systemAdminPage.locator('[data-slot="card"]').filter({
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

adminTest.describe('Payments provider switch', { tag: [TAG_UPSTREAM, TAG_NAV] }, () => {
  adminTest('switches checkout provider after confirmed save', async ({ systemAdminPage }) => {
    adminTest.skip(
      !isLoopback(getConvexUrl()) || !isLoopback(getWebappBaseUrl()),
      'requires loopback Next.js and Convex'
    );

    const page = systemAdminPage;
    await page.goto('/app/system-admin/payments');
    await expect(
      page.getByRole('heading', { name: 'Payment Configuration', exact: true })
    ).toBeVisible();
    if (
      await page.getByText('Payments are disabled in this deployment', { exact: true }).isVisible()
    ) {
      adminTest.skip(true, 'payments locked on this deployment');
    }

    const polar = page.getByRole('region', { name: 'Polar' });
    const stripe = page.getByRole('region', { name: 'Stripe' });
    const origin = new URL(page.url()).origin;
    const polarIds = {
      organization: '11111111-1111-4111-8111-111111111111',
      basic: '22222222-2222-4222-8222-222222222222',
      pro: '33333333-3333-4333-8333-333333333333',
      business: '44444444-4444-4444-8444-444444444444',
    };
    let cleanupRequired = false;

    const resetProvider = async (section: typeof polar, provider: 'Polar' | 'Stripe') => {
      const reset = section.getByRole('button', { name: `Reset ${provider} configuration` });
      if (!(await reset.isVisible())) return;
      await reset.click();
      const dialog = page.getByRole('alertdialog');
      await expect(
        dialog.getByRole('heading', { name: `Reset ${provider} configuration?` })
      ).toBeVisible();
      await dialog.getByRole('button', { name: `Reset ${provider} configuration` }).click();
      await expect(
        section.getByRole('definition').filter({ hasText: /^Unconfigured$/ })
      ).toBeVisible();
    };

    try {
      cleanupRequired = true;
      await polar.getByLabel('Polar app origin').fill(origin);
      await polar.getByLabel('Polar organization ID').fill(polarIds.organization);
      await polar.getByLabel('Polar access token').fill('polar_oat_synthetic_test_token');
      await polar.getByLabel('Polar webhook secret').fill(`whsec_${'A'.repeat(43)}=`);
      await polar.getByLabel('Polar Basic product ID').fill(polarIds.basic);
      await polar.getByLabel('Polar Pro product ID').fill(polarIds.pro);
      await polar.getByLabel('Polar Business product ID').fill(polarIds.business);
      await polar.getByRole('button', { name: 'Save Polar configuration' }).click();
      await expect(polar.getByText('Configuration saved', { exact: true })).toBeVisible();

      await stripe.getByLabel('Stripe account ID').fill('acct_Synthetic123');
      await stripe.getByLabel('Stripe secret key').fill('sk_test_synthetic_test_key');
      await stripe.getByLabel('Stripe webhook signing secret').fill(`whsec_${'S'.repeat(32)}`);
      await stripe.getByLabel('Stripe app origin').fill(origin);
      await stripe.getByLabel('Stripe Basic price ID').fill('price_SyntheticBasic');
      await stripe.getByLabel('Stripe Pro price ID').fill('price_SyntheticPro');
      await stripe.getByLabel('Stripe Business price ID').fill('price_SyntheticBusiness');
      await stripe.getByRole('button', { name: 'Save Stripe configuration' }).click();
      await expect(stripe.getByText('Configuration saved', { exact: true })).toBeVisible();

      await polar.getByRole('switch', { name: 'Polar payments' }).click();
      await expect(polar.getByRole('definition').filter({ hasText: /^Enabled$/ })).toBeVisible();
      await stripe.getByRole('switch', { name: 'Stripe payments' }).click();
      await expect(stripe.getByRole('definition').filter({ hasText: /^Enabled$/ })).toBeVisible();

      await page.getByRole('combobox', { name: 'Active provider' }).click();
      await page.getByRole('option', { name: 'Stripe · Enabled' }).click();
      await page.getByRole('button', { name: 'Save provider' }).click();
      const switchDialog = page.getByRole('alertdialog');
      await expect(
        switchDialog.getByRole('heading', { name: 'Switch to Stripe for new subscriptions?' })
      ).toBeVisible();
      await switchDialog.getByRole('button', { name: 'Switch to Stripe' }).click();
      await expect(page.getByText('New checkouts now use Stripe.', { exact: true })).toBeVisible();

      await page.goto('/app/system-admin');
      await expect(page.getByText('Stripe · Enabled', { exact: true }).first()).toBeVisible();
      await page.goto('/pricing');
      await expect(page.getByRole('heading', { name: 'Pricing', exact: true })).toBeVisible();
      await expect(page.getByText(/Polar|Stripe/)).toHaveCount(0);
      await expect(page.getByText('Plans are not available', { exact: true })).toHaveCount(0);
      for (const [plan, price] of [
        ['Basic', '$10'],
        ['Pro', '$25'],
        ['Business', '$50'],
      ]) {
        await expect(page.getByText(plan, { exact: true })).toBeVisible();
        await expect(page.getByText(price, { exact: true })).toBeVisible();
      }

      await page.goto('/app/system-admin/payments');
      await stripe.getByRole('switch', { name: 'Stripe payments' }).click();
      const disableDialog = page.getByRole('alertdialog');
      await expect(
        disableDialog.getByRole('heading', { name: 'Disable Stripe payments?' })
      ).toBeVisible();
      await disableDialog.getByRole('button', { name: 'Disable Stripe' }).click();
      await expect(stripe.getByRole('definition').filter({ hasText: /^Disabled$/ })).toBeVisible();
      await page.goto('/pricing');
      await expect(page.getByText('Plans are not available', { exact: true })).toBeVisible();
    } finally {
      if (cleanupRequired) {
        await page.goto('/app/system-admin/payments');
        if (await page.getByText('Active: Stripe', { exact: true }).isVisible()) {
          await page.getByRole('combobox', { name: 'Active provider' }).click();
          await page.getByRole('option', { name: 'Polar · Enabled' }).click();
          await page.getByRole('button', { name: 'Save provider' }).click();
          await page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'Switch to Polar' })
            .click();
          await expect(
            page.getByText('New checkouts now use Polar.', { exact: true })
          ).toBeVisible();
        }
        await resetProvider(stripe, 'Stripe');
        await resetProvider(polar, 'Polar');
      }
    }
  });
});
