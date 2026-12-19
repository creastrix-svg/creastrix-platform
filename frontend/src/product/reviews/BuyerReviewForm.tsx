import {useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent} from 'react';
import {useNavigate} from 'react-router';
import type {AccountCartAdmission} from '../cart/accountCartAdmission';
import {CartSignInAgain} from '../cart/CartAccessAction';
import type {Binding} from '../cart/localCartCommands';
import type {CatalogProduct, CatalogVariant} from '../catalog/localCatalog';
import {thumbnailFor} from '../catalog/photoRenditions';
import {refreshProductRatings} from '../catalog/productRatings';
import {productCopy} from '../copy';
import {Icon, Spinner} from '../Icon';
import {useProductLocale} from '../useProductLocale';
import {buyerReview, reviewLimit, type BuyerReview} from './reviewApi';
import {reviewCopy} from './reviewCopy';
import type {ReviewFields} from './reviewDraft';

type Props = {
  admission: AccountCartAdmission; binding: Binding; offer: CatalogProduct; selected?: CatalogVariant;
  snapshot: BuyerReview; variants: CatalogVariant[]; initialRating: number | null;
  list: string; reload: () => void; draft?: ReviewFields;
};

function StarPicker({rating, choose}: {rating: number | null; choose: (value: number) => void}) {
  const name = useId(), t = productCopy[useProductLocale()];
  const [hover, setHover] = useState<number | null>(null);
  return <fieldset className="review-stars">
    <legend>{t.reviewRating}</legend>
    <div onPointerLeave={() => setHover(null)}>
      {[1,2,3,4,5].map(n => <label key={n} data-active={n <= (hover ?? rating ?? 0)}
        onPointerEnter={event => { if (event.pointerType === 'mouse') setHover(n); }}>
        <input type="radio" name={name} value={n} checked={n === rating} required
          aria-label={t.reviewRating + ': ' + n + ' ' + t.ratingOutOf} onChange={() => choose(n)}/>
        <Icon name="star"/>
      </label>)}
    </div>
    <small>{rating ? rating + ' ' + t.ratingOutOf : t.reviewChoose}</small>
  </fieldset>;
}

export function BuyerReviewForm({admission, binding, offer, selected, snapshot, variants, initialRating, list, reload, draft}: Props) {
  const locale = useProductLocale(), t = productCopy[locale], copy = reviewCopy[locale];
  const navigate = useNavigate(), textId = useId(), previous = snapshot.review;
  // A URL expresses a preference, not proof of purchase. An edit keeps the
  // original variant until the buyer explicitly picks another eligible one.
  const [fields, setFields] = useState<ReviewFields>(() => draft ?? {
    rating: initialRating ?? previous?.rating ?? null,
    text: previous?.text ?? '',
    sku: previous?.sku ?? variants.find(v => v.sku === selected?.sku)?.sku ?? (variants.length === 1 ? variants[0].sku : ''),
  });
  const {sku, rating, text} = fields;
  const variant = variants.find(v => v.sku === sku), photo = variant?.photos[0];
  const length = Array.from(text).length;
  const [phase, setPhase] = useState<'idle' | 'saving' | 'reauth' | 'conflict' | 'rejected' | 'unknown'>('idle');
  const unchanged = previous?.sku === sku && previous.rating === rating && previous.text === text.trim();
  const disabled = phase !== 'idle' || !rating || !variant || length > reviewLimit || unchanged;
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), [admission]);

  useLayoutEffect(() => {
    if (phase !== 'idle' || !admission.access.ownsDisplay()) return;
    admission.reviewDraft?.remember(binding, offer.id, snapshot.version, fields);
    // Normal navigation discards the form. Passive verification has already
    // retired the reader; its cleanup must not erase the next reader's draft.
    return () => {
      if (admission.access.ownsDisplay()) admission.reviewDraft?.discard();
    };
  }, [admission, binding, offer.id, snapshot.version, fields, phase]);

  function change(patch: Partial<ReviewFields>) {
    if (phase !== 'idle' || !admission.access.ownsDisplay()) return;
    setFields(current => ({...current, ...patch}));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled || flight.current || !admission.access.ownsDisplay()) return;
    // Never revive an in-flight write as an unsubmitted review on focus.
    admission.reviewDraft?.discard();
    const controller = new AbortController();
    flight.current = controller;
    setPhase('saving');
    const current = () => !controller.signal.aborted && admission.access.ownsDisplay();
    try {
      const result = await buyerReview(admission, offer.id, controller.signal,
        {binding, version: snapshot.version, sku, rating, text: text.trim()});
      if (!current()) return;
      if (typeof result === 'string') {
        setPhase(result === 'invalid' ? 'rejected' : result);
        return;
      }
      void refreshProductRatings().catch(() => { /* The destination also reads the published snapshot. */ });
      navigate(list, {replace: true});
    } catch {
      if (current()) setPhase('unknown');
    }
  }

  if (phase === 'reauth') return <CartSignInAgain admission={admission}/>;
  const saving = phase === 'saving';
  return <form className="review-columns" aria-label={previous ? copy.edit : t.reviewFormTitle} onSubmit={submit}>
    <div className="review-card review-overview">
      <div className="review-product">
        {photo && <img src={thumbnailFor(photo)} width="72" height="72" alt=""/>}
        <div><strong>{offer.name}</strong><span className="review-verified"><Icon name="check"/>{copy.verified}</span></div>
      </div>
      <label>{copy.purchased}
        {variants.length === 1 && variant ? <strong>{variant.name[locale]}</strong> :
          <select required disabled={phase !== 'idle'} value={variant ? sku : ''} onChange={e => change({sku:e.target.value})}>
            <option value="" disabled>{copy.choose}</option>
            {variants.map(v => <option key={v.sku} value={v.sku}>{v.name[locale]}</option>)}
          </select>}
      </label>
      {previous && <p>{!variants.some(v => v.sku === previous.sku) && copy.retired + '. '}{copy.editNote}</p>}
    </div>
    <fieldset className="review-fields" disabled={phase !== 'idle'} aria-busy={saving}>
      <StarPicker rating={rating} choose={value => change({rating:value})}/>
      <div className="review-field">
        <label htmlFor={textId}>{t.reviewText} <span>({copy.optional})</span></label>
        <textarea id={textId} rows={5} value={text} placeholder={copy.prompt} autoComplete="off"
          aria-invalid={length > reviewLimit} aria-describedby={textId + '-hint'} onChange={e => change({text:e.target.value})}/>
        <div id={textId + '-hint'}><span>{copy.privacy}</span><span>{length} / {reviewLimit}</span></div>
      </div>
      <button type="submit" className="product-primary" disabled={disabled}>
        {saving && <Spinner/>}{previous ? copy.update : t.reviewSubmit}
      </button>
    </fieldset>
    {phase !== 'idle' && !saving && <div role="alert" className="review-conflict">{copy[phase]}{' '}
      <button className="product-text-button" type="button" onClick={reload}>{copy.reload}</button>
    </div>}
  </form>;
}
