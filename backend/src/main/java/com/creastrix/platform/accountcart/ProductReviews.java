package com.creastrix.platform.accountcart;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;

import org.springframework.jdbc.core.JdbcTemplate;

/**
 * Local product ratings only. The caller owns the transaction and, for private
 * operations, holds the synthetic lane and active buyer locks through commit.
 * The purchased SKU provides context, not a second vote or a personal design.
 */
public final class ProductReviews {
    private static final Pattern KEY = Pattern.compile("[a-z0-9]+(?:-[a-z0-9]+)*");
    private final JdbcTemplate db;

    ProductReviews(JdbcTemplate db) { this.db = db; }

    public record Summary(String productId, int count, BigDecimal average) {}
    public record Ratings(List<Summary> ratings) {}
    public record Entry(String sku, int rating, String text, String updatedAt, String reply) {}
    public record Page(String productId, int count, BigDecimal average, List<Entry> reviews) {}
    public record OwnReview(String sku, int rating, String text) {}
    public record Editor(UUID ownerId, String productId, List<String> eligibleSkus, String version, OwnReview review) {}
    public record Change(String productId, String sku, int rating, String text, long version) {
        public Change {
            if (!validKey(productId) || !validKey(sku) || rating < 1 || rating > 5 || version < 0
                    || text == null || text.codePointCount(0, text.length()) > 2000
                    || text.codePoints().anyMatch(ProductReviews::invalidCharacter)) {
                throw new LocalCartCommands.InvalidBatch();
            }
            text = text.strip();
        }
    }

    public static boolean validKey(String key) {
        return key != null && key.length() <= 200 && KEY.matcher(key).matches();
    }

    private static boolean invalidCharacter(int value) {
        // PostgreSQL cannot store NUL. Do not silently replace lone surrogates
        // while encoding a buyer's message. Preserve newlines and tabs.
        return Character.getType(value) == Character.SURROGATE
                || (Character.isISOControl(value) && value != '\t' && value != '\n' && value != '\r');
    }

    Ratings ratings() {
        return new Ratings(db.query("""
                SELECT product_id, count(*), round(avg(rating), 1)
                FROM account_cart.product_review WHERE published
                GROUP BY product_id ORDER BY product_id
                """, (rs, row) -> new Summary(rs.getString(1), rs.getInt(2), rs.getBigDecimal(3))));
    }

    Page page(String productId) {
        if (!validKey(productId)) throw new LocalCartCommands.InvalidBatch();
        // A single statement gives the score and most recent comments the same
        // snapshot. The display bound never limits the denominator.
        return db.query("""
                SELECT r.sku, r.rating, r.body, r.updated_at, s.body,
                       count(*) OVER (), round(avg(r.rating) OVER (), 1)
                FROM account_cart.product_review r
                LEFT JOIN account_cart.product_review_reply s ON (s.review_id, s.version) = (r.id, r.version)
                WHERE r.product_id = ? AND r.published
                ORDER BY r.updated_at DESC, r.id LIMIT 100
                """, rs -> {
            if (!rs.next()) return new Page(productId, 0, null, List.of());
            int count = rs.getInt(6);
            BigDecimal average = rs.getBigDecimal(7);
            var entries = new ArrayList<Entry>();
            do {
                entries.add(new Entry(rs.getString(1), rs.getInt(2), rs.getString(3),
                        rs.getTimestamp(4).toInstant().toString(), rs.getString(5)));
            } while (rs.next());
            return new Page(productId, count, average, List.copyOf(entries));
        }, productId);
    }

    Editor editor(UUID owner, String productId) {
        if (!validKey(productId)) throw new LocalCartCommands.InvalidBatch();
        var choices = db.queryForList("""
                SELECT DISTINCT sku FROM account_cart.review_order_item
                WHERE owner_id = ? AND product_id = ? AND eligible ORDER BY sku
                """, String.class, owner, productId);
        return db.query("""
                SELECT sku, rating, body, version, published FROM account_cart.product_review
                WHERE owner_id = ? AND product_id = ?
                """, rs -> {
            if (!rs.next()) return new Editor(owner, productId, choices, "0", null);
            // A hidden vote still occupies the slot, but no buyer edit can republish it.
            if (!rs.getBoolean(5)) return new Editor(owner, productId, List.of(), "0", null);
            return new Editor(owner, productId, choices, rs.getString(4),
                    new OwnReview(rs.getString(1), rs.getInt(2), rs.getString(3)));
        }, owner, productId);
    }

    Editor submit(UUID owner, Change change) {
        // The client chooses a SKU, never an order, purchase status or author.
        // Duplicate purchases of the same SKU are interchangeable as evidence.
        UUID purchase = db.queryForList("""
                SELECT id FROM account_cart.review_order_item
                WHERE owner_id = ? AND product_id = ? AND sku = ? AND eligible
                ORDER BY id LIMIT 1 FOR SHARE
                """, UUID.class, owner, change.productId(), change.sku()).stream().findFirst()
                .orElseThrow(LocalCartCommands.InvalidBatch::new);

        // Version zero permits insertion only. An edit or transport replay can
        // never create a new vote, overwrite a later edit or revive a hidden one.
        int affected = change.version() == 0
                ? db.update("""
                        INSERT INTO account_cart.product_review (owner_id, product_id, sku, order_item_id, rating, body)
                        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (owner_id, product_id) DO NOTHING
                        """, owner, change.productId(), change.sku(), purchase, change.rating(), change.text())
                : db.update("""
                        UPDATE account_cart.product_review SET sku = ?, order_item_id = ?, rating = ?, body = ?,
                               updated_at = clock_timestamp(), version = version + 1
                        WHERE owner_id = ? AND product_id = ? AND version = ? AND published
                          AND (sku, rating, body) IS DISTINCT FROM (?, ?, ?)
                        """, change.sku(), purchase, change.rating(), change.text(), owner, change.productId(),
                        change.version(), change.sku(), change.rating(), change.text());
        if (affected != 1) {
            // An unchanged edit must keep the original timestamp and seller reply.
            // A stale version is still a conflict, even if its payload happens to match.
            if (change.version() > 0 && editor(owner, change.productId()).version().equals(Long.toString(change.version()))) {
                throw new LocalCartCommands.InvalidBatch();
            }
            throw new LocalCartCommands.Conflict();
        }
        return editor(owner, change.productId());
    }
}
