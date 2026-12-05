# E2E Testing

Playwright end-to-end tests for the Next.js + Convex starter app.

## Location & commands

Suite root: `apps/webapp/tests/e2e/`

```bash
# From repo root (full unfiltered suite)
pnpm e2e

# Single spec
cd apps/webapp && pnpm exec playwright test --config=tests/e2e/playwright.config.ts specs/upstream/markdown-editor.spec.ts

# Repository-aware tagged subsets
cd apps/webapp && pnpm e2e:upstream
cd apps/webapp && pnpm e2e:downstream
```

## Folder conventions

| Path                | Purpose                                   |
| ------------------- | ----------------------------------------- |
| `specs/upstream/`   | Template-owned flows (`@upstream`)        |
| `specs/downstream/` | Fork-specific flows (`@downstream`)       |
| `pages/`            | Page objects — extend `BasePage`          |
| `support/`          | Tags, env helpers, upstream flow registry |

Filter by tag: `--grep @upstream`, `--grep @markdown`, etc.

## When E2E runs

E2E runs in CI on every push and pull request, on all branches; no local hook runs it — see [Local gates](../../AGENTS.md#local-gates) for the authoritative hook and CI responsibilities.

## CI Suite Selection

Repository-aware suite selection keeps CI focused on the owning repository's tests:

- Template repository (every push and pull request) → `@upstream` suite
- Fork or downstream repository (every push and pull request) → `@downstream` suite

Every push and pull request uses the `Discover selected E2E suite` shell step in `.github/workflows/e2e.yml` to compare `github.repository` with `conradkoh/next-convex-starter-app`: the template repository runs `@upstream`, while forks and downstream repositories run `@downstream`. Specs use tag constants from `apps/webapp/tests/e2e/support/tags.ts`. CI starts the open-source Convex backend in an ephemeral Docker container, deploys this repository's backend functions to it, and enables E2E seeding there. No hosted Convex URL or repository secret is required.

The default-off run uses `e2e:upstream:default-off` for every `@upstream` spec except `payments-320.spec.ts`. The opt-in run owns the provider-switch case and `payments-320.spec.ts`. The workflow changes `disablePayments` only on the CI runner and restores it after the opt-in run.

If Playwright finds zero matching tests for a selected suite (e.g. a fork with no `@downstream` specs yet), the CI run is an intentional skip rather than a failure — add at least one downstream spec in `specs/downstream/` when a fork's flows need coverage.

`pnpm e2e` remains the explicit full, unfiltered suite for manual compatibility checks on any checkout.

## Reusability

This suite is designed to be reusable across downstream projects: upstream specs define the template regression baseline, downstream specs hold fork-specific flows, and repository-aware suite selection keeps pull-request CI focused on the owning repository's tests.

## Full detail

See [apps/webapp/tests/e2e/README.md](../../apps/webapp/tests/e2e/README.md) for prerequisites, admin seeding, page-object patterns, and troubleshooting.
