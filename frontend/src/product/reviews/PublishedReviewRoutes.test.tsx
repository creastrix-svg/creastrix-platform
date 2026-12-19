import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router';
import {afterEach, beforeAll, expect, it, vi} from 'vitest';
import {authenticationStarted, authenticationFinished, createAppStore} from '../../store';
import App from '../../App';
import {loadLocalCatalog} from '../catalog/localCatalog';
import {productCopy} from '../copy';
import {createLocalCartSession} from '../cart/localCartSession';
import {reviewCopy} from './reviewCopy';
import type {Review} from './reviewApi';

vi.hoisted(() => vi.stubEnv('MODE', 'shared-cart-local'));
// Guest IndexedDB availability is tested by PersistentStudio; this route
// suite starts with a usable storefront and a published catalog snapshot.
vi.mock('../studio/session/PersistentStudio', () => ({default: ({children}: React.PropsWithChildren) => children}));
vi.mock('../cart/guestCartBatch', async original => ({
  ...await original<typeof import('../cart/guestCartBatch')>(), hasClaimedGuestWork: async () => false,
}));
const text = (s: string) => Object.fromEntries(['en','de','es','fr','it','pl','ru'].map(locale => [locale,s]));
const href = '/collections/objects/tide', name = 'Porcelain espresso set';
beforeAll(async () => {
  // App lazy-loads this chunk. Keep module compilation outside DOM query timeouts.
  await import('../cart/LocalAccountStorefront');
  const variants = ['linen','clay'].map(id => ({id, sku:'espresso-'+id, cents:1400, previousCents:null, stock:7,
    name:text(id), colors:['#ddcbaa'], checkTone:'light', photos:[], model:null}));
  const product = {id:'espresso-set', name, href, personalizable:false, designFeeCents:0, currency:'EUR', variants};
  const entry = {id:product.id, name, href, kind:'offer', title:text('Espresso set'), material:text('Clay'), description:text(''),
    photo:null, thumb:null, categories:[], collectionId:null, collectionName:null, editionOrder:null, homeOrder:null, rating:{count:0,average:null}};
  const other = {id:'drift', name:'Published tray', href:'/products/drift'};
  const http = vi.spyOn(window,'fetch').mockResolvedValue(Response.json({products:[product,
    {...product,...other, variants:variants.map(v => ({...v,sku:'drift-'+v.id}))}], entries:[entry,{...entry,...other}], recommendations:[]}));
  try { await loadLocalCatalog(); } finally { http.mockRestore(); }
});

let session: ReturnType<typeof createLocalCartSession> | undefined;
afterEach(() => { session?.dispose(); session = undefined; });

function open(path: string, options: {guest?: boolean; unfulfilled?: boolean; reject?: number; previous?: Review} = {}) {
  const store = createAppStore('en');
  let ownerId = crypto.randomUUID();
  const owner = {document:crypto.randomUUID(), epoch:1, request:1, revision:crypto.randomUUID()};
  let namespace = crypto.randomUUID(), writeContext = crypto.randomUUID();
  let eligibleSkus = ['drift-clay','drift-linen'];
  let review = options.previous ?? null, version = review ? 1 : 0;
  const snapshot = (productId: string) => Response.json({
    ownerId, productId, version: String(version), review,
    eligibleSkus: options.unfulfilled ? [] : productId === 'drift' ? eligibleSkus : ['espresso-clay'],
  });
  const http = vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input), id = url.split('/').at(-1)!;
    if (url === '/api/account-cart') return Response.json({ownerId, kind:'ready', writeContext, namespace, cart:[]});
    if (url === '/api/account-cart/favorites') return Response.json({ownerId, version:'0', skus:[]});
    if (url === '/api/product-ratings') return Response.json({ratings:[]});
    if (url.startsWith('/api/account-cart/reviews/')) return snapshot(id);
    if (url.startsWith('/api/product-reviews/')) return Response.json({productId:id, count:review ? 1 : 0,
      average:review?.rating ?? null, reviews:review ? [{...review, updatedAt:'2026-01-03T10:00:00Z', reply:'Thank you!'}] : []});
    if (url === '/auth/csrf') return Response.json({token:'csrf', parameterName:'_csrf', headerName:'X-CSRF-TOKEN'});
    if (url === '/api/account-cart/reviews') {
      if (options.reject) return Response.json({error:'request_not_completed'}, {status:options.reject});
      const {productId, sku, rating, text} = JSON.parse(String(init?.body));
      review = {sku, rating, text};
      version++;
      return snapshot(productId);
    }
    throw Error('Unexpected request: ' + url);
  });
  store.dispatch(authenticationStarted({owner, phase:'CHECKING', notice:'NONE'}));
  store.dispatch(authenticationFinished({owner, result:options.guest ? {phase:'ANONYMOUS', notice:'NONE', user:null}
    : {phase:'AUTHENTICATED', notice:'NONE', user:{id:ownerId, status:'ACTIVE'}}}));
  session = createLocalCartSession(store, {isCurrentOwner: () => true}, http);
  render(<Provider store={store}><MemoryRouter initialEntries={[path]}><App cartSession={session}/></MemoryRouter></Provider>);
  let request = 1;
  return {
    http, namespace, writeContext,
    suspend: () => act(() => {
      store.dispatch(authenticationStarted({owner:{...owner, request:++request}, phase:'RECOVERY_REQUIRED', notice:'SUSPENDED'}));
    }),
    startTransition: () => act(() => {
      store.dispatch(authenticationStarted({owner:{...owner, request:++request}, phase:'CHECKING', notice:'NONE'}));
    }),
    resume: (change = '') => act(() => {
      if (change === 'buyer') ownerId = crypto.randomUUID();
      if (change === 'write context') writeContext = crypto.randomUUID();
      if (change === 'namespace') namespace = crypto.randomUUID();
      if (change === 'purchase') eligibleSkus = ['drift-clay'];
      if (change === 'version') { review = {sku:'drift-clay', text:'Updated elsewhere', rating:3}; version++; }
      if (change === 'denial') store.dispatch(authenticationStarted({owner:{...owner, request}, phase:'DENIED', notice:'SECURITY_DENIED'}));
      store.dispatch(authenticationFinished({owner:{...owner, request}, result:{phase:'AUTHENTICATED', notice:'NONE', user:{id:ownerId, status:'ACTIVE'}}}));
    }),
  };
}

it.each([href + '/reviews', href.toUpperCase() + '/REVIEWS/'])('uses the published name and selected variant at %s', async path => {
  open(path + '?variant=clay');
  expect(await screen.findByRole('heading',{name:productCopy.en.reviews.replace('{product}',name)})).toBeVisible();
  expect(await screen.findByRole('link',{name:productCopy.en.writeReview})).toHaveAttribute('href',href+'/reviews/new?variant=clay');
  expect(document.title).toBe(productCopy.en.reviews.replace('{product}',name) + ' · Creastrix');
});

it.each(['/products/drift/REVIEWS','/products/drift/reviews//'])('opens %s through the app shell with matching tab metadata', async path => {
  open(path);
  const title = productCopy.en.reviews.replace('{product}','Published tray');
  expect(await screen.findByRole('heading',{name:title})).toBeVisible();
  expect(document.title).toBe(title + ' · Creastrix');
});

it('opens a direct review form with the published variant and rating intact', async () => {
  open('/PrOdUcTs/DrIfT/ReViEwS/NEW//?variant=clay&rating=4');
  expect(await screen.findByRole('heading',{name:productCopy.en.reviewFormTitle})).toBeVisible();
  expect(await screen.findByRole('radio',{name:productCopy.en.reviewRating + ': 4 ' + productCopy.en.ratingOutOf})).toBeChecked();
  expect(screen.getByRole('combobox', {name:t.purchased})).toHaveValue('drift-clay');
  expect(document.title).toBe(productCopy.en.reviewFormTitle + ' · Published tray · Creastrix');
  expect(screen.getByRole('link',{name:productCopy.en.backToProduct})).toHaveAttribute('href','/products/drift?variant=clay');
});
it.each(['/products/loop','/products/loop/reviews','/products/loop/reviews/new','/products/loop/personalize','/preview/info/HELP'])(
  'does not advertise a missing page in the DOM or metadata on %s', async path => {
    open(path);
    expect(await screen.findByRole('heading',{name:productCopy.en.notFound})).toBeVisible();
    expect(document.title).toBe(productCopy.en.notFound + ' · Creastrix');
  });

const editUrl = '/products/drift/reviews/new?variant=clay&rating=4';
const t = reviewCopy.en;

it('restores a pending review after passive checks only after refreshing the purchase and never submits it', async () => {
  const {suspend, startTransition, resume, http} = open(editUrl);
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByRole('combobox', {name:t.purchased}), 'drift-linen');
  await user.click(screen.getByRole('radio', {name:'Rating: 2 out of 5'}));
  await user.type(screen.getByRole('textbox'), 'Still typing');
  suspend();
  expect(screen.queryByRole('textbox', {hidden:true})).toBeNull();
  for (let checks = 2; checks <= 3; checks++) {
    startTransition();
    expect(screen.queryByRole('textbox', {hidden:true})).toBeNull();
    resume();
    expect(await screen.findByRole('textbox')).toHaveValue('Still typing');
    expect(screen.getByRole('combobox', {name:t.purchased})).toHaveValue('drift-linen');
    expect(screen.getByRole('radio', {name:'Rating: 2 out of 5'})).toBeChecked();
    expect(http.mock.calls.filter(([url]) => url === '/api/account-cart/reviews/drift')).toHaveLength(checks);
  }
  expect(http.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('drops unfinished input after navigating back to the product without posting', async () => {
  open(editUrl);
  const user = userEvent.setup();
  await user.type(await screen.findByRole('textbox'), 'Unpublished');
  await user.click(screen.getByRole('link', {name:productCopy.en.backToProduct}));
  await user.click(await screen.findByRole('button', {name:'Rating: 3 out of 5'}));
  expect(await screen.findByRole('textbox')).toHaveValue('');
  expect(screen.getByRole('radio', {name:'Rating: 3 out of 5'})).toBeChecked();
});

it.each(['buyer','namespace','write context','denial','version','purchase'])(
  'does not restore a review draft after a change of %s', async change => {
    const {startTransition, resume} = open(editUrl);
    await userEvent.selectOptions(await screen.findByRole('combobox', {name:t.purchased}), 'drift-linen');
    await userEvent.type(screen.getByRole('textbox'), 'Private');
    startTransition();
    resume(change);
    expect(await screen.findByRole('textbox')).toHaveValue(change === 'version' ? 'Updated elsewhere' : '');
  });

it('keeps reviews public, but never opens the publishing form to a guest', async () => {
  const {http} = open(editUrl, {guest:true});
  expect(await screen.findByRole('link', {name:t.signIn})).toHaveAttribute('href','/login');
  expect(screen.queryByRole('form')).toBeNull();
  await userEvent.click(screen.getByRole('link', {name:t.all}));
  expect(await screen.findByText(productCopy.en.noReviews)).toBeVisible();
  expect(http).toHaveBeenCalledWith('/api/product-reviews/drift', expect.objectContaining({credentials:'omit'}));
  expect(http.mock.calls.some(([url]) => String(url).startsWith('/api/account-cart'))).toBe(false);
});

it('a verified account alone is not a fulfilled purchase', async () => {
  open(editUrl, {unfulfilled:true});
  expect(await screen.findByText(t.purchase)).toBeVisible();
  expect(screen.queryByRole('form')).toBeNull();
});

it('publishes the selected purchased SKU and revises the same vote, with no buyer ID or design in the payload', async () => {
  const {http, namespace, writeContext} = open(editUrl);
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByRole('combobox', {name:t.purchased}), 'drift-linen');
  await user.type(screen.getByRole('textbox'), '  Nice finish!  ');
  await user.dblClick(screen.getByRole('button', {name:productCopy.en.reviewSubmit}));
  // The pending form's textarea still contains the same text during navigation.
  expect(await screen.findByText('Nice finish!', {selector:'li p'})).toBeVisible();
  expect(screen.getByText('Thank you!')).toBeVisible();
  expect(screen.getByText(t.verified)).toBeVisible();
  expect(screen.getByText('linen')).toBeVisible();
  expect(screen.getByRole('heading', {name:'4 / 5 · Ratings: 1'})).toBeVisible();
  const writes = () => http.mock.calls.filter(([url]) => url === '/api/account-cart/reviews');
  expect(writes()).toHaveLength(1);
  const init = writes()[0][1]!;
  expect(init).toMatchObject({method:'POST', credentials:'same-origin', headers:{
    'X-CSRF-TOKEN':'csrf', 'X-Cart-Context':writeContext, 'X-Cart-Namespace':namespace,
  }});
  expect(JSON.parse(String(init.body))).toEqual({productId:'drift', sku:'drift-linen', version:'0', rating:4, text:'Nice finish!'});
  await user.click(await screen.findByRole('link', {name:t.edit}));
  expect(await screen.findByRole('textbox')).toHaveValue('Nice finish!');
  expect(screen.getByRole('combobox', {name:t.purchased})).toHaveValue('drift-linen');
  const update = screen.getByRole('button', {name:t.update});
  expect(update).toBeDisabled();
  await user.type(screen.getByRole('textbox'), '  ');
  expect(update).toBeDisabled();
  await user.clear(screen.getByRole('textbox'));
  expect(update).toBeEnabled();
  await user.click(screen.getByRole('radio', {name:'Rating: 5 out of 5'}));
  await user.selectOptions(screen.getByRole('combobox', {name:t.purchased}), 'drift-clay');
  await user.click(screen.getByRole('button', {name:t.update}));
  expect(await screen.findByRole('heading', {name:'5 / 5 · Ratings: 1'})).toBeVisible();
  expect(writes()).toHaveLength(2);
  expect(JSON.parse(String(writes()[1][1]?.body))).toEqual({productId:'drift', sku:'drift-clay', version:'1', rating:5, text:''});
});

it('never substitutes a current SKU for a withdrawn purchase and clears private inputs on transition', async () => {
  const {startTransition} = open(editUrl, {previous:{sku:'drift-retired', text:'Private draft', rating:3}});
  const select = await screen.findByRole('combobox', {name:t.purchased});
  expect(select).toHaveValue('');
  expect(screen.getByRole('button', {name:t.update})).toBeDisabled();
  expect(screen.getByRole('textbox').closest('[data-private-account]')).not.toBeNull();
  startTransition();
  expect(screen.queryByRole('textbox', {hidden:true})).toBeNull();
});

it.each([[409,t.conflict], [422,t.rejected], [503,t.unknown]] as const)(
  'rechecks the current version after %s without silently resubmitting', async (reject, message) => {
    const {http} = open(editUrl, {reject});
    await userEvent.click(await screen.findByRole('button', {name:productCopy.en.reviewSubmit}));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('button', {name:productCopy.en.reviewSubmit})).toBeDisabled();
    await userEvent.click(screen.getByRole('button', {name:t.reload}));
    expect(await screen.findByRole('textbox')).toBeVisible();
    expect(http.mock.calls.filter(([url]) => url === '/api/account-cart/reviews/drift')).toHaveLength(2);
    expect(http.mock.calls.filter(([,init]) => init?.method === 'POST')).toHaveLength(1);
  });
