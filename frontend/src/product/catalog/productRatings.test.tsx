import {act, render, screen} from '@testing-library/react';
import {expect, it, vi} from 'vitest';
import {RatingBadge} from '../reviews/RatingBadge';
import {sharedRatingText} from '../reviews/ratingText';
import {LiveRatings, refreshProductRatings, updateProductRating, useProductRating} from './productRatings';

vi.mock('./permanentCatalog', () => ({sharedCatalogMode: true}));
vi.mock('./localCatalog', () => ({
  entryForPath: (path: string) => ({id: path.split('?')[0] === '/products/test' ? 'stable-card' : 'other'}),
  ratingForPath: () => { throw Error('A shared storefront must not use a sample rating'); },
  isCatalogKey: (id: unknown) => typeof id === 'string' && /^[a-z-]+$/.test(id),
}));

function ProductLink() {
  return <a>{sharedRatingText(useProductRating('/products/test?variant=blue'), 'ru')}</a>;
}

it('keeps a neutral link before the first successful read, and a single score for all variants', async () => {
  const http = vi.spyOn(window, 'fetch').mockResolvedValueOnce(Response.json({}, {status: 503}));
  render(<LiveRatings value><ProductLink/><RatingBadge href="/products/test?variant=green" locale="ru"/></LiveRatings>);
  await expect(refreshProductRatings()).rejects.toThrow('RATINGS_UNAVAILABLE');
  expect(screen.getByText('Отзывы')).toBeVisible();
  expect(screen.queryByText(/★/)).toBeNull();
  http.mockResolvedValueOnce(Response.json({ratings: []}));
  await act(refreshProductRatings);
  expect(screen.getByText('Пока нет отзывов')).toBeVisible();
  expect(screen.queryByText(/★/)).toBeNull();
  act(() => updateProductRating('stable-card', {count: 2, average: 4.5}));
  expect(screen.getByText('★ 4,5 (2)')).toBeVisible();
  expect(screen.getAllByText('4,5 / 5 · Оценок: 2')).toHaveLength(2);
  expect(http).toHaveBeenCalledWith('/api/product-ratings', expect.objectContaining({credentials: 'omit', cache: 'no-store'}));
});

it('shares an initial batch and ignores an older score for a just-edited product, not for other products', async () => {
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  const http = vi.spyOn(window,'fetch').mockReturnValueOnce(pending);
  const initial = refreshProductRatings();
  expect(refreshProductRatings()).toBe(initial);
  updateProductRating('stable-card', {count: 1, average: 5});
  resolve(Response.json({ratings: [
    {productId: 'stable-card', count: 1, average: 3}, {productId: 'other', count: 1, average: 4},
  ]}));
  await initial;
  expect(http).toHaveBeenCalledTimes(1);
  render(<><RatingBadge href="/products/test" locale="en"/><RatingBadge href="/collections/objects/mug" locale="en"/></>);
  expect(screen.getByText('★ 5 (1)')).toBeVisible();
  expect(screen.getByText('★ 4 (1)')).toBeVisible();
});

it.each([
  [{productId: 'other', count: 2, average: null}],
  [{productId: 'other', count: 0, average: 0}],
  [{productId: 'other', count: 2, average: 4.55}],
  [{productId: 'other', count: 1, average: 5}, {productId: 'other', count: 1, average: 1}],
].map(ratings => ({ratings})))('never partially publishes a malformed batch: $ratings', async body => {
  updateProductRating('stable-card', {count: 3, average: 3.7});
  vi.spyOn(window, 'fetch').mockResolvedValueOnce(Response.json(body));
  await expect(refreshProductRatings()).rejects.toThrow();
  render(<RatingBadge href="/products/test" locale="en"/>);
  expect(screen.getByText('★ 3.7 (3)')).toBeVisible();
});
