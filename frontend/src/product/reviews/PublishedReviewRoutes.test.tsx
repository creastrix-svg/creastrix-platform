import {render, screen} from '@testing-library/react';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router';
import {beforeAll, expect, it, vi} from 'vitest';
import {createAppStore} from '../../store';
import App from '../../App';
import {loadLocalCatalog} from '../catalog/localCatalog';
import {productCopy} from '../copy';

vi.hoisted(() => vi.stubEnv('MODE', 'shared-cart-local'));
// Guest IndexedDB availability is tested by PersistentStudio; this route
// suite starts with a usable storefront and a published catalog snapshot.
vi.mock('../studio/session/PersistentStudio', () => ({default: ({children}: React.PropsWithChildren) => children}));
const text = (s: string) => Object.fromEntries(['en','de','es','fr','it','pl','ru'].map(locale => [locale,s]));
const href = '/collections/objects/tide', name = 'Porcelain espresso set';
beforeAll(async () => {
  // App lazy-loads this chunk. Keep module compilation outside DOM query timeouts.
  await import('../ProductExperience');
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

function open(path: string) {
  return render(<Provider store={createAppStore('en')}><MemoryRouter initialEntries={[path]}><App/></MemoryRouter></Provider>);
}

it.each([href + '/reviews', href.toUpperCase() + '/REVIEWS/'])('uses the published name and selected variant at %s', async path => {
  open(path + '?variant=clay');
  expect(await screen.findByRole('heading',{name:productCopy.en.reviews.replace('{product}',name)})).toBeVisible();
  expect(screen.getByRole('link',{name:productCopy.en.writeReview})).toHaveAttribute('href',href+'/reviews/new?variant=clay');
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
  expect(screen.getByRole('radio',{name:productCopy.en.reviewRating + ': 4 ' + productCopy.en.ratingOutOf})).toBeChecked();
  expect(document.title).toBe(productCopy.en.reviewFormTitle + ' · Published tray · Creastrix');
  expect(screen.getByRole('link',{name:productCopy.en.backToProduct})).toHaveAttribute('href','/products/drift?variant=clay');
});
it.each(['/products/loop','/products/loop/reviews','/products/loop/reviews/new','/products/loop/personalize','/preview/info/HELP'])(
  'does not advertise a missing page in the DOM or metadata on %s', async path => {
    open(path);
    expect(await screen.findByRole('heading',{name:productCopy.en.notFound})).toBeVisible();
    expect(document.title).toBe(productCopy.en.notFound + ' · Creastrix');
  });
