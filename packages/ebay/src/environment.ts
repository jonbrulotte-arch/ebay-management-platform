export type EbayEnv = 'production' | 'sandbox';

export interface EbayHosts {
  auth: string;
  api: string;
  apiz: string;
}

export function ebayHosts(env: EbayEnv): EbayHosts {
  return env === 'sandbox'
    ? {
        auth: 'https://auth.sandbox.ebay.com',
        api: 'https://api.sandbox.ebay.com',
        apiz: 'https://apiz.sandbox.ebay.com',
      }
    : { auth: 'https://auth.ebay.com', api: 'https://api.ebay.com', apiz: 'https://apiz.ebay.com' };
}

/**
 * OAuth scopes requested at connect time. Covers Phase 0–4 so the seller only consents once
 * (eBay refresh tokens last ~18 months).
 */
export const USER_SCOPES = [
  'https://api.ebay.com/oauth/api_scope',
  'https://api.ebay.com/oauth/api_scope/sell.inventory',
  'https://api.ebay.com/oauth/api_scope/sell.account',
  'https://api.ebay.com/oauth/api_scope/sell.fulfillment',
  'https://api.ebay.com/oauth/api_scope/sell.finances',
  'https://api.ebay.com/oauth/api_scope/sell.analytics.readonly',
  'https://api.ebay.com/oauth/api_scope/sell.marketing',
  'https://api.ebay.com/oauth/api_scope/commerce.identity.readonly',
] as const;
