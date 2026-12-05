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
  const rows = buildStatusRows(config, readiness);
  return (
    <>
      {rows.map((row) => (
        <StatusRow key={row.label} {...row} />
      ))}
    </>
  );
}

function buildStatusRows(
  config: ProviderAdminConfig | null,
  readiness: 'enabled' | 'disabled' | 'unconfigured'
): { label: string; value: string; tone?: string }[] {
  const stripe = config?.provider === 'stripe' ? config : null;
  return [
    {
      label: 'Overall Status',
      value: readiness === 'unconfigured' ? 'Not configured' : PAYMENTS_STATUS_LABEL[readiness],
      tone: TONE_TEXT_CLASS[PAYMENTS_STATUS_TONE[readiness]],
    },
    { label: stripe ? 'Mode' : 'Environment', value: environmentLabel(config) },
    ...credentialRows(config),
    ...(stripe ? [webhookSigningSecretRow(stripe.hasWebhookSecret)] : []),
    { label: 'Last saved', value: config ? formatSavedAt(config.configuredAt) : 'Never' },
  ];
}

function environmentLabel(config: ProviderAdminConfig | null): string {
  if (!config) return 'Not configured';
  return config.environment === 'production' ? 'Production' : 'Sandbox';
}

function credentialRows(config: ProviderAdminConfig | null): { label: string; value: string }[] {
  if (!config)
    return [
      { label: 'Access token', value: 'Not set' },
      { label: 'Webhook secret', value: 'Not set' },
    ];
  if (config.provider === 'stripe')
    return [
      { label: 'Account', value: config.accountId },
      { label: 'Secret key', value: secretStatus(config.hasSecretKey) },
    ];
  return [
    { label: 'Access token', value: secretStatus(config.hasAccessToken) },
    { label: 'Webhook secret', value: secretStatus(config.hasWebhookSecret) },
  ];
}

function secretStatus(isSet: boolean): string {
  return isSet ? 'Set' : 'Not set';
}

function webhookSigningSecretRow(isSet: boolean): { label: string; value: string } {
  return { label: 'Webhook signing secret', value: secretStatus(isSet) };
}

function StatusRow({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm">
      <dt className="font-medium">{label}</dt>
      <dd className={tone}>{value}</dd>
    </div>
  );
}
