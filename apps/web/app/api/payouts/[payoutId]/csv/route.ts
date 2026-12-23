import { audit } from '@emp/auth';
import { payoutFile } from '@emp/payouts';
import { currentUser } from '@/lib/auth';
import { db } from '@/lib/server';

export const dynamic = 'force-dynamic';

/** Download a payout's CSV from the payout log. */
export async function GET(_req: Request, { params }: { params: Promise<{ payoutId: string }> }) {
  const user = await currentUser();
  if (!user) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  if (!user.permissions.has('payouts.view')) {
    return Response.json({ error: 'Not allowed.' }, { status: 403 });
  }
  const { payoutId } = await params;
  const file = await payoutFile(db(), payoutId);
  if (!file) return Response.json({ error: 'Not in the payout log.' }, { status: 404 });
  await audit(db(), { userId: user.id, action: 'payout-report.downloaded', target: payoutId });
  return new Response(file.csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${file.fileName.replace(/[^\w.-]/g, '_')}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
