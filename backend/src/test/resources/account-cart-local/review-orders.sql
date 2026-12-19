-- Local-only purchase evidence. No cart line becomes an order; no test votes
-- are inserted. Repeating this command must preserve actual buyer edits.
BEGIN;
DO $guard$
BEGIN
    IF current_database() <> 'creastrix_account_cart_local' OR current_user <> 'account_cart_local_app'
       OR NOT EXISTS (SELECT FROM account_cart_fixture.two_buyers WHERE singleton) THEN
        RAISE EXCEPTION 'Requires the dedicated two-buyer synthetic fixture';
    END IF;
END $guard$;
INSERT INTO account_cart.review_order_item (id, owner_id, product_id, sku, paid, status)
SELECT ('b1100000-0000-4000-8000-00000000000' || n)::uuid,
       ('10000000-0000-4000-8000-00000000000' || buyer)::uuid, product_id, sku, paid, status
FROM (VALUES
    (1, 1, 'loop',  'cobalt',         true,  'FULFILLED'),
    (2, 1, 'loop',  'cobalt',         true,  'FULFILLED'),
    (3, 1, 'loop',  'coral',          true,  'FULFILLED'),
    (4, 1, 'loop',  'cobalt-chalk',   false, 'CONFIRMED'),
    (5, 1, 'tide',  'tide-cobalt',    true,  'IN_FULFILLMENT'),
    (6, 1, 'drift', 'drift-standard', true,  'CANCELLED'),
    (7, 3, 'loop',  'chalk',          true,  'FULFILLED'),
    (8, 3, 'tide',  'tide-cobalt',    true,  'FULFILLED')
) AS orders(n, buyer, product_id, sku, paid, status)
ON CONFLICT (id) DO NOTHING;
COMMIT;
