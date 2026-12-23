import type { ReactNode } from 'react';
import { Alert } from './form';

/** Standard page frame: title, description, actions on the right, then the content. */
export function Page({
  title,
  description,
  actions,
  children,
  notice,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  notice?: { ok?: string; error?: string };
}) {
  return (
    <div className="mx-auto max-w-7xl space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{title}</h1>
          {description ? <div className="mt-1 text-sm text-gray-500">{description}</div> : null}
        </div>
        {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
      </div>
      {notice?.ok ? <Alert kind="success">{notice.ok}</Alert> : null}
      {notice?.error ? <Alert kind="error">{notice.error}</Alert> : null}
      {children}
    </div>
  );
}

export function Table({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
      <table className="min-w-full text-sm">{children}</table>
    </div>
  );
}

export function Th({ children, className = '' }: { children?: ReactNode; className?: string }) {
  return (
    <th
      className={`bg-gray-50 px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase ${className}`}
    >
      {children}
    </th>
  );
}

export function Td({ children, className = '' }: { children?: ReactNode; className?: string }) {
  return <td className={`px-4 py-3 text-sm text-gray-900 ${className}`}>{children}</td>;
}

export function Tr({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <tr className={`border-t border-gray-200 hover:bg-gray-50 ${className}`}>{children}</tr>;
}

export function EmptyRow({ cols, children }: { cols: number; children: ReactNode }) {
  return (
    <tr className="border-t border-gray-200">
      <td colSpan={cols} className="px-4 py-6 text-sm text-gray-400">
        {children}
      </td>
    </tr>
  );
}
