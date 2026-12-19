import type {AccountCartAdmission} from '../cart/accountCartAdmission';
import {localCartCommands, type Binding} from '../cart/localCartCommands';
import {isCatalogKey, type CatalogRating} from '../catalog/localCatalog';

export type Review = {sku: string; rating: number; text: string};
export type PublishedReview = Review & {updatedAt: string; reply: string | null};
export type ReviewFeed = CatalogRating & {reviews: PublishedReview[]};
export type BuyerReview = {eligibleSkus: string[]; version: string; review: Review | null};
export const reviewLimit = 2000;

function invalid(): never { throw Error('INVALID_PRODUCT_REVIEW_RESPONSE'); }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function sku(value: unknown) {
  return isCatalogKey(value) && value.length <= 200 ? value : invalid();
}
function message(value: unknown) {
  return typeof value === 'string' && Array.from(value).length <= reviewLimit ? value : invalid();
}
function readReview(row: Record<string, unknown>): Review {
  const {rating} = row;
  if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5) return invalid();
  return {sku: sku(row.sku), rating, text: message(row.text)};
}

/** Reviews and the authoritative average come from one snapshot. The recent
 * page can be smaller than the population; never average the visible rows. */
export async function readReviewFeed(productId: string, signal: AbortSignal): Promise<ReviewFeed> {
  if (!isCatalogKey(productId) || productId.length > 200) return invalid();
  const response = await fetch('/api/product-reviews/' + productId, {
    method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error',
    headers: {Accept: 'application/json'}, signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (response.status !== 200 || response.redirected || response.headers.get('content-type')?.split(';')[0] !== 'application/json') return invalid();
  const data = record(await response.json());
  const {count, average, reviews} = data;
  if (data.productId !== productId || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 ||
      !Array.isArray(reviews) || reviews.length !== Math.min(count, 100)) return invalid();
  if (count === 0 && average === null) return {count, average, reviews: []};
  if (!count || typeof average !== 'number' || !Number.isInteger(average * 10) || average < 1 || average > 5) return invalid();
  return {count, average, reviews: reviews.map(item => {
    const row = record(item), {updatedAt, reply} = row;
    if (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) return invalid();
    return {...readReview(row), updatedAt, reply: reply === null ? null : message(reply)};
  })};
}

/** The account transport guards the CSRF round trip and sends the original
 * binding. A successful response must still name this buyer and this product.
 * A lost write is reconciled by reading; never replay with a newer version. */
export async function buyerReview(admission: AccountCartAdmission, productId: string, signal: AbortSignal,
  edit?: Review & {binding: Binding; version: string}): Promise<BuyerReview | 'reauth' | 'conflict' | 'invalid'> {
  const api = localCartCommands(window.fetch.bind(window), {ownerId: admission.userId, owns: admission.access.ownsDisplay});
  const {status, value} = await api.productReview(productId, signal, edit);
  if (status === 401 || status === 403 || (status === 409 && !edit)) return 'reauth';
  if (status === 409) return 'conflict';
  if (status === 422) return 'invalid';
  const {ownerId, version, eligibleSkus} = value;
  if (ownerId !== admission.userId || value.productId !== productId || !Array.isArray(eligibleSkus) ||
      typeof version !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(version) || BigInt(version) > 9223372036854775807n) return invalid();
  const review = value.review === null ? null : readReview(record(value.review));
  if ((version === '0') !== (review === null)) return invalid();
  if (edit && (review?.rating !== edit.rating || review.sku !== edit.sku || review.text !== edit.text ||
      BigInt(version) !== BigInt(edit.version) + 1n)) return invalid();
  return {version, review, eligibleSkus: eligibleSkus.map(sku)};
}
