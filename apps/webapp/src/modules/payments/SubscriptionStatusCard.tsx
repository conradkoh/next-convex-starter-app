import type { PaymentProvider } from '@workspace/backend/config/paymentProviders';
import { Loader2 } from 'lucide-react';

import { TONE_DOT_CLASS, TONE_TEXT_CLASS, type SubscriptionPresentation } from './format';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

export interface SubscriptionStatusCardProps {
  provider: PaymentProvider;
  providerLabel: string;
  environment: 'sandbox' | 'production';
  planName: string;
  presentation: SubscriptionPresentation;
  manageAvailable: boolean;
  manageDisabled?: boolean;
  isManaging: boolean;
  manageError: string | null;
  onManage: () => void;
}

function manageUnavailableReason(providerLabel: string): string {
  return `Billing management for this subscription is unavailable because ${providerLabel} is not enabled. Ask a system administrator to enable ${providerLabel}.`;
}

function SubscriptionDate({ presentation }: { presentation: SubscriptionPresentation }) {
  if (!presentation.dateLabel || !presentation.dateValue) return null;
  return (
    <dl className="text-sm">
      <div className="flex flex-col gap-0.5 border-b-2 border-border/10 py-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-2">
        <dt className="font-medium">{presentation.dateLabel}</dt>
        <dd className="tabular-nums">{presentation.dateValue}</dd>
      </div>
    </dl>
  );
}

function SubscriptionManage({
  providerLabel,
  manageAvailable,
  manageDisabled = false,
  isManaging,
  manageError,
  onManage,
}: Pick<
  SubscriptionStatusCardProps,
  'providerLabel' | 'manageAvailable' | 'manageDisabled' | 'isManaging' | 'manageError' | 'onManage'
>) {
  return (
    <div className="space-y-2">
      <Button
        className="w-full sm:w-auto"
        onClick={onManage}
        disabled={!manageAvailable || manageDisabled || isManaging}
        aria-label={`Manage ${providerLabel} subscription`}
      >
        {isManaging && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {isManaging ? 'Opening billing…' : 'Manage subscription'}
      </Button>
      {!manageAvailable && (
        <p className="text-xs text-muted-foreground">{manageUnavailableReason(providerLabel)}</p>
      )}
      <div className="min-h-10">
        {manageError && (
          <p role="alert" className="text-xs text-destructive">
            {manageError}
          </p>
        )}
      </div>
    </div>
  );
}

export function SubscriptionStatusCard({
  provider,
  providerLabel,
  environment,
  planName,
  presentation,
  manageAvailable,
  manageDisabled = false,
  isManaging,
  manageError,
  onManage,
}: SubscriptionStatusCardProps) {
  return (
    <Card data-provider={provider}>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            {providerLabel}
          </span>
          {environment === 'sandbox' && <Badge variant="outline">Sandbox</Badge>}
        </div>
        <CardTitle>{providerLabel} subscription</CardTitle>
        <CardDescription>Your {providerLabel} plan and renewal details.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center gap-2">
          <span
            className={cn('h-1.5 w-1.5 shrink-0', TONE_DOT_CLASS[presentation.tone])}
            aria-hidden="true"
          />
          <span
            className={cn(
              'text-xs font-bold uppercase tracking-wider',
              TONE_TEXT_CLASS[presentation.tone]
            )}
          >
            {presentation.label}
          </span>
        </div>
        <p className="text-2xl font-bold uppercase tracking-tight">{planName}</p>
        <SubscriptionDate presentation={presentation} />
        {presentation.note && <p className="text-xs text-muted-foreground">{presentation.note}</p>}
        <SubscriptionManage
          providerLabel={providerLabel}
          manageAvailable={manageAvailable}
          manageDisabled={manageDisabled}
          isManaging={isManaging}
          manageError={manageError}
          onManage={onManage}
        />
      </CardContent>
    </Card>
  );
}
