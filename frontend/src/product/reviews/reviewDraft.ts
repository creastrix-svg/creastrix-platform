import type {Owner} from '../../authBoundary';
import type {AuthenticationState} from '../../store';
import type {Binding} from '../cart/localCartCommands';
import {reviewLimit, type BuyerReview} from './reviewApi';

export type ReviewFields = {sku: string; rating: number | null; text: string};
type Draft = {
  document: string; revision: string; binding: Binding; productId: string; version: string;
  fields: ReviewFields;
};

/** One unfinished review per document. A passive focus check retires the old
 * reader, but the next reader may recover the input after checking the buyer,
 * binding and purchase again. Never retain a POST, a CSRF token or a callback. */
export function createReviewDraft() {
  let draft: Draft | undefined;
  function clear() { draft = undefined; }
  function observe({owner, phase, notice, user}: AuthenticationState) {
    if (!draft) return;
    if (!owner || owner.document !== draft.document || owner.revision !== draft.revision) return clear();
    if (phase === 'CHECKING' || (phase === 'RECOVERY_REQUIRED' && notice === 'SUSPENDED')) return;
    if (phase !== 'AUTHENTICATED' || user?.id !== draft.binding.ownerId) clear();
  }
  function bind(owner: Owner, owns: () => boolean) {
    return {
      remember(binding: Binding, productId: string, version: string, fields: ReviewFields) {
        if (!owns()) return;
        if (Array.from(fields.text).length > reviewLimit) return clear();
        draft = {document: owner.document, revision: owner.revision, binding, productId, version, fields};
      },
      restore(binding: Binding, productId: string, snapshot: BuyerReview) {
        if (!owns() || !draft) return;
        if (draft.binding.ownerId !== binding.ownerId || draft.binding.namespace !== binding.namespace ||
            draft.binding.writeContext !== binding.writeContext || draft.productId !== productId ||
            draft.version !== snapshot.version || !snapshot.eligibleSkus.length ||
            (draft.fields.sku && !snapshot.eligibleSkus.includes(draft.fields.sku))) {
          clear();
          return;
        }
        return draft.fields;
      },
      discard() { if (owns()) clear(); },
    };
  }
  window.addEventListener('pagehide', clear);
  return {observe, bind, dispose() { clear(); window.removeEventListener('pagehide', clear); }};
}

export type ReviewDraft = ReturnType<ReturnType<typeof createReviewDraft>['bind']>;
