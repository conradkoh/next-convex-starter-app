import { LockKeyhole } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export function PaymentsUnavailableCard({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: { href: string; label: string };
}) {
  return (
    <Card>
      <CardContent className="flex flex-col items-start gap-3 pt-6">
        <LockKeyhole className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-base font-medium">{title}</h2>
        <p className="text-sm text-muted-foreground">{description}</p>
        {action && (
          <Link href={action.href} className="block w-full sm:w-auto">
            <Button variant="outline" className="w-full sm:w-auto">
              {action.label}
            </Button>
          </Link>
        )}
      </CardContent>
    </Card>
  );
}
