import { createContext, useContext, useSyncExternalStore } from 'react';
import { unrated, type CatalogRating } from './catalogEntries';
import { entryForPath, isCatalogKey, ratingForPath } from './localCatalog';
import { sharedCatalogMode } from './permanentCatalog';

// Price and stock are a per-document snapshot. Public ratings change on a
// successful review, independently of both that snapshot and the signed-in user.
let ratings = new Map<string, CatalogRating>();
let complete = false;
let pending: Promise<void> | undefined;
const listeners = new Set<() => void>();
// The read-only fallback for a failed account check must contact only the
// catalog. Subscribe to the separate ratings service only on a normal storefront
// with at least one visible rating, not on cart, checkout or unavailable pages.
export const LiveRatings = createContext(false);
const passive = () => () => {};
function refreshVisible() {
  void refreshProductRatings().catch(() => undefined); // Keep the neutral link or last confirmed value.
}
function subscribe(notify: () => void) {
  if (!listeners.size) {
    window.addEventListener('focus', refreshVisible);
    if (!complete) refreshVisible();
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) window.removeEventListener('focus', refreshVisible);
  };
}
function changed() {
  for (const notify of listeners) notify();
}

function parseRating(value: unknown): CatalogRating {
  if (value && typeof value === 'object' && 'count' in value && 'average' in value) {
    const {count, average} = value;
    if (count === 0 && average === null) return unrated;
    if (typeof count === 'number' && Number.isSafeInteger(count) && count > 0 &&
        typeof average === 'number' && average >= 1 && average <= 5 && Number.isInteger(average * 10)) {
      return {count, average};
    }
  }
  throw new Error('INVALID_PRODUCT_RATING');
}

export function updateProductRating(productId: string, value: CatalogRating) {
  if (!sharedCatalogMode) return;
  ratings.set(productId, {...parseRating(value)});
  changed();
}

async function loadRatings() {
  const before = new Map(ratings);
  const response = await fetch('/api/product-ratings', {
    method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error',
    headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw new Error('RATINGS_UNAVAILABLE');
  }
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object' || !('ratings' in body) || !Array.isArray(body.ratings)) {
    throw new Error('INVALID_PRODUCT_RATINGS');
  }
  const next = new Map<string, CatalogRating>();
  for (const row of body.ratings) {
    if (!isCatalogKey(row?.productId) || next.has(row.productId)) throw new Error('INVALID_PRODUCT_RATINGS');
    next.set(row.productId, parseRating(row));
  }
  // A page-level GET finishing during the batch has the newer result. In
  // particular, a slow landing-page response must not roll back a new vote.
  for (const [id, value] of ratings) if (value !== before.get(id)) next.set(id, value);
  ratings = next;
  complete = true;
  changed();
}

export function refreshProductRatings(): Promise<void> {
  if (!sharedCatalogMode) return Promise.resolve();
  return pending ??= loadRatings().finally(() => { pending = undefined; });
}

export function useProductRating(href?: string): CatalogRating | undefined {
  const id = sharedCatalogMode && href ? entryForPath(href)?.id : undefined;
  const active = useContext(LiveRatings);
  const live = useSyncExternalStore(active && id ? subscribe : passive,
    () => id ? ratings.get(id) ?? (complete ? unrated : undefined) : undefined);
  return sharedCatalogMode || !href ? live : ratingForPath(href);
}
