import { audit } from '@emp/auth';
import { competitorCoverage, competitorRows } from '@emp/insights';
import { currentUser } from '@/lib/auth';
import { competitorWorkbook } from '@/lib/competitor-report';
import { db } from '@/lib/server';

export const dynamic = 'force-dynamic';

/** Download the Competitor prices report as an Excel workbook. */
export async function GET() {
  const user = await currentUser();
  if (!user) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  if (!user.permissions.has('competitors.view'))
    return Response.json({ error: 'Not allowed.' }, { status: 403 });
  const now = new Date();
  const [rows, coverage] = await Promise.all([competitorRows(db()), competitorCoverage(db(), now)]);
  const file = await competitorWorkbook(rows, coverage, now);
  await audit(db(), {
    userId: user.id,
    action: 'competitors.exported',
    details: { listings: rows.length },
  });
  const date = now.toISOString().slice(0, 10);
  return new Response(new Uint8Array(file), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="competitor-prices-${date}.xlsx"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
