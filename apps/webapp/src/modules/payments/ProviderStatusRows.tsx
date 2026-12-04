import type { ProviderAdminConfig } from './ProviderConfigForm';

import {
  formatSavedAt,
  PAYMENTS_STATUS_LABEL,
  PAYMENTS_STATUS_TONE,
  TONE_TEXT_CLASS,
} from '@/modules/payments/format';

export function ProviderStatusRows({
  config,
  readiness,
}: {
  config: ProviderAdminConfig | null;
  readiness: 'enabled' | 'disabled' | 'unconfigured';
}) {
  const polar = config?.provider === 'polar' ? config : null;
  const stripeConfig = config?.provider === 'stripe' ? config : null;
  const stripe = stripeConfig !== null;
  const status = readiness === 'unconfigured' ? 'Not configured' : PAYMENTS_STATUS_LABEL[readiness];
  const tone = TONE_TEXT_CLASS[PAYMENTS_STATUS_TONE[readiness]];
  return (
    <>
      <StatusRow label="Overall Status" value={status} tone={tone} />
      <StatusRow
        label={stripe ? 'Mode' : 'Environment'}
        value={
          stripe
            ? stripeConfig.environment === 'sandbox'
              ? 'Sandbox'
              : 'Production'
            : polar?.environment === 'production'
              ? 'Production'
              : polar
                ? 'Sandbox'
                : 'Not configured'
        }
      />
      <StatusRow
        label={stripe ? 'Account' : 'Access token'}
        value={stripe ? stripeConfig.accountId : polar?.hasAccessToken ? 'Set' : 'Not set'}
      />
      <StatusRow
        label={stripe ? 'Secret key' : 'Webhook secret'}
        value={
          stripe
            ? stripeConfig.hasSecretKey
              ? 'Set'
              : 'Not set'
            : polar?.hasWebhookSecret
              ? 'Set'
              : 'Not set'
        }
      />
      {stripe && (
        <StatusRow
          label="Webhook signing secret"
          value={stripeConfig.hasWebhookSecret ? 'Set' : 'Not set'}
        />
      )}
      <StatusRow label="Last saved" value={config ? formatSavedAt(config.configuredAt) : 'Never'} />
    </>
  );
}

function StatusRow({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm">
      <dt className="font-medium">{label}</dt>
      <dd className={tone}>{value}</dd>
    </div>
  );
}
