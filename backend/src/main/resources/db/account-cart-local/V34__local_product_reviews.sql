-- Synthetic order-item evidence only: neither the cart nor a browser is a source
-- of purchases. The local operator provisions these snapshots separately.
CREATE TABLE account_cart.review_order_item (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES public.users,
    product_id text NOT NULL CHECK (length(product_id) BETWEEN 1 AND 200 AND product_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    sku text NOT NULL CHECK (length(sku) BETWEEN 1 AND 200 AND sku ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    paid boolean NOT NULL,
    status text NOT NULL CHECK (status IN ('CONFIRMED', 'IN_FULFILLMENT', 'FULFILLED', 'CANCELLED')),
    eligible boolean GENERATED ALWAYS AS (paid AND status = 'FULFILLED') STORED,
    UNIQUE (owner_id, product_id, eligible, sku, id)
);

-- A product here is one shared-catalog card, not a stock configuration,
-- a designer or a seller. Repeated purchases give the buyer more choices
-- of variant to describe, never more votes. A composite FK also enforces
-- eligibility if a fixture and a submitted review race.
CREATE TABLE account_cart.product_review (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL,
    product_id text NOT NULL,
    sku text NOT NULL,
    order_item_id uuid NOT NULL,
    eligible boolean NOT NULL DEFAULT true CHECK (eligible),
    FOREIGN KEY (owner_id, product_id, eligible, sku, order_item_id)
        REFERENCES account_cart.review_order_item (owner_id, product_id, eligible, sku, id),
    UNIQUE (owner_id, product_id),
    rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body text NOT NULL CHECK (length(body) <= 2000),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    published boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX published_reviews_by_product
    ON account_cart.product_review (product_id, updated_at DESC, id) INCLUDE (rating) WHERE published;
CREATE TRIGGER keep_product_review BEFORE DELETE ON account_cart.product_review
    FOR EACH ROW EXECUTE FUNCTION account_cart.immutable_version();
CREATE TRIGGER keep_product_reviews BEFORE TRUNCATE ON account_cart.product_review
    FOR EACH STATEMENT EXECUTE FUNCTION account_cart.immutable_version();

-- The single local seller answers exactly the published version they read.
-- A buyer edit makes a new version, so the former reply is never shown under
-- different text. No seller command can edit, hide or remove a buyer vote.
CREATE TABLE account_cart.product_review_reply (
    review_id uuid NOT NULL REFERENCES account_cart.product_review,
    version bigint NOT NULL CHECK (version > 0),
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000 AND body ~ '[^[:space:]]'),
    PRIMARY KEY (review_id, version)
);
CREATE TRIGGER keep_product_reply BEFORE UPDATE OR DELETE ON account_cart.product_review_reply
    FOR EACH ROW EXECUTE FUNCTION account_cart.immutable_version();
CREATE TRIGGER keep_product_replies BEFORE TRUNCATE ON account_cart.product_review_reply
    FOR EACH STATEMENT EXECUTE FUNCTION account_cart.immutable_version();

-- Operator only, no HTTP surface or extra role grants. Lock the target first:
-- if a concurrent edit wins, the command refuses the obsolete version.
CREATE FUNCTION account_cart.reply_to_product_review(target uuid, expected bigint, message text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM account_cart.product_review
        WHERE id = target AND version = expected AND published FOR NO KEY UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    INSERT INTO account_cart.product_review_reply (review_id, version, body)
        VALUES (target, expected, message) ON CONFLICT DO NOTHING;
    RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION account_cart.reply_to_product_review(uuid, bigint, text) FROM PUBLIC;
