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

export type EbayConnection = {
  configured: boolean;
  keyAvailable: boolean;
  /** Listings published through the API that are still to post or live. */
  publishedListings: number;
  /** False when the stored sign-in can't be opened (EBAY_KEY changed); null when not connected. */
  tokenReadable: boolean | null;
  environment: 'sandbox' | 'production';
  connected: boolean;
  otherEnvironment: 'sandbox' | 'production' | null;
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

// The CompSniper key behind the Market's eBay sold price. Only its last four
// come back.
export type SoldPriceKey = {
  saved: boolean;
  last4: string | null;
  /** A saved key that no longer opens (blanked by the prod→dev copy, or a rotated server key). */
  storedUnreadable: boolean;
  keyAvailable: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  usage: { plan: string; quota: number; used: number; available: number; periodEnd: string | null } | null;
  stats: { priced: number; noMatch: number; skipped: number; unchecked: number; lastCheckedAt: string | null };
};

export const loadSoldPriceKey = () => api.get<SoldPriceKey>('/api/ebay/sold-price-key');
export const saveSoldPriceKey = (apiKey: string) => api.put<SoldPriceKey>('/api/ebay/sold-price-key', { apiKey });
export const removeSoldPriceKey = () => api.delete<SoldPriceKey>('/api/ebay/sold-price-key');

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
