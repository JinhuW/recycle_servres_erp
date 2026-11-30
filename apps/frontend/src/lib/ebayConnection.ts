import { api } from './api';

// Settings ▸ eBay: the seller account behind the eBay desk. The backend is
// apps/backend/src/routes/ebayConnection.ts; it never returns a token.

export type EbayDefaultsField = 'merchantLocationKey' | 'fulfillmentPolicyId' | 'paymentPolicyId' | 'returnPolicyId';

export type EbaySyncFlag = {
  saleId: string; listingId: string; ebayOrderId: string; sellOrderId: string | null;
  reason: 'cancelled_after_confirm'; seenAt: string;
};

export type EbaySyncResult = {
  from?: string; to?: string;
  ordersSeen: number; matched: number; newSales: number; updatedSales: number;
  linkedManual: number; dismissed: number; flags: EbaySyncFlag[];
  // Absent from results stored before these were counted.
  recoveredListings?: number;
  endedReleased?: number;
  /** Order lines the run couldn't record; they are retried. */
  skipped_lines?: { ebayOrderId: string; ebayLineItemId: string; listingId: string; error: string }[];
};

export type EbayEnvironment = 'sandbox' | 'production';

/** The eBay developer app's keys as the page may see them: never the Cert ID. */
export type EbayApp = {
  /** False when the server has no EBAY_KEY to seal the Cert ID with. */
  canStore: boolean;
  saved: boolean;
  /** Saved and openable: a saved secret the server's key no longer opens serves nothing. */
  configured: boolean;
  environment: EbayEnvironment | null;
  clientId: string | null;
  secretLast4: string | null;
  ruName: string | null;
  updatedAt: string | null;
  updatedBy: { id: string; name: string | null } | null;
};

export const loadEbayApp = () => api.get<EbayApp>('/api/ebay/app');
export const saveEbayApp = (body: { environment: EbayEnvironment; clientId: string; clientSecret?: string; ruName: string }) =>
  api.put<EbayApp & { ok: true }>('/api/ebay/app', body);

export type EbayConnection = {
  configured: boolean;
  keyAvailable: boolean;
  /** Listings published through the API that are still to post or live. */
  publishedListings: number;
  /** False when the stored sign-in can't be opened (EBAY_KEY changed); null when not connected. */
  tokenReadable: boolean | null;
  /** Null until the app keys are saved. */
  environment: EbayEnvironment | null;
  connected: boolean;
  otherEnvironment: EbayEnvironment | null;
  account: { userId: string | null; username: string | null } | null;
  marketplaceId: string | null;
  refreshTokenExpiresAt: string | null;
  reconnectSoon: boolean;
  expired: boolean;
  missingDefaults: EbayDefaultsField[];
  connectedAt: string | null;
  connectedBy: { id: string; name: string | null } | null;
  sync: {
    lastSyncAt: string | null;
    lastError: string | null;
    lastResult: EbaySyncResult | null;
    cursor: string | null;
  } | null;
};

export const loadEbayConnection = () => api.get<EbayConnection>('/api/ebay/connection');
export const disconnectEbay = () => api.delete<{ ok: true }>('/api/ebay/connection');
export const syncEbayNow = () => api.post<{ ok: true; result: EbaySyncResult }>('/api/ebay/sync', {});

/**
 * Connect and Reconnect are a full-page trip through eBay's consent page; the
 * backend sends the browser back to `/#/settings?section=ebay&ebay=…`.
 */
export function startEbayConnect(): void {
  window.location.assign('/api/ebay/oauth/start');
}

/** The i18n key for the callback's `reason` flag. */
export function ebayCallbackErrorKey(reason: string | null): string {
  switch (reason) {
    case 'state': return 'ebayCbErrState';
    case 'session': return 'ebayCbErrSession';
    case 'declined': return 'ebayCbErrDeclined';
    case 'exchange': return 'ebayCbErrExchange';
    case 'not_configured': return 'ebayNotConfigured';
    case 'no_key': return 'ebayNoKey';
    case 'forbidden': return 'ebayCbErrForbidden';
    default: return 'ebayCbErrOther';
  }
}
