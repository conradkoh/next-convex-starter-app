'use client';

import { EnvironmentProviderField, TextProviderField } from '@/modules/payments/ProviderField';
import type { ProviderFieldKey, ProviderFormModel } from '@/modules/payments/providerFormModel';

type Props = {
  fieldKey: ProviderFieldKey;
  model: ProviderFormModel;
  value: string;
  error?: string;
  enabled: boolean;
  saved: boolean;
  focused: boolean;
  revealed: boolean;
  modeText: string;
  modeInvalid: boolean;
  savedMode: 'sandbox' | 'production' | null;
  savedAccount: string | null;
  secretKey: string;
  onUpdate: (key: ProviderFieldKey, value: string) => void;
  onInputRef: (key: ProviderFieldKey, node: HTMLInputElement | null) => void;
  onFocus: (key: ProviderFieldKey) => void;
  onBlur: (key: ProviderFieldKey) => void;
  onReveal: (key: ProviderFieldKey) => void;
};

function fieldValue(
  values: Partial<Record<ProviderFieldKey, string>>,
  key: ProviderFieldKey,
  provider: string
) {
  const value = values[key];
  if (value === undefined) throw new Error(`Missing ${provider} field value: ${key}`);
  return value;
}

function fieldHelp(
  key: ProviderFieldKey,
  provider: 'polar' | 'stripe',
  label: string
): string | null {
  const help: Partial<Record<ProviderFieldKey, string>> = {
    environment: "Sandbox uses Polar's test environment. Production charges real customers.",
    appOrigin: 'The public origin used for checkout and portal return links. No path or query.',
    organizationId: 'Your Polar organization ID.',
    accessToken:
      'Organization access token starting with polar_oat_. Needs organizations:read, products:read, checkouts:write, and customer_sessions:write.',
    webhookSecret: `The whsec_ signing secret from ${label}'s webhook settings.`,
    accountId: 'Your Stripe account ID starting with acct_.',
    secretKey: 'Your Stripe secret key. sk_test_ uses sandbox, sk_live_ uses production.',
    basic:
      provider === 'stripe'
        ? 'The Stripe price ID for this plan. Each plan needs a different monthly USD price.'
        : 'The Polar product ID for this plan. Each plan needs a different monthly product.',
  };
  return key === 'pro' || key === 'business' ? (help.basic ?? null) : (help[key] ?? null);
}

const LOCKED_FIELDS = {
  polar: ['environment', 'organizationId'],
  stripe: ['accountId'],
} as const;
const SECRET_FIELDS = new Set<ProviderFieldKey>(['accessToken', 'secretKey', 'webhookSecret']);

function fieldLocked(provider: 'polar' | 'stripe', key: ProviderFieldKey, enabled: boolean) {
  return enabled && (LOCKED_FIELDS[provider] as readonly string[]).includes(key);
}

function modeWarning(
  key: ProviderFieldKey,
  enabled: boolean,
  savedMode: Props['savedMode'],
  modeText: string
) {
  if (key !== 'secretKey' || !enabled || !savedMode || !modeText.includes('Detected mode:'))
    return false;
  return (
    (savedMode === 'sandbox' && modeText.includes('Production')) ||
    (savedMode === 'production' && modeText.includes('Sandbox'))
  );
}

function accountKeyWarning(
  key: ProviderFieldKey,
  savedAccount: string | null,
  value: string,
  secretKey: string
) {
  return (
    key === 'accountId' &&
    savedAccount !== null &&
    value.trim() !== savedAccount &&
    !secretKey.trim()
  );
}

const FIELD_RENDERERS = {
  environment: EnvironmentProviderField,
  text: TextProviderField,
};

export function ProviderFieldEntry(props: Props) {
  const {
    fieldKey,
    model,
    value,
    error,
    enabled,
    saved,
    focused,
    revealed,
    modeText,
    modeInvalid,
    savedMode,
    savedAccount,
    secretKey,
    onUpdate,
    onInputRef,
    onFocus,
    onBlur,
    onReveal,
  } = props;
  const id = fieldValue(model.fieldIds, fieldKey, model.provider);
  const label = fieldValue(model.labels, fieldKey, model.provider);
  const renderer = FIELD_RENDERERS[fieldKey === 'environment' ? 'environment' : 'text'];
  return renderer({
    fieldKey,
    id,
    label,
    value,
    error,
    locked: fieldLocked(model.provider, fieldKey, enabled),
    help: fieldHelp(fieldKey, model.provider, model.label),
    secret: SECRET_FIELDS.has(fieldKey),
    saved,
    focused,
    revealed,
    modeText,
    modeInvalid,
    showModeWarning: modeWarning(fieldKey, enabled, savedMode, modeText),
    showAccountKeyWarning: accountKeyWarning(fieldKey, savedAccount, value, secretKey),
    inputRef: (node) => onInputRef(fieldKey, node),
    onUpdate,
    onFocus,
    onBlur,
    onReveal,
  });
}
