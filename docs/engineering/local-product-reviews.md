# Product reviews in the shared local storefront

A signed-in buyer can rate a product after receiving it. In this **local**
exercise, a paid, `FULFILLED` order item in the account database stands for
receipt. The [fixture](../../backend/src/test/resources/account-cart-local/review-orders.sql)
supplies those facts, not votes. Checkout, cart contents and saved products
cannot establish eligibility. This is not a production order model.

## What counts

- One vote per buyer and product, across purchases and colours. Choose a
  purchased variant, award 1–5 whole stars and optionally add up to 2,000
  Unicode code points. A new purchase allows an edit, not a second vote.
- A published review shows the variant, rating, date, optional text and any
  reply to its current version. It omits buyer, order and design identifiers.
  A score without text counts. Seller and designer ratings are separate concerns.
- The displayed average is the arithmetic mean of **all** published scores,
  rounded to one decimal place. The latest 100 entries are displayed. Zero
  votes means no average. A hidden vote contributes neither stars nor count.
- The shared storefront gets public totals from `GET /api/product-ratings`
  and each feed from `GET /api/product-reviews/{productId}`. Standalone
  catalog examples never enter this calculation.
- The private editor uses `GET /api/account-cart/reviews/{productId}` and
  `POST /api/account-cart/reviews`. The current local buyer session determines
  ownership. The server verifies the purchase and current write binding.
  Version zero creates a review; edits require the saved version. After a
  conflict or uncertain result, reload the saved review before submitting again.
  Saving unchanged content does not refresh its date or retire a seller reply.
- While switching tabs, the unfinished form stays in memory only. Restore
  requires the same document, session, buyer, product and review version, with
  the selected variant still eligible. Leaving the form, reloading the document
  or switching accounts discards the draft. No draft is published automatically.

## Try it with two synthetic buyers

Follow the [shared setup](account-cart-local-run.md#use-the-same-catalog-as-the-storefront)
on a fresh local account database. Run `server-shared-two-buyers` **instead
of** `server-shared`. After migrations and the usual `seed`, run from the
repository root:

```sh
bash backend/tools/account-cart-local.sh seed-two-buyers
bash backend/tools/account-cart-local.sh seed-reviews
```

Start the shared frontend as in the runbook. In a separate test profile:

1. Sign in as A. On Loop, rate Cobalt 4, then edit to Coral 5. Even with
   two Cobalt purchases, expect **one** rating of 5. A's Tide is still in
   fulfilment and Drift was cancelled. Neither qualifies.
2. Sign out. Run `bash backend/tools/account-cart-local.sh next-buyer-b`
   immediately before the next test login. B can rate Loop in Chalk and
   Tide, but cannot edit A's rating. Give Loop 4. Expect **two** ratings
   averaging **4.5**, including after refresh or logout.
3. Rerunning `seed-reviews` preserves reviews and does not add more orders.

## Reply as the local seller

The local catalog has one seller. A trusted operator with local database
access can run `bash backend/tools/account-cart-local.sh list-reviews`, then
`bash backend/tools/account-cart-local.sh reply-review UUID VERSION` using
the review and version from that list. Type one nonblank line and press
Enter. Reload the product's reviews to see the reply.

The command allows one reply per published version. It cannot change a
rating, hide a review or delete it. A buyer edit retires the previous
reply from display. A seller portal with per-seller authorisation and
integration with real order fulfilment remain separate work.
