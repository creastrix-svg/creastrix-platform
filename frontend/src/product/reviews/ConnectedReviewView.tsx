import { useLocation, useSearchParams } from 'react-router';
import { connectedOffer, connectedProduct, entryForPath } from '../catalog/localCatalog';
import { sharedCatalogMode } from '../catalog/permanentCatalog';
import { NotFoundView } from '../NotFoundView';
import { ReviewSummary } from './ReviewsView';
import { ReviewForm } from './ReviewFormView';
import { catalogReviewRoute } from '../routes';
import { reviewLinks } from './reviewNavigation';
import SharedProductReviews from './SharedProductReviews';

export default function ConnectedReviewView({write = false}: {write?: boolean}) {
  const {pathname} = useLocation(), [params] = useSearchParams();
  const route = catalogReviewRoute(pathname);
  const entry = route && entryForPath(route.href);
  const offer = entry && connectedOffer(entry.id);
  if (!offer || !entry || entry.kind !== 'offer') return <NotFoundView/>;
  const requested = params.getAll('variant'), variant = requested.length === 1 && offer.variants.find(v => v.id === requested[0]);
  const query = variant ? '?variant=' + encodeURIComponent(variant.id) : '';
  const links = {product: entry.href + query, form: entry.href + '/reviews/new' + query};
  const scores = params.getAll('rating'), initial = scores.length === 1 && /^[1-5]$/.test(scores[0]) ? Number(scores[0]) : null;
  if (sharedCatalogMode) {
    // Only the specialised product card understands the legacy cart-line key.
    const navigation = entry.id === 'loop' && connectedProduct('loop')?.personalizable
      ? reviewLinks('loop', params) : {...links, list: entry.href + '/reviews' + query};
    return <SharedProductReviews key={navigation.product + ':' + write + ':' + initial} write={write}
      offer={offer} links={navigation} initialRating={initial} selected={variant || undefined}/>;
  }
  return write ? <ReviewForm key={links.product + ':' + initial} initialRating={initial} productHref={links.product}/>
    : <ReviewSummary links={links} name={entry.name}/>;
}
