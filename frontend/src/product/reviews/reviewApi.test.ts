import {expect, it, vi} from 'vitest';
import {bindAccountCartReader} from '../cart/accountCartAdmission';
import {authenticationStarted, authenticationFinished, createAppStore} from '../../store';
import {buyerReview, readReviewFeed} from './reviewApi';

vi.hoisted(() => vi.stubEnv('MODE', 'shared-cart-local'));
const ownerId = crypto.randomUUID(), productId = 'candle-holder', sku = 'brass';
const binding = {ownerId, namespace: crypto.randomUUID(), writeContext: crypto.randomUUID()};
const rating = 5, text = 'Thanks!', version = '1';
const review = {sku, rating, text};
const editor = {ownerId, productId, eligibleSkus:[sku], version, review};
const row = {...review, updatedAt:'2026-01-03T11:00:00Z', reply:null};
const signal = new AbortController().signal;
const csrf = () => Response.json({headerName:'X-CSRF-TOKEN', parameterName:'_csrf', token:'valid'});
function admit() {
  const store = createAppStore('en'), owner = {document:'here', epoch:1, request:1, revision:'one'};
  store.dispatch(authenticationStarted({owner, phase:'CHECKING', notice:'NONE'}));
  store.dispatch(authenticationFinished({owner, result:{phase:'AUTHENTICATED', notice:'NONE', user:{id:ownerId,status:'ACTIVE'}}}));
  return bindAccountCartReader(store, {
    read: async () => ({kind:'ready', ownerId, cart:[], binding}),
    recover: async () => 'denied',
  }, {isCurrentOwner: () => true});
}

it('reads the recent page without credentials and uses the complete average, not just the visible rows', async () => {
  const response = {productId, count:200, average:3.9, reviews:Array(100).fill(row)};
  const http = vi.spyOn(window, 'fetch').mockResolvedValue(Response.json(response));
  expect(await readReviewFeed(productId, signal)).toEqual({count:200, average:3.9, reviews:response.reviews});
  expect(http).toHaveBeenCalledWith('/api/product-reviews/' + productId,
    expect.objectContaining({method:'GET', credentials:'omit', cache:'no-store', redirect:'error'}));
});
it.each([
  {productId:'another'}, {average:null}, {count:-1}, {reviews:[]}, {reviews:[{...row, rating:0}]},
  {reviews:[{...row, text:'x'.repeat(2001)}]}, {reviews:[{...row, updatedAt:'invalid'}]},
])('does not present a malformed or unrelated public result as real reviews', async invalid => {
  vi.spyOn(window, 'fetch').mockResolvedValue(Response.json({productId, count:1, average:5, reviews:[row], ...invalid}));
  await expect(readReviewFeed(productId, signal)).rejects.toThrow('INVALID_PRODUCT_REVIEW_RESPONSE');
});
it.each([
  {ownerId:crypto.randomUUID()}, {productId:'another'}, {version:'01'}, {version:'0'}, {review:null},
  {eligibleSkus:['../brass']}, {review:{...review, rating:5.5}},
])('does not expose an invalid private response or another buyer’s purchase', async invalid => {
  const admission = admit();
  vi.spyOn(window, 'fetch').mockResolvedValue(Response.json({...editor, ...invalid}));
  try { await expect(buyerReview(admission, productId, signal)).rejects.toThrow('INVALID_PRODUCT_REVIEW_RESPONSE'); }
  finally { admission.dispose(); }
});
it('does not submit a draft if the account changes during CSRF acquisition', async () => {
  const admission = admit();
  const http = vi.spyOn(window, 'fetch').mockImplementation(async () => { admission.dispose(); return csrf(); });
  await expect(buyerReview(admission, productId, signal, {...review, binding, version:'0'})).rejects.toThrow();
  expect(http.mock.calls.map(([url]) => url)).toEqual(['/auth/csrf']);
});
it('rejects a stale acknowledgment even for a matching SKU and score', async () => {
  const admission = admit();
  vi.spyOn(window, 'fetch').mockResolvedValueOnce(csrf()).mockResolvedValueOnce(Response.json(editor));
  try { await expect(buyerReview(admission, productId, signal, {...review, binding, version})).rejects.toThrow(); }
  finally { admission.dispose(); }
});
