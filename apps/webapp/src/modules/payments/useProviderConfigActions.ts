'use client';

import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type { Draft, FormResult, Props, ProviderFormValues } from './ProviderConfigForm';
import { mapProviderSaveFailure } from './providerFormModel';
import type { ProviderFieldKey } from './providerFormModel';

import { describeError, toClientError } from '@/lib/errors';

const emptyDraft = (): Draft => ({
  environment: 'sandbox',
  appOrigin: '',
  organizationId: '',
  accountId: '',
  accessToken: '',
  secretKey: '',
  webhookSecret: '',
  productIds: { basic: '', pro: '', business: '' },
  priceIds: { basic: '', pro: '', business: '' },
});

async function toggleProvider(input: {
  enabled: boolean;
  revision: string | null;
  onToggle: Props['onToggle'];
  pendingRef: MutableRefObject<boolean>;
  setPending: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setDisableError: Dispatch<SetStateAction<string | null>>;
  setResult: Dispatch<SetStateAction<FormResult>>;
}): Promise<boolean> {
  if (input.pendingRef.current) return false;
  input.pendingRef.current = true;
  input.setPending(true);
  input.setError(null);
  try {
    await input.onToggle(input.enabled, input.revision);
  } catch (error) {
    if (toClientError(error).code === 'CONFLICT') {
      input.setResult({
        variant: 'destructive',
        title: 'Could not update configuration',
        message:
          'This configuration changed in another session. Reload the saved values before saving again.',
        conflict: true,
      });
      if (!input.enabled)
        input.setDisableError(
          'This configuration changed in another session. Reload the saved values before trying again.'
        );
    } else {
      input.setError(
        describeError(error, {
          fallback: 'Could not update payment availability. Please try again.',
        }).message
      );
    }
    return false;
  } finally {
    input.pendingRef.current = false;
    input.setPending(false);
  }
  return true;
}

async function resetProvider(input: {
  revision: string | null;
  onReset: Props['onReset'];
  setError: Dispatch<SetStateAction<string | null>>;
  setOpen: Dispatch<SetStateAction<boolean>>;
  setDraft: Dispatch<SetStateAction<Draft>>;
  setDirty: Dispatch<SetStateAction<boolean>>;
  setResult: Dispatch<SetStateAction<FormResult>>;
}): Promise<void> {
  input.setError(null);
  try {
    await input.onReset(input.revision);
    input.setOpen(false);
    input.setDraft(emptyDraft());
    input.setDirty(false);
    input.setResult({
      variant: 'default',
      title: 'Configuration saved',
      message: 'Payment configuration removed.',
    });
  } catch (error) {
    if (toClientError(error).code === 'CONFLICT') {
      const message =
        'This configuration changed in another session. Reload the saved values before saving again.';
      input.setError(message);
      input.setResult({
        variant: 'destructive',
        title: 'Could not reset configuration',
        message,
        conflict: true,
      });
    } else {
      input.setError(
        describeError(error, { fallback: 'Could not reset configuration. Please try again.' })
          .message
      );
    }
  }
}

async function saveConfiguration(input: {
  pending: boolean;
  validate: () => boolean;
  payload: () => ProviderFormValues;
  revision: string | null;
  stripe: boolean;
  onSave: Props['onSave'];
  setPending: Dispatch<SetStateAction<boolean>>;
  setDirty: Dispatch<SetStateAction<boolean>>;
  setDraft: Dispatch<SetStateAction<Draft>>;
  setFieldErrors: Dispatch<SetStateAction<Partial<Record<ProviderFieldKey, string>>>>;
  setResult: Dispatch<SetStateAction<FormResult>>;
  refs: MutableRefObject<Partial<Record<ProviderFieldKey, HTMLInputElement | null>>>;
}): Promise<void> {
  if (input.pending || !input.validate()) return;
  input.setPending(true);
  input.setResult(null);
  try {
    const saved = await input.onSave(input.payload(), input.revision);
    input.setDirty(false);
    input.setDraft((value) => ({ ...value, accessToken: '', secretKey: '', webhookSecret: '' }));
    input.setResult({
      variant: 'default',
      title: 'Configuration saved',
      message: saved.message || 'Payment configuration saved.',
    });
  } catch (error) {
    const parsed = toClientError(error);
    const mapped = mapProviderSaveFailure(
      input.stripe ? 'stripe' : 'polar',
      parsed.code,
      parsed.details.field
    );
    const field = mapped.field;
    const message = describeError(error, {
      fallback: 'Could not save the configuration. Please try again.',
    }).message;
    if (field) {
      input.setFieldErrors((current) => ({ ...current, [field]: message }));
      input.refs.current[field]?.focus();
    }
    const conflict = mapped.conflict;
    input.setResult({
      variant: 'destructive',
      title: 'Could not save configuration',
      message: conflict
        ? 'This configuration changed in another session. Reload the saved values before saving again.'
        : field
          ? ''
          : message,
      conflict,
    });
  } finally {
    input.setPending(false);
  }
}

async function testConfiguration(input: {
  pending: boolean;
  validate: () => boolean;
  payload: () => ProviderFormValues;
  onTest: Props['onTest'];
  setPending: Dispatch<SetStateAction<boolean>>;
  setResult: Dispatch<SetStateAction<FormResult>>;
}): Promise<void> {
  if (input.pending || !input.validate()) return;
  input.setPending(true);
  input.setResult(null);
  try {
    const response = await input.onTest(input.payload());
    input.setResult({
      variant: response.success ? 'default' : 'destructive',
      title: response.success ? 'Configuration test passed' : 'Configuration test failed',
      message: response.message,
      issues: response.success ? undefined : response.details.issues,
    });
  } catch (error) {
    input.setResult({
      variant: 'destructive',
      title: 'Configuration test failed',
      message: describeError(error, {
        fallback: 'Could not test the configuration. Please try again.',
      }).message,
    });
  } finally {
    input.setPending(false);
  }
}

export function useProviderConfigActions() {
  return { saveConfiguration, testConfiguration, toggleProvider, resetProvider };
}
