import { ebayHosts, type EbayEnv } from './environment';

export interface EbayUser {
  userId: string;
  username: string;
  accountType?: string;
}

/** The connected seller's eBay username (Commerce Identity API). */
export async function getEbayUser(
  env: EbayEnv,
  accessToken: string,
  f: typeof fetch = fetch,
): Promise<EbayUser> {
  const res = await f(`${ebayHosts(env).apiz}/commerce/identity/v1/user/`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`eBay identity lookup failed: ${res.status}`);
  return (await res.json()) as EbayUser;
}
