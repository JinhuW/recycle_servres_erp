import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { handleFetchError, isNetworkError } from './errorToast';

describe('errors as the user reads them', () => {
  afterEach(() => { vi.restoreAllMocks(); delete (globalThis as { window?: unknown }).window; });

  it('tells a request that never landed from one the server refused', () => {
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkError(new ApiError(400, 'qty must be at least 1'))).toBe(false);
    expect(isNetworkError(new ApiError(503, 'unavailable'))).toBe(false);
  });

  const shown = () => {
    const dialog = vi.fn();
    (globalThis as { window?: unknown }).window = {
      __showErrorDialog: dialog,
      __noConnection: { title: 'No connection', msg: 'Check your signal and try again.' },
      location: { href: 'http://x/' },
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    return dialog;
  };

  it('says No connection rather than "Failed to fetch"', () => {
    const dialog = shown();
    handleFetchError(new TypeError('Failed to fetch'));
    expect(dialog).toHaveBeenCalledWith('Check your signal and try again.', undefined, 'No connection');
  });

  it('shows a refused request its reason without a request id', () => {
    const dialog = shown();
    handleFetchError(new ApiError(400, 'qty must be at least 1', { path: '/api/orders/PO-1', method: 'PATCH', requestId: 'abc-123' }));
    expect(dialog).toHaveBeenCalledWith('qty must be at least 1', undefined, undefined);
  });

  it('keeps the request id for a fault of ours, to quote and grep', () => {
    const dialog = shown();
    handleFetchError(new ApiError(500, 'boom', { path: '/api/orders', method: 'POST', requestId: 'abc-123' }));
    expect(dialog).toHaveBeenCalledWith('boom', ['POST /api/orders · abc-123'], undefined);
  });
});
