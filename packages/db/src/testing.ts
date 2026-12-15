/** Test helper: a fresh, migrated database named `<base db>_<suffix>` next to TEST_DATABASE_URL. */
import postgres from 'postgres';
import { runMigrations } from './migrate';

export async function freshTestDatabase(baseUrl: string, suffix: string): Promise<string> {
  const url = new URL(baseUrl);
  const name = `${url.pathname.slice(1)}_${suffix}`.replace(/[^a-z0-9_]/gi, '_');
  const admin = postgres(baseUrl, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop database if exists "${name}" with (force)`);
    await admin.unsafe(`create database "${name}"`);
  } finally {
    await admin.end();
  }
  url.pathname = `/${name}`;
  await runMigrations(url.toString());
  return url.toString();
}
