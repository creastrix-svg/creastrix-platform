import {useContext, useEffect, useState} from 'react';
import {Link} from 'react-router';
import {AccountPurchaseContext} from '../cart/accountPurchaseContext';
import type {AccountCartAdmission} from '../cart/accountCartAdmission';
import {CartSignInAgain} from '../cart/CartAccessAction';
import type {Binding} from '../cart/localCartCommands';
import {useAccountCartAccess} from '../cart/useAccountCartAccess';
import type {CatalogProduct, CatalogVariant} from '../catalog/localCatalog';
import {thumbnailFor} from '../catalog/photoRenditions';
import {updateProductRating} from '../catalog/productRatings';
import {productCopy} from '../copy';
import {Icon, Spinner} from '../Icon';
import {useProductLocale} from '../useProductLocale';
import {BuyerReviewForm} from './BuyerReviewForm';
import {ProductBack} from './ProductBack';
import {RatingStars} from './RatingStars';
import {sharedRatingText} from './ratingText';
import {buyerReview, readReviewFeed, type BuyerReview, type PublishedReview, type ReviewFeed} from './reviewApi';
import {reviewCopy} from './reviewCopy';
import type {ReviewFields} from './reviewDraft';
import './sharedReviews.css';

type Page = {
  offer: CatalogProduct; selected?: CatalogVariant; initialRating: number | null;
  links: {product: string; list: string; form: string}; write: boolean;
};

function PublishedRow({item, variant}: {item: PublishedReview; variant?: CatalogVariant}) {
  const locale = useProductLocale(), t = reviewCopy[locale];
  return <li>
    <div className="review-row-heading">
      <RatingStars score={item.rating}/><span className="product-sr-only">{item.rating} {productCopy[locale].ratingOutOf}</span>
      <span className="review-verified"><Icon name="check"/>{t.verified}</span>
      <time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleDateString(locale, {dateStyle:'medium'})}</time>
    </div>
    <small>{variant?.name[locale] ?? t.retired}</small>
    {item.text && <p className="review-message" dir="auto">{item.text}</p>}
    {item.reply && <div className="review-reply"><strong>{t.reply}</strong><p dir="auto">{item.reply}</p></div>}
  </li>;
}

function ReviewStatus({retry}: {retry?: () => void}) {
  const t = reviewCopy[useProductLocale()];
  return retry ? <div role="alert">{t.failed} <button type="button" className="product-text-button" onClick={retry}>{t.retry}</button></div>
    : <p className="review-loading" role="status"><Spinner/>{t.loading}</p>;
}

type AccessProps = Page & {admission: AccountCartAdmission; binding: Binding; reload: () => void};

function Eligibility({offer, admission, binding, reload, links, write, selected, initialRating}: AccessProps) {
  const locale = useProductLocale(), t = reviewCopy[locale];
  const [snapshot, setSnapshot] = useState<(BuyerReview & {draft?: ReviewFields}) | 'reauth' | 'failed'>();
  useEffect(() => {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && admission.access.ownsDisplay();
    void buyerReview(admission, offer.id, controller.signal).then(result => {
      if (!current()) return;
      if (typeof result === 'string') {
        admission.reviewDraft?.discard();
        return setSnapshot(result === 'reauth' ? result : 'failed');
      }
      const draft = write && admission.reviewDraft?.restore(binding, offer.id, result);
      if (!write || (draft && draft.sku && !offer.variants.some(v => v.sku === draft.sku))) {
        admission.reviewDraft?.discard();
        return setSnapshot(result);
      }
      setSnapshot(draft ? {...result, draft} : result);
    }).catch(() => {
      if (!current()) return;
      admission.reviewDraft?.discard();
      setSnapshot('failed');
    });
    return () => controller.abort();
  }, [admission, binding, offer, write]);
  if (!snapshot) return <ReviewStatus/>;
  if (snapshot === 'reauth') return <CartSignInAgain admission={admission}/>;
  if (snapshot === 'failed') return <ReviewStatus retry={reload}/>;
  const variants = offer.variants.filter(v => snapshot.eligibleSkus.includes(v.sku));
  if (!variants.length) return <p>{snapshot.eligibleSkus.length ? t.retired : t.purchase}</p>;
  if (!write) return <Link className="product-primary" to={links.form}>
    {snapshot.review ? t.edit : productCopy[locale].writeReview}<Icon name="arrow"/>
  </Link>;
  return <BuyerReviewForm key={snapshot.version} admission={admission} binding={binding} snapshot={snapshot} draft={snapshot.draft} variants={variants}
    selected={selected} offer={offer} initialRating={initialRating} list={links.list} reload={reload}/>;
}

function ReviewAction(props: Page) {
  const t = reviewCopy[useProductLocale()], admission = useContext(AccountPurchaseContext);
  const {state, retry, retryRead} = useAccountCartAccess(admission?.access ?? null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (state.phase === 'blocked' || state.phase === 'reauth-required' ||
        (state.phase === 'ready' && !state.binding)) admission?.reviewDraft?.discard();
  }, [admission, state]);
  if (!admission) return <div className="review-invite"><p>{t.purchase}</p>
    <Link className="product-primary" to="/login">{t.signIn}<Icon name="arrow"/></Link></div>;
  // Every admission needs fresh eligibility before it may render a draft.
  const binding = state.phase === 'ready' ? state.binding : undefined;
  return <div data-private-account>
    {binding?.ownerId === admission.userId
      ? <Eligibility key={JSON.stringify([admission.owner, admission.userId, binding.namespace, binding.writeContext, attempt])}
          {...props} initialRating={attempt ? null : props.initialRating} admission={admission} binding={binding}
          reload={() => setAttempt(n => n + 1)}/>
      : state.phase === 'opening' || state.phase === 'recovering' ? <ReviewStatus/>
      : state.phase === 'read-unavailable' || state.phase === 'unavailable'
        ? <ReviewStatus retry={state.phase === 'unavailable' ? retry : retryRead}/>
        : <CartSignInAgain admission={admission}/>}
  </div>;
}

function PublicReviews(props: Page & {retry: () => void}) {
  const {offer, selected, retry} = props;
  const locale = useProductLocale(), photo = (selected ?? offer.variants[0])?.photos[0];
  const [feed, setFeed] = useState<ReviewFeed | null>();
  useEffect(() => {
    const controller = new AbortController();
    void readReviewFeed(offer.id, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      updateProductRating(offer.id, {count: data.count, average: data.average});
      setFeed(data);
    }).catch(() => { if (!controller.signal.aborted) setFeed(null); });
    return () => controller.abort();
  }, [offer.id]);
  return <div className="review-columns">
    <div className="review-card review-overview">
      <div className="review-product">
        {photo && <img src={thumbnailFor(photo)} width="72" height="72" alt=""/>}
        <div><strong>{offer.name}</strong>{feed?.average && <RatingStars score={feed.average}/>}</div>
      </div>
      {feed && feed.count > 0 && <h2>{sharedRatingText(feed, locale)}</h2>}
      <ReviewAction {...props}/>
    </div>
    {!feed ? <ReviewStatus retry={feed === null ? retry : undefined}/>
      : !feed.count ? <h2 className="review-empty">{sharedRatingText(feed, locale)}</h2>
      : <ol className="review-feed">{feed.reviews.map((item, index) =>
          <PublishedRow key={index} item={item} variant={offer.variants.find(v => v.sku === item.sku)}/>)}</ol>}
  </div>;
}

export default function SharedProductReviews(props: Page) {
  const locale = useProductLocale(), t = productCopy[locale];
  const [attempt, setAttempt] = useState(0);
  return <div className="product-preview-page shared-reviews">
    <div className="review-navigation"><ProductBack to={props.links.product}/>
      {props.write && <Link to={props.links.list}>{reviewCopy[locale].all}</Link>}
    </div>
    <h1>{props.write ? t.reviewFormTitle : t.reviews.replace('{product}', props.offer.name)}</h1>
    {props.write ? <ReviewAction {...props}/> : <PublicReviews key={attempt} {...props} retry={() => setAttempt(n => n + 1)}/>}
  </div>;
}
