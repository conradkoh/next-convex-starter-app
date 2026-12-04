'use client';

import {
  PAYMENT_PROVIDERS,
  PAYMENT_PROVIDER_LABELS,
} from '@workspace/backend/config/paymentProviders';
import type { PaymentProvider } from '@workspace/backend/config/paymentProviders';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { ProviderReadiness } from '@/modules/payments/ActiveProviderCard';
import {
  PAYMENTS_STATUS_LABEL,
  PAYMENTS_STATUS_TONE,
  TONE_DOT_CLASS,
  TONE_TEXT_CLASS,
} from '@/modules/payments/format';
import { ProviderConfigForm } from '@/modules/payments/ProviderConfigForm';
import type { ProviderConfigFormProps } from '@/modules/payments/ProviderConfigForm';

export function ProviderSection(
  props: ProviderConfigFormProps & {
    provider: PaymentProvider;
    providerReadiness: ProviderReadiness;
  }
) {
  const { provider, providerReadiness, ...formProps } = props;
  const tone = PAYMENTS_STATUS_TONE[providerReadiness.status];
  return (
    <section
      id={`provider-${provider}`}
      aria-labelledby={`provider-${provider}-heading`}
      className="scroll-mt-20 space-y-3"
    >
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`provider-${provider}-heading`} className="text-lg font-semibold">
            {PAYMENT_PROVIDER_LABELS[provider]}
          </h2>
          {formProps.isActive && <Badge variant="outline">Active provider</Badge>}
          {providerReadiness.hasNonterminalSubscriptions && (
            <Badge variant="outline">Has subscribers</Badge>
          )}
        </div>
        <span
          className={cn(
            'flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider',
            TONE_TEXT_CLASS[tone]
          )}
        >
          <span className={cn('h-1.5 w-1.5', TONE_DOT_CLASS[tone])} aria-hidden="true" />
          {PAYMENTS_STATUS_LABEL[providerReadiness.status]}
        </span>
      </div>
      <ProviderConfigForm {...formProps} />
    </section>
  );
}

export function ProviderSectionNav({
  active,
  providers,
}: {
  active: PaymentProvider | null;
  providers: Record<PaymentProvider, ProviderReadiness>;
}) {
  return (
    <div className="sticky top-0 z-10 -mx-4 border-b bg-background/95 px-4 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/60 lg:-mx-6 lg:px-6">
      <nav aria-label="Provider sections" className="flex items-center gap-2 overflow-x-auto">
        <span className="whitespace-nowrap text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
          Active: {active ? PAYMENT_PROVIDER_LABELS[active] : 'None'}
        </span>
        {PAYMENT_PROVIDERS.map((provider) => {
          const tone = PAYMENTS_STATUS_TONE[providers[provider].status];
          return (
            <Link
              key={provider}
              href={`#provider-${provider}`}
              className="inline-flex items-center gap-1.5 whitespace-nowrap border px-2 py-1 text-xs font-medium hover:bg-muted"
            >
              <span
                className={cn('h-1.5 w-1.5 shrink-0', TONE_DOT_CLASS[tone])}
                aria-hidden="true"
              />
              {PAYMENT_PROVIDER_LABELS[provider]}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
