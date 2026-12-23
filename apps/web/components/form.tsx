'use client';

import type { ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { Button, type ButtonProps } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type FormState = { error?: string; ok?: string; link?: string } | undefined;

/** A submit button that disables itself and swaps its label while the form is pending. */
export function SubmitButton({
  children,
  pending: pendingLabel,
  ...props
}: ButtonProps & { pending?: ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending || props.disabled} {...props}>
      {pending ? (pendingLabel ?? children) : children}
    </Button>
  );
}

export function Label({
  htmlFor,
  children,
  optional,
  className,
}: {
  htmlFor?: string;
  children: ReactNode;
  optional?: boolean;
  className?: string;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className={cn('mb-1.5 block text-sm font-medium text-gray-700', className)}
    >
      {children}
      {optional ? <span className="font-normal text-gray-400"> (optional)</span> : null}
    </label>
  );
}

export function Alert({
  kind,
  children,
  className,
}: {
  kind: 'error' | 'success' | 'warning' | 'info';
  children: ReactNode;
  className?: string;
}) {
  const styles = {
    error: 'bg-red-50 border-red-200 text-red-700',
    success: 'bg-green-50 border-green-200 text-green-800',
    warning: 'bg-amber-50 border-amber-200 text-amber-800',
    info: 'bg-blue-50 border-blue-200 text-blue-800',
  }[kind];
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={cn('rounded-lg border px-4 py-3 text-sm', styles, className)}
    >
      {children}
    </div>
  );
}

/** Shows the result of a server action: an error, a success message, and a link to copy. */
export function FormMessage({ state }: { state: FormState }) {
  if (!state) return null;
  return (
    <>
      {state.error ? <Alert kind="error">{state.error}</Alert> : null}
      {state.ok ? <Alert kind="success">{state.ok}</Alert> : null}
      {state.link ? <CopyLink link={state.link} /> : null}
    </>
  );
}

export function CopyLink({ link }: { link: string }) {
  return (
    <div className="flex items-center gap-2">
      <input
        readOnly
        value={link}
        onFocus={(e) => e.currentTarget.select()}
        className="h-9 flex-1 rounded-md border border-gray-300 bg-gray-50 px-3 font-mono text-xs text-gray-700"
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => navigator.clipboard?.writeText(link)}
      >
        Copy
      </Button>
    </div>
  );
}
