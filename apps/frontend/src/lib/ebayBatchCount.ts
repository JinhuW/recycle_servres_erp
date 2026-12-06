import { useSyncExternalStore } from 'react';
import { api } from './api';

// ─── Sidebar badge ────────────────────────────────────────────────────────────
// eBay batches waiting on the viewer (for a manager: every one still waiting).
// A manager sends them from another session, so the count polls while the tab
// is visible; an answer on the eBay page fires EBAY_BATCHES_CHANGED.

const EBAY_BATCHES_CHANGED = 'ebay-batches-changed';
const POLL_MS = 60_000;
let count = 0;
let reading = false;
let timer = 0;
const readers = new Set<() => void>();

function readCount() {
  if (reading) return;
  reading = true;
  api.get<{ pending: number }>('/api/ebay/batches/count')
    // A badge that fails to load stays as it was; it is never worth a dialog.
    .then(r => { count = r.pending; for (const l of readers) l(); }, () => {})
    .finally(() => { reading = false; });
}

const readIfVisible = () => { if (document.visibilityState === 'visible') readCount(); };

function watchCount(onChange: () => void) {
  if (readers.size === 0) {
    window.addEventListener(EBAY_BATCHES_CHANGED, readCount);
    document.addEventListener('visibilitychange', readIfVisible);
    timer = window.setInterval(readIfVisible, POLL_MS);
  }
  readers.add(onChange);
  readCount();
  return () => {
    readers.delete(onChange);
    if (readers.size === 0) {
      window.removeEventListener(EBAY_BATCHES_CHANGED, readCount);
      document.removeEventListener('visibilitychange', readIfVisible);
      window.clearInterval(timer);
    }
  };
}

const watchNothing = () => () => {};

/** Pending eBay batches for whoever works the desk. */
export function useEbayBatchCount(enabled: boolean): number {
  const n = useSyncExternalStore(enabled ? watchCount : watchNothing, () => count);
  return enabled ? n : 0;
}

export const ebayBatchesChanged = () => window.dispatchEvent(new Event(EBAY_BATCHES_CHANGED));
