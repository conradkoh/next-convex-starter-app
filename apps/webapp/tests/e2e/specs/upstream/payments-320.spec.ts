import { expect, test } from '../../fixtures/admin.fixture';
import { TAG_NAV, TAG_UPSTREAM } from '../../support/tags';

test(
  'payment surfaces fit a 320px viewport',
  { tag: [TAG_UPSTREAM, TAG_NAV] },
  async ({ systemAdminPage: page }) => {
    await page.setViewportSize({ width: 320, height: 568 });

    const expectNoHorizontalOverflow = async () => {
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(320);
    };

    await page.goto('/app/system-admin/payments');
    await expect(page.getByRole('navigation', { name: 'Provider sections' })).toBeVisible();
    const polar = page.getByRole('region', { name: 'Polar' });
    const stripe = page.getByRole('region', { name: 'Stripe' });
    await expect(polar.getByLabel('Polar app origin')).toBeVisible();
    await expect(stripe.getByLabel('Stripe account ID')).toBeVisible();
    const [polarBox, stripeBox] = await Promise.all([polar.boundingBox(), stripe.boundingBox()]);
    if (!polarBox || !stripeBox) throw new Error('Provider sections have no visible bounds');
    expect(polarBox.y).toBeLessThan(stripeBox.y);
    expect(polarBox.x + polarBox.width).toBeLessThanOrEqual(320);
    expect(stripeBox.x + stripeBox.width).toBeLessThanOrEqual(320);
    await expectNoHorizontalOverflow();

    const sectionNav = page.getByRole('navigation', { name: 'Provider sections' });
    await sectionNav.getByRole('link', { name: 'Stripe' }).click();
    const stickyCheck = await page.evaluate(() => {
      const nav = document.querySelector('[aria-label="Provider sections"]')?.parentElement;
      const field = document.querySelector('#stripe-account-id');
      if (!nav || !field) return null;
      const navRect = nav.getBoundingClientRect();
      const fieldRect = field.getBoundingClientRect();
      return {
        position: getComputedStyle(nav).position,
        navTop: navRect.top,
        overlapsField: fieldRect.top < navRect.bottom && fieldRect.bottom > navRect.top,
      };
    });
    if (!stickyCheck) throw new Error('Sticky provider navigation or Stripe field is missing');
    expect(stickyCheck.position).toBe('sticky');
    expect(stickyCheck.navTop).toBeGreaterThanOrEqual(0);
    expect(stickyCheck.overlapsField).toBe(false);

    for (const route of ['/pricing', '/app/billing']) {
      await page.goto(route);
      await expectNoHorizontalOverflow();
    }

    await page.goto('/app');
    await page.getByRole('banner').getByRole('button').click();
    const billingLink = page.getByRole('menuitem', { name: 'Billing' });
    await expect(billingLink).toBeVisible();
    const billingBox = await billingLink.boundingBox();
    if (!billingBox) throw new Error('Billing menu item has no visible bounds');
    expect(billingBox.x).toBeGreaterThanOrEqual(0);
    expect(billingBox.x + billingBox.width).toBeLessThanOrEqual(320);
    await expectNoHorizontalOverflow();
  }
);
