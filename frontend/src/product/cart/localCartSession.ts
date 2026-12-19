import type { Authentication } from '../../authentication';
import { sameOwner } from '../../authBoundary';
import type { AppStore } from '../../store';
import { bindAccountCartReader, type AccountCartAdmission } from './accountCartAdmission';
import { accountCartHttp } from './accountCartHttp';
import { guestCartTransfer, type TransferPhase } from './guestCartTransfer';
import { sealGuestCart } from './guestCartBatch';
import { createDirectCartAdditions, type DirectCartAdditions } from './directCartAdditions';
import {localCartCommands} from './localCartCommands';
import {sharedCatalogMode} from '../catalog/permanentCatalog';
import {createStudioChooserContinuity} from '../studio/session/studioChooserContinuity';
import {createAccountQuantityDrafts} from './accountQuantityDrafts';
import {createReviewDraft} from '../reviews/reviewDraft';

/** One reader per verified document admission, not per React render or route. */
export function createLocalCartSession(store: AppStore, auth: Pick<Authentication,'isCurrentOwner'>, fetcher: typeof fetch) {
  let active: AccountCartAdmission | null = null;
  const chooser=createStudioChooserContinuity(()=>store.getState().authentication,auth.isCurrentOwner);
  const quantities=createAccountQuantityDrafts();
  const reviews = sharedCatalogMode ? createReviewDraft() : undefined;
  let transfer: ReturnType<typeof guestCartTransfer>|null = null;
  let direct:DirectCartAdditions|null=null;
  let state:TransferPhase = 'idle';
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const synchronize = () => {
    const now = store.getState().authentication;
    quantities.observe(now);
    reviews?.observe(now);
    chooser.transition(now,active);
    if (active && now.phase === 'AUTHENTICATED' && sameOwner(now.owner, active.owner) && now.user?.id === active.userId) return;
    const previous = active;
    active = null;
    transfer?.dispose(); transfer = null; state = 'idle';
    direct?.dispose(); direct=null;
    previous?.dispose();
    if (now.phase === 'AUTHENTICATED' && now.owner && now.user) {
      const owner = now.owner, ownerId = now.user.id;
      const guard = {ownerId, owns:() => {
        const live = store.getState().authentication;
        return live.phase === 'AUTHENTICATED' && live.user?.id === ownerId && sameOwner(live.owner,owner) && auth.isCurrentOwner(owner);
      }};
      try {
        const http = accountCartHttp(fetcher,guard);
        const edit=sharedCatalogMode?localCartCommands(fetcher,guard).editLine:undefined;
        const quantityDraft=quantities.bind(owner,guard.owns);
        const reviewDraft = reviews?.bind(owner, guard.owns);
        const refresh=(creditedSku?:string)=>{
          if (!guard.owns()) return;
          if(creditedSku)quantityDraft.set(creditedSku,1);
          // A pre-import GET may still be in flight. Retire its entire handle;
          // no old result can replace the post-receipt current-cart read.
          active?.dispose(); active = bindAccountCartReader(store,http,auth,direct??undefined,edit,quantityDraft,reviewDraft); notify();
        };
        direct=createDirectCartAdditions(fetcher,guard,refresh);
        const task = guestCartTransfer(fetcher,guard,next => { state = next; notify(); },refresh);
        const transport = {
          ...http,
          async read(signal: AbortSignal, expectedTicket?: string) {
            if (signal.aborted || !guard.owns()) return {kind:'denied' as const};
            const shared=expectedTicket===undefined ? task.openingRead() : undefined;
            const result=await (shared??http.read(signal,expectedTicket));
            return !signal.aborted && guard.owns() ? result : {kind:'denied' as const};
          },
        };
        active = bindAccountCartReader(store, transport, auth, direct,edit,quantityDraft,reviewDraft);
        transfer = task;
        void task.run();
      }
      catch (error) {
        // A peer may have advanced the shared marker before its storage event.
        // The auth boundary has already invalidated that admission; no guest fallback.
        if (!(error instanceof Error && error.message === 'CART_ADMISSION_REQUIRED')) throw error;
      }
    }
    if (active !== previous) notify();
  };
  const unsubscribe = store.subscribe(synchronize);
  synchronize();
  return {
    studioChooser:chooser,
    sealBeforeLogin:sealGuestCart,
    getSnapshot: () => active,
    getTransferSnapshot:() => state,
    retryTransfer:() => { if (state === 'pending' || state === 'binding') void transfer?.run(); },
    subscribe(notify: () => void) { listeners.add(notify); return () => { listeners.delete(notify); }; },
    dispose() { reviews?.dispose();quantities.clear();chooser.dispose();unsubscribe(); transfer?.dispose(); direct?.dispose(); active?.dispose(); active = null; listeners.clear(); },
  };
}
export type LocalCartSession = ReturnType<typeof createLocalCartSession>;
