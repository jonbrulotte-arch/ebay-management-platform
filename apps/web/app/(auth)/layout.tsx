import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-900 px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <h1 className="text-3xl font-bold tracking-tight text-white">
            eBay <span className="text-blue-400">Management</span>
          </h1>
          <p className="mt-1 text-sm text-gray-400">eBay Management Platform</p>
        </div>
        <div className="rounded-xl border border-gray-200 bg-white p-8 shadow-sm">{children}</div>
      </div>
    </div>
  );
}
