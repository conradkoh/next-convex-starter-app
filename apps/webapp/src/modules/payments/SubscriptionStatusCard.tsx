import { Loader2 } from 'lucide-react';

import { TONE_DOT_CLASS, TONE_TEXT_CLASS, type SubscriptionPresentation } from './format';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

export interface SubscriptionStatusCardProps {
  planName: string;
  presentation: SubscriptionPresentation;
  isManaging: boolean;
  manageError: string | null;
  onManage: () => void;
  restartHref?: string;
}
export function SubscriptionStatusCard({
  planName,
  presentation,
  isManaging,
  manageError,
  onManage,
  restartHref,
}: SubscriptionStatusCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Subscription</CardTitle>
        <CardDescription>Your current plan and renewal details.</CardDescription>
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
        {presentation.dateLabel && presentation.dateValue && (
          <dl className="text-sm">
            <div className="flex flex-col gap-0.5 border-b-2 border-border/10 py-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-2">
              <dt className="font-medium">{presentation.dateLabel}</dt>
              <dd className="tabular-nums">{presentation.dateValue}</dd>
            </div>
          </dl>
        )}
        {presentation.note && <p className="text-xs text-muted-foreground">{presentation.note}</p>}
        <div className="space-y-2">
          <Button className="w-full sm:w-auto" onClick={onManage} disabled={isManaging}>
            {isManaging && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {isManaging ? 'Opening billing…' : 'Manage subscription'}
          </Button>
          {restartHref && (
            <a className="block text-sm underline underline-offset-4" href={restartHref}>
              Start a new subscription
            </a>
          )}
          <div className="min-h-10">
            {manageError && (
              <p role="alert" className="text-xs text-destructive">
                {manageError}
              </p>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
