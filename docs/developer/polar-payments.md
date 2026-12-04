# Polar.sh Payments Guide

This guide explains how to configure and operate the optional Polar subscription feature.

## Default state

Payments ship disabled. The backend flag is `disablePayments: true` in `services/backend/config/featureFlags.ts`. The landing page has no Pricing link, and `/pricing` shows a neutral unavailable state. The system-admin Payments route shows a locked message.

A downstream project must set `disablePayments` to `false` and redeploy before it can configure or enable payments. The default state does not read or require a payment environment variable.

## Enable and disable

1. Set `disablePayments` to `false` in `services/backend/config/featureFlags.ts` and deploy the backend.
2. Sign in as a system administrator and open **System Admin → Payments**.
3. Select an environment and enter all required fields in the table below.
4. Save the configuration and run **Test Configuration**.
5. Enable payments with the switch only after the test succeeds.

To stop new checkout and portal actions, turn off the admin switch. To lock the feature and stop webhook acceptance, set `disablePayments` to `true` and redeploy. The deployment flag hides the Payments module link. A direct visit shows **Payments are disabled in this deployment**.

Disabling payments does not cancel subscriptions or customers in Polar. Existing subscription records remain in the database. Re-enable the same environment and organization to view them again.

## Prepare Polar

Keep sandbox and production separate. Create the organization, products, access token, and webhook endpoint in the same environment that you select in the admin form. Do not copy identifiers or secrets between environments.

Create three monthly products in USD. Set the visibility to **Private** and use these prices:

| Plan     |            Price | Polar interval |
| -------- | ---------------: | -------------- |
| Basic    | USD 10 per month | Monthly        |
| Pro      | USD 25 per month | Monthly        |
| Business | USD 50 per month | Monthly        |

Use products dedicated to this app deployment. Keep the product IDs stable when you rotate credentials. The app's Test rejects Draft and archived products.

Create an Organization Access Token (OAT) with only these scopes:

- `organizations:read`
- `products:read`
- `checkouts:write`
- `customer_sessions:write`

The access token must start with `polar_oat_`. The Test action checks read access only. Checkout and portal smoke tests prove the write scopes.

## Admin fields

Enter values on `/app/system-admin/payments`. Saved secrets are write-only. A blank secret input keeps the saved value.

| Field               | Value to enter                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Environment         | `sandbox` for sandbox products and credentials, or `production` for production products and credentials.                 |
| App origin          | The public origin of this app, with no path. Use HTTPS for hosted sites. Local HTTP is allowed only for a sandbox setup. |
| Organization ID     | The Polar organization UUID for the selected environment.                                                                |
| Access token        | The OAT for that organization and environment.                                                                           |
| Webhook secret      | The Standard Webhooks `whsec_` secret generated for this endpoint.                                                       |
| Basic product ID    | The Polar product UUID for the USD 10 monthly Basic plan.                                                                |
| Pro product ID      | The Polar product UUID for the USD 25 monthly Pro plan.                                                                  |
| Business product ID | The Polar product UUID for the USD 50 monthly Business plan.                                                             |

Use three different product IDs. The app trims and validates values before saving. It does not show stored secret values in the browser.

## Webhook setup

Set the Polar webhook destination to the Convex site URL followed by `/webhooks/polar`. The route is registered in `services/backend/convex/http.ts`. The admin page shows the configured URL when the deployment provides `CONVEX_SITE_URL`.

Use an HTTPS `.convex.site` URL for hosted delivery. Do not enter a localhost or Next.js URL in Polar. Polar sends events to the Convex HTTP action, which verifies the Standard Webhooks signature before it changes subscription state.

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

Generate a new webhook secret for this endpoint. Use the full Standard Webhooks value that begins with `whsec_`. Do not use an old-format Polar webhook secret. Store this value in the admin form's **Webhook secret** field.

For local sandbox work, expose the Convex `.convex.site` endpoint over HTTPS or use Polar's webhook forwarding tool. The local app origin does not receive webhook traffic. Hosted sites receive events directly at their deployed Convex site URL.

## What Test proves

**Test Configuration** makes read-only requests. It proves that the OAT can read the selected organization, that the organization ID matches, and that all three product IDs exist in that organization with the expected prices, currency, interval, and usable visibility/status.

Test also checks the webhook secret's local syntax and the app origin's local format. It does not send a signed webhook, prove that the secret matches the Polar endpoint, or prove the OAT's write scopes. It does not create a checkout, customer, order, or charge.

## Smoke test

Run a sandbox smoke test before enabling production:

1. Enable the sandbox configuration.
2. Start a checkout as a full user and complete it with a Polar sandbox test payment method.
3. Confirm that the signed webhook delivery succeeds and that the subscription appears on `/app/billing`.
4. Open the customer portal from `/app/billing` and confirm that Polar returns the hosted portal.
5. Test same-tier and cross-tier checkout attempts in separate tabs. Review Polar's resulting subscriptions and the app's selected subscription.

Use Polar's signed sample delivery or a real sandbox event to prove signature matching. A successful Test Configuration alone does not prove webhook delivery.

## Recovery and rotation

Check Polar's delivery log after a failed or rejected event. Polar retries failed deliveries up to ten times, may disable an endpoint after ten consecutive failures, and supports manual redelivery while an event remains available. After fixing the cause, re-enable the endpoint if needed and redeliver missed events. The app does not create subscription state from an admin action.

When rotating an OAT, keep the organization, environment, and three product IDs unchanged. Save and test the new token. When rotating a webhook secret, update the Polar endpoint and the admin field promptly. Redeliver deliveries rejected during the change after both sides use the same secret. Avoid changing the catalog scope during credential rotation.

Use **Reset Configuration** only to remove the app's saved Polar configuration. Reset does not delete subscription records, cancel Polar subscriptions, or delete customers. Restore the same environment and organization to see existing records again. A different organization or environment has a separate subscription scope.

## Polar API version

The integration pins Polar API requests to `2026-10`. Polar releases `2027-01` during the first week of January 2027. At that release, `2026-10` becomes Deprecated. Polar removes `2026-10` at the next quarterly release, expected during the first week of April 2027. Finish the migration to `2027-01` before removal. Check Polar's [API versioning guide](https://polar.sh/docs/api-reference/2026-10/versioning.md) for the current release schedule before that migration.

## Checkout overlap policy

The app blocks checkout when it already knows about a nonterminal subscription. Separate tabs can still create multiple hosted checkout sessions before a webhook arrives. The app does not guarantee one purchase across sessions. Check same-tier and cross-tier behavior in sandbox and review all resulting subscriptions before production launch.

## Production go-live

Production provisioning is a separate task. Before launch, review the Polar production organization, private products, prices, OAT scopes, webhook endpoint and secret. Run Test and a production-safe smoke test. Confirm overlap behavior and webhook recovery with the operators who will own payments. Do not treat sandbox proof as production approval.

## Downstream projects

Forks keep payments off unless they explicitly set `disablePayments` to `false`. The default does not read or require a payment environment variable. Enabling the deployment flag only unlocks setup; an administrator must still configure and enable Polar.

## Polar links

- [Create an Organization Access Token](https://polar.sh/docs/integrate/oat.md)
- [Products and visibility](https://polar.sh/docs/features/products#visibility)
- [Set up webhook endpoints](https://polar.sh/docs/integrate/webhooks/endpoints.md)
- [Webhook events](https://polar.sh/docs/integrate/webhooks/events)
- [Webhook delivery and recovery](https://polar.sh/docs/integrate/webhooks/delivery)
- [Polar checkout sessions](https://polar.sh/docs/features/checkout/session.md)
- [API versioning](https://polar.sh/docs/api-reference/2026-10/versioning.md)
