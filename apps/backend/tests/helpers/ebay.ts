import { getTestDb } from './db';
import { testEnv } from './app';
import { saveEbayApp } from '../../src/ebay/appCredentials';
import { invalidateEbayConfig } from '../../src/ebay/config';
import { ebayAppKey } from '../../src/lib/sealed';

export const EBAY_APP = {
  environment: 'sandbox' as const,
  clientId: 'RecycleS-erp-SBX-abc',
  clientSecret: 'SBX-secret', // pragma: allowlist secret
  ruName: 'Recycle_Servers-RecycleS-erp-SB-xyz',
};

/** The eBay app keys as a manager would have saved them. Call after resetDb(). */
export async function seedEbayApp(over: Partial<typeof EBAY_APP> = {}): Promise<void> {
  invalidateEbayConfig();
  await saveEbayApp(getTestDb(), ebayAppKey(testEnv)!, { ...EBAY_APP, ...over }, null);
}
