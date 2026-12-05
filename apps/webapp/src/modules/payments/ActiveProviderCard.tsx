'use client';

import {
  PAYMENT_PROVIDERS,
  PAYMENT_PROVIDER_LABELS,
} from '@workspace/backend/config/paymentProviders';
import type { PaymentProvider } from '@workspace/backend/config/paymentProviders';
import { AlertCircle, CheckCircle2, Loader2, Save } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { describeError, toClientError } from '@/lib/errors';
import { PAYMENTS_STATUS_LABEL } from '@/modules/payments/format';

export type ProviderReadinessStatus = 'enabled' | 'disabled' | 'unconfigured';
export interface ProviderReadiness {
  status: ProviderReadinessStatus;
  configRevision: string | null;
  hasNonterminalSubscriptions: boolean;
}
export interface ActiveProviderCardProps {
  activeProvider: PaymentProvider | null;
  selectionRevision: string | null;
  providers: Record<PaymentProvider, ProviderReadiness>;
  providerDirty: Record<PaymentProvider, boolean>;
  onSaveSelection: (args: {
    provider: PaymentProvider;
    expectedSelectionRevision: string | null;
    expectedActiveProvider: PaymentProvider | null;
    expectedTargetRevision: string | null;
    confirmed: true;
  }) => Promise<unknown>;
}

export function ActiveProviderCard({
  activeProvider,
  selectionRevision,
  providers,
  providerDirty,
  onSaveSelection,
}: ActiveProviderCardProps) {
  const [selected, setSelected] = useState<PaymentProvider | null>(activeProvider);
  const [touched, setTouched] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    variant: 'default' | 'destructive';
    title: string;
    message: string;
    conflict?: boolean;
  } | null>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!touched) setSelected(activeProvider);
  }, [activeProvider, touched]);
  const label = (provider: PaymentProvider | null) =>
    provider ? PAYMENT_PROVIDER_LABELS[provider] : 'None';
  const activeUnready = activeProvider !== null && providers[activeProvider].status !== 'enabled';
  const targetLabel = selected ? label(selected) : null;
  const canSave =
    selected !== null &&
    selected !== activeProvider &&
    providers[selected].status === 'enabled' &&
    !providerDirty[selected] &&
    !pending;
  const helper = selectionHelper({ selected, activeProvider, providers, providerDirty, pending });
  const reloadSelection = () => {
    setSelected(activeProvider);
    setTouched(false);
    setFieldError(null);
    setResult(null);
  };
  const onOpenChange = (open: boolean) => {
    setConfirmOpen(open);
    if (!open && activeProvider)
      setResult({
        variant: 'default',
        title: '',
        message: `Not saved. The active provider is still ${label(activeProvider)}.`,
      });
  };
  const confirm = async () => {
    if (!selected) return;
    const captured = {
      provider: selected,
      expectedSelectionRevision: selectionRevision,
      expectedActiveProvider: activeProvider,
      expectedTargetRevision: providers[selected].configRevision,
      confirmed: true as const,
    };
    setConfirmOpen(false);
    setPending(true);
    setFieldError(null);
    setResult(null);
    try {
      await onSaveSelection(captured);
      setTouched(false);
      setResult({
        variant: 'default',
        title: 'Active provider updated',
        message: `New checkouts now use ${label(selected)}.`,
      });
    } catch (error) {
      const parsed = toClientError(error);
      if (parsed.code === 'INVALID_INPUT' && parsed.details.field === 'activeProvider')
        setFieldError(
          describeError(error, {
            fallback: `${label(selected)} must be enabled before it can be the active provider.`,
          }).message
        );
      else if (parsed.code === 'CONFLICT')
        setResult({
          variant: 'destructive',
          title: 'This selection changed in another session.',
          message: 'Review the current provider and try again.',
          conflict: true,
        });
      else
        setResult({
          variant: 'destructive',
          title: 'Could not save the active provider.',
          message: describeError(error, {
            fallback: 'Could not save the active provider. Please try again.',
          }).message,
        });
    } finally {
      setPending(false);
    }
  };
  const body = confirmationBody(selected, activeProvider);
  return (
    <Card className="min-h-[320px] max-h-[470px]">
      <CardHeader>
        <CardTitle>Active Provider</CardTitle>
        <CardDescription>The provider that handles new checkouts and pricing.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {activeUnready && (
          <Alert role="alert">
            <AlertCircle />
            <AlertDescription>
              <strong>{label(activeProvider)} is the active provider but is not ready.</strong> New
              checkouts and pricing are unavailable until {label(activeProvider)} is enabled.
            </AlertDescription>
          </Alert>
        )}
        <div className="space-y-2">
          <Label id="active-provider-label" htmlFor="active-provider">
            Active provider
          </Label>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Select
              value={selected ?? undefined}
              onValueChange={(value) => {
                setSelected(value as PaymentProvider);
                setTouched(true);
                setFieldError(null);
                setResult(null);
              }}
              disabled={pending}
            >
              <SelectTrigger
                id="active-provider"
                aria-labelledby="active-provider-label"
                aria-invalid={fieldError ? true : undefined}
                aria-describedby={fieldError ? 'active-provider-error' : 'active-provider-help'}
                className="w-full sm:w-[280px]"
              >
                <SelectValue placeholder="Select a provider" />
              </SelectTrigger>
              <SelectContent>
                {PAYMENT_PROVIDERS.map((provider) => (
                  <SelectItem
                    key={provider}
                    value={provider}
                    disabled={
                      providers[provider].status !== 'enabled' && provider !== activeProvider
                    }
                  >
                    {PAYMENT_PROVIDER_LABELS[provider]} ·{' '}
                    {PAYMENTS_STATUS_LABEL[providers[provider].status]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              ref={saveRef}
              onClick={() => setConfirmOpen(true)}
              disabled={!canSave}
              className="w-full sm:w-auto"
            >
              {pending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              {pending ? 'Saving…' : 'Save provider'}
            </Button>
          </div>
          <p id="active-provider-help" className="text-xs text-muted-foreground">
            {helper}
          </p>
          {fieldError && (
            <p role="alert" id="active-provider-error" className="text-xs text-destructive">
              {fieldError}
            </p>
          )}
        </div>
        {result &&
          (result.title ? (
            <Alert variant={result.variant}>
              {result.variant === 'destructive' ? <AlertCircle /> : <CheckCircle2 />}
              <AlertTitle>{result.title}</AlertTitle>
              <AlertDescription>
                <p>{result.message}</p>
                {result.conflict && (
                  <Button variant="outline" size="sm" onClick={reloadSelection}>
                    Reload selection
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          ) : (
            <p className="text-xs text-muted-foreground">{result.message}</p>
          ))}
      </CardContent>
      <AlertDialog open={confirmOpen} onOpenChange={onOpenChange}>
        <AlertDialogContent finalFocus={saveRef} className="max-w-xs sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Switch to {targetLabel} for new subscriptions?</AlertDialogTitle>
            <AlertDialogDescription>{body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending} autoFocus>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              Switch to {targetLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function selectionHelper(input: {
  selected: PaymentProvider | null;
  activeProvider: PaymentProvider | null;
  providers: Record<PaymentProvider, ProviderReadiness>;
  providerDirty: Record<PaymentProvider, boolean>;
  pending: boolean;
}): string {
  const { selected, activeProvider, providers, providerDirty, pending } = input;
  if (pending) return 'Saving the active provider…';
  if (!selected) return 'Only an enabled provider can be active.';
  if (selected === activeProvider) return 'This is the current active provider.';
  if (providers[selected].status !== 'enabled')
    return `${PAYMENT_PROVIDER_LABELS[selected]} must be enabled before it can be the active provider.`;
  if (providerDirty[selected])
    return `Save ${PAYMENT_PROVIDER_LABELS[selected]} configuration before selecting it.`;
  return `Not saved. The active provider is still ${activeProvider ? PAYMENT_PROVIDER_LABELS[activeProvider] : 'None'}.`;
}

function confirmationBody(
  selected: PaymentProvider | null,
  activeProvider: PaymentProvider | null
): string {
  if (!selected) return '';
  const nextLabel = PAYMENT_PROVIDER_LABELS[selected];
  if (!activeProvider)
    return `Pricing and new checkouts will use ${nextLabel}. Existing subscriptions are not moved or canceled.`;
  const currentLabel = PAYMENT_PROVIDER_LABELS[activeProvider];
  return `Pricing and new checkouts will use ${nextLabel}. Existing subscriptions are not moved or canceled. ${currentLabel} subscriptions stay with ${currentLabel} and can still be managed from billing while ${currentLabel} stays enabled.`;
}
