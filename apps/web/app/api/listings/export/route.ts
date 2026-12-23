import { audit } from '@emp/auth';
import { currentUser } from '@/lib/auth';
import { listingsWorkbook } from '@/lib/listings-report';
import { db } from '@/lib/server';

export const dynamic = 'force-dynamic';

/** Download everything in the Listings section as an Excel workbook. */
export async function GET() {
  const user = await currentUser();
  if (!user) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  if (!user.permissions.has('listings.view'))
    return Response.json({ error: 'Not allowed.' }, { status: 403 });
  const now = new Date();
  const file = await listingsWorkbook(db(), now);
  await audit(db(), { userId: user.id, action: 'listings.exported' });
  return new Response(new Uint8Array(file), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="listings-report-${now.toISOString().slice(0, 10)}.xlsx"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
