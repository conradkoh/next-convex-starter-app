# Payments Guide: Stripe and Polar

## Default state

Payments are off by default. The backend flag is `disablePayments: true` in `services/backend/config/featureFlags.ts`. The landing page has no Pricing link. The `/pricing` page shows a neutral unavailable state. The Payments route is locked and displays **Payments are disabled in this deployment**. The app does not need a payment environment variable.

## Enable and disable

1. Set `disablePayments` to `false` in `services/backend/config/featureFlags.ts` and deploy the backend.
2. Sign in as a system administrator and open **System Admin → Payments**.
3. Configure and save at least one provider.
4. Test the provider. Review any field-specific issues.
5. Enable the provider after its configuration is complete.

To change the provider for new subscriptions, select an enabled provider and choose **Save provider**. Review the dialog **Switch to Stripe for new subscriptions?**. For a Polar-to-Stripe switch, it says: “Pricing and new checkouts will use Stripe. Existing subscriptions are not moved or canceled. Polar subscriptions stay with Polar and can still be managed from billing while Polar stays enabled.” Confirm with **Switch to Stripe**. The dialog names the selected provider. A switch affects new checkout only.

To stop checkout, disable the active provider. To lock all payment setup and stop webhook acceptance, set `disablePayments` to `true` and deploy again.

## Provider selection, switch and rollback

Both configurations stay saved when you switch providers. Select the other enabled provider, save, and confirm the dialog. New checkout uses the selected provider. Existing subscriptions, webhook processing, and portal access stay with their owning provider while it remains enabled.

To roll back, select the previous provider and confirm the switch. The app keeps both configurations and all subscription and receipt records. The app does not move subscriptions between providers or automatically select another provider when the active provider becomes unavailable.

## Inactive-provider behavior

An inactive provider continues to accept its own webhooks and serve its own billing portal for existing subscribers while that provider remains enabled. Disable or reset that provider to stop its webhooks and portal. The Billing page still shows retained subscriptions from both providers. Each portal request uses the subscription's owning provider and exact account, environment, and organization scope.

## Disable and reset impact

Disabling a provider does not cancel its subscriptions or customers. It stops new checkout, webhook acceptance, and portal access through this app for that provider until an administrator enables it again. Reset removes only that provider's saved configuration and disables it. Reset does not delete recorded subscriptions or receipts.

If the active provider is disabled or reset, pricing and new checkout become unavailable. The active provider label remains selected. No automatic failover occurs.

## Prepare Polar

Keep sandbox and production separate. Create the organization, products, access token, and webhook endpoint in the same environment selected in the admin form. Do not copy identifiers or secrets between environments.

Create three private monthly products in USD:

| Plan     |            Price | Polar interval |
| -------- | ---------------: | -------------- |
| Basic    | USD 10 per month | Monthly        |
| Pro      | USD 25 per month | Monthly        |
| Business | USD 50 per month | Monthly        |

Use products dedicated to this deployment. Keep product IDs stable when you rotate credentials. Test rejects Draft and archived products.

Create an Organization Access Token (OAT) with only these scopes:

- `organizations:read`
- `products:read`
- `checkouts:write`
- `customer_sessions:write`

The access token must start with `polar_oat_`. Test checks read access only. Checkout and portal smoke tests prove the write scopes.

## Prepare Stripe

Use separate Stripe accounts for sandbox and live work. The app derives the mode from the secret key. Use a key that starts with `sk_test_` for sandbox or `sk_live_` for production. The app accepts secret keys only; restricted keys are not supported.

Create three monthly USD prices: Basic at USD 10, Pro at USD 25, and Business at USD 50. Use three distinct price IDs. The app uses the account's default customer portal configuration. Configure that portal in Stripe before you run a portal smoke test.

Stripe Test reads the account and each configured price. It does not create a checkout, customer, or charge. Checkout and portal smoke tests prove those paths. Treat the secret key as privileged. Never pass a `Stripe-Account` header.

## Admin fields

Enter provider values on `/app/system-admin/payments`. Saved secrets are write-only. A blank secret input keeps the saved value for the same scope.

Polar fields:

| Field                     | Value to enter                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Polar environment         | `sandbox` or `production`, matching the Polar organization and products.                                       |
| Polar app origin          | Public app origin without a path. Use HTTPS for hosted sites. Local HTTP is allowed for sandbox loopback only. |
| Polar organization ID     | Polar organization UUID for the selected environment.                                                          |
| Polar access token        | Organization Access Token for that organization and environment.                                               |
| Polar webhook secret      | Standard Webhooks `whsec_` secret generated for this endpoint.                                                 |
| Polar Basic product ID    | Product UUID for the USD 10 monthly Basic plan.                                                                |
| Polar Pro product ID      | Product UUID for the USD 25 monthly Pro plan.                                                                  |
| Polar Business product ID | Product UUID for the USD 50 monthly Business plan.                                                             |

Stripe fields:

| Field                         | Value to enter                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Stripe account ID             | Case-sensitive account ID that starts with `acct_`.                                                            |
| Stripe secret key             | Secret key that starts with `sk_test_` or `sk_live_`. The app derives the mode from this value.                |
| Stripe webhook signing secret | Signing secret for the Stripe Snapshot endpoint.                                                               |
| Stripe app origin             | Public app origin without a path. Use HTTPS for hosted sites. Local HTTP is allowed for sandbox loopback only. |
| Stripe Basic price ID         | Price ID for the USD 10 monthly Basic plan.                                                                    |
| Stripe Pro price ID           | Price ID for the USD 25 monthly Pro plan.                                                                      |
| Stripe Business price ID      | Price ID for the USD 50 monthly Business plan.                                                                 |

## Webhooks

### Polar

Set the Polar webhook destination to the Convex site URL followed by `/webhooks/polar`. The route appears in `services/backend/convex/http.ts`. The admin page shows the configured URL when `CONVEX_SITE_URL` is set. Use an HTTPS `.convex.site` URL for hosted delivery. Do not enter a localhost or Next.js URL in Polar.

Subscribe to these eleven event types:

1. `subscription.created`
2. `subscription.active`
3. `subscription.updated`
4. `subscription.canceled`
5. `subscription.uncanceled`
6. `subscription.cycled`
7. `subscription.revoked`
8. `subscription.past_due`
9. `subscription.paused`
10. `subscription.resumed`
11. `subscription.migrated`

Generate a new Standard Webhooks secret for the endpoint. Store the full `whsec_` value in **Polar webhook secret**. For local sandbox work, expose the Convex `.convex.site` endpoint over HTTPS or use Polar's webhook forwarding tool. The local app origin does not receive webhook traffic.

### Stripe

Set the Stripe webhook destination to the Convex site URL followed by `/webhooks/stripe`. The route appears in `services/backend/convex/http.ts`. Configure a **Snapshot** endpoint for the Stripe account. Do not use a Thin endpoint. Select these four events:

1. `customer.subscription.created`
2. `customer.subscription.updated`
3. `customer.subscription.deleted`
4. `checkout.session.completed`

Set the endpoint API version to `2026-11-18.endive`. The backend sends the same value in its `Stripe-Version` REST header. Store the endpoint's signing secret in **Stripe webhook signing secret**.

## Test and smoke tests

Polar Test makes read-only requests. It checks organization access and verifies that all three products belong to that organization and have the expected price, currency, interval, and usable status. It checks the webhook secret syntax and app origin locally. It does not send a signed webhook, prove that the secret matches the Polar endpoint, prove write scopes, or create a checkout, customer, order, or charge.

Stripe Test makes read-only requests. It checks the account ID against the authenticated account, then checks all three prices for the configured account, mode, amount, currency, and monthly interval. It does not prove webhook delivery or secret matching. It does not create a checkout, customer, or charge.

Run each provider's smoke test in sandbox before production:

1. Enable the provider.
2. Start checkout as a full user and complete it with the provider's sandbox payment method.
3. Confirm the signed webhook delivery succeeds and the subscription appears on `/app/billing`.
4. Open the customer portal from `/app/billing` and confirm that the provider returns its hosted portal.
5. Test same-tier and cross-tier checkout attempts in separate tabs. Review the provider's subscriptions and the app's selected subscription.

Use Polar's signed sample delivery or a real sandbox event to prove Polar signature matching. A successful Test alone does not prove webhook delivery. For Stripe, also check the Snapshot endpoint's signed event and account mode before launch.

## Recovery and rotation

### Webhook receipt replay

The backend records an accepted delivery and its subscription update together. A duplicate accepted delivery returns success without another provider read. A rejected or missed delivery has no accepted receipt. Fix the cause, then use the provider's delivery log to retry or redeliver it. Polar retries failed deliveries up to ten times. Polar may disable an endpoint after ten consecutive failures. Re-enable it if needed, then manually redeliver events while they remain available. Stripe retries non-success responses; use its delivery log to resend after you fix the cause. Stripe performs an authoritative subscription read for supported events. A timeout, missing subscription, or temporary account-read failure returns a retryable response and preserves the last subscription projection.

### Checkout hold recovery

A checkout reservation is a short-lived record that prevents a second payable checkout while the first checkout is being created or remains open. The app stores no checkout URL in that record. A failed creation claim can be reclaimed after 30 seconds. An issued checkout stays held until the app verifies its provider state. Repeating the same plan in the same provider and scope can resume the verified checkout. Other checkout attempts remain blocked until the provider confirms expiry or failure, or the signed completion is reconciled. A local clock, reset, timeout, or provider `404` does not clear an issued hold. Restore the original enabled configuration if recovery needs it. Do not expire or cancel sessions manually through this app.

### Credential rotation and reset

When rotating a Polar access token, keep the organization, environment, and product IDs unchanged. Save and Test the new token. When rotating a webhook secret, update the Polar endpoint and admin field promptly. Redeliver rejected events after both sides use the same secret.

When rotating Stripe credentials, keep the account, mode, and price IDs unchanged. Save and Test the new key. Update the endpoint secret and admin field together, then retry failed deliveries. Blank secret fields keep saved credentials only when the scope remains the same.

Use **Reset Polar configuration** or **Reset Stripe configuration** to remove one provider's saved values. Reset does not cancel subscriptions, delete customers, or remove subscription and receipt history. Restore the same scope to manage existing subscriptions again.

## First production switch drain

Before the first production provider switch on a deployment that already sold subscriptions, deploy the checkout reservation writer. Wait for the previous 24-hour Polar checkout window to drain. Then verify any remaining in-progress checkouts and recent signed deliveries in Polar. Legacy Polar checkout links released before the upgrade have no local reservation. An additive Polar upgrade needs no admin action.

## Upgrade and no-backfill

The schema change is additive and needs no backfill. Existing Polar deployments keep working with Polar as the active provider. Existing subscription and receipt records remain in place.

## API version deadlines

The Polar integration pins API requests to `2026-10`. Polar will deprecate this version in the first week of January 2027 and plans to remove it about the first week of April 2027. Finish the migration before removal. Check Polar's [API versioning guide](https://polar.sh/docs/api-reference/2026-10/versioning.md) for the current schedule.

The Stripe integration pins REST requests and the Snapshot endpoint to `2026-11-18.endive`. Stripe versions per account. Review Stripe's [API versioning page](https://docs.stripe.com/api/versioning) and [webhook version guidance](https://docs.stripe.com/webhooks#api-versioning) before you upgrade.

## Checkout overlap policy

The app blocks checkout when it knows about a nonterminal subscription or an issued checkout reservation. A provider switch does not release an issued reservation. Separate tabs and externally created sessions can still create overlapping provider-side outcomes in some races. Test same-tier and cross-tier behavior in sandbox. Review all resulting subscriptions before production launch.

## Production go-live

Production provisioning is a separate task. Review the production account, catalog, credentials, webhook endpoint, and secret for the provider you plan to activate. Run Test and a production-safe smoke test. Confirm overlap behavior and webhook recovery with the operators who own payments. Keep sandbox and production records separate. Do not treat sandbox proof as production approval.

## Downstream projects

Forks keep payments off unless they explicitly set `disablePayments` to `false`. The default does not read or require a payment environment variable. Enabling the deployment flag unlocks setup. An administrator must still configure, test, enable, and select a provider.

## Provider links

- [Create an Organization Access Token](https://polar.sh/docs/integrate/oat.md)
- [Products and visibility](https://polar.sh/docs/features/products#visibility)
- [Set up Polar webhook endpoints](https://polar.sh/docs/integrate/webhooks/endpoints.md)
- [Polar webhook events](https://polar.sh/docs/integrate/webhooks/events)
- [Polar webhook delivery and recovery](https://polar.sh/docs/integrate/webhooks/delivery)
- [Polar checkout sessions](https://polar.sh/docs/features/checkout/session.md)
- [Polar API versioning](https://polar.sh/docs/api-reference/2026-10/versioning.md)
- [Stripe API versioning](https://docs.stripe.com/api/versioning)
- [Stripe webhook API versions](https://docs.stripe.com/webhooks#api-versioning)
- [Expire a Stripe Checkout Session](https://docs.stripe.com/api/checkout/sessions/expire)
- [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)
