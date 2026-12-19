package com.creastrix.platform.authentication;

import com.creastrix.platform.accountcart.LocalCartCommands;
import com.creastrix.platform.accountcart.ProductReviews;
import com.creastrix.platform.accountcart.assets.PrivateCartAssetStore;
import com.creastrix.platform.accountcart.catalog.IsolatedCatalogAuthority;
import com.creastrix.platform.user.application.AuthenticatedUserService;
import com.creastrix.platform.user.application.port.UserIdentityBindingRepository.Identity;
import com.creastrix.platform.user.domain.User;
import com.creastrix.platform.user.domain.UserStatus;
import com.github.dockerjava.api.model.ExposedPort;
import com.github.dockerjava.api.model.Ports;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.core.io.ClassPathResource;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.csrf.CsrfFilter;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.security.web.csrf.HttpSessionCsrfTokenRepository;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

import static org.assertj.core.api.Assertions.*;
import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/** Disposable buyer and catalog databases. No credentials, real orders or external provider. */
@Testcontainers
class ProductReviewsPostgresTest {
    @Container static final PostgreSQLContainer PG = new PostgreSQLContainer("postgres:18.4-alpine")
            .withDatabaseName("creastrix_account_cart_local").withUsername("account_cart_local_app")
            .withCreateContainerCmdModifier(c -> c.getHostConfig().withNetworkMode("bridge").withPublishAllPorts(false)
                    .withPortBindings(new Ports(ExposedPort.tcp(5432), Ports.Binding.bindIp("127.0.0.1"))));
    @TempDir static Path temp;
    static JdbcTemplate db;
    static LocalAccountCartController controller;
    static LocalCartCommands shop;
    static PrivateCartAssetStore files;

    @BeforeAll static void start() throws Exception {
        var source = new DriverManagerDataSource(PG.getJdbcUrl(), PG.getUsername(), PG.getPassword());
        db = new JdbcTemplate(source);
        var config = Map.of("flyway.postgresql.transactional.lock", "false");
        Flyway.configure().dataSource(source).locations("classpath:db/migration", "classpath:db/account-cart-local")
                .configuration(config).load().migrate();
        for (String file : List.of("fixture.sql", "lane-fixture.sql"))
            db.execute(new ClassPathResource("account-cart-local/" + file).getContentAsString(StandardCharsets.UTF_8));
        db.execute("CREATE DATABASE reviews_catalog");
        var catalog = new DriverManagerDataSource("jdbc:postgresql://127.0.0.1:" + PG.getMappedPort(5432)
                + "/reviews_catalog", PG.getUsername(), PG.getPassword());
        Flyway.configure().dataSource(catalog).defaultSchema("local_catalog").schemas("local_catalog")
                .locations("classpath:db/local-catalog").configuration(config).load().migrate();
        files = PrivateCartAssetStore.open(Files.createDirectory(temp.resolve("assets"), PosixFilePermissions
                .asFileAttribute(PosixFilePermissions.fromString("rwx------"))).toRealPath());
        controller = new LocalAccountCartController(db, files,
                new LocalCartSessionBinding.SyntheticRuntime(IsolatedCatalogAuthority.from(catalog)), mock(AccountController.class));
        shop = controller.binding.commands;
    }

    private UUID buyer;
    private final String sid = UUID.randomUUID().toString();

    @BeforeEach void freshBuyer() {
        db.update("UPDATE account_cart.product_review SET published = false WHERE published");
        buyer = newBuyer();
    }

    private static UUID newBuyer() {
        UUID id = UUID.randomUUID();
        db.update("""
                WITH created AS (INSERT INTO public.users (id,status) VALUES (?, 'ACTIVE') RETURNING id)
                INSERT INTO public.user_profiles(user_id) SELECT id FROM created
                """, id);
        return id;
    }

    private static LocalCartCommands.Claim login(UUID user, String sessionId) {
        var claim = shop.beginLogin(shop.loginEpoch(), user, shop.eligibilityGeneration(user), sessionId);
        assertThat(shop.bind(claim, sessionId)).isEqualTo(LocalCartCommands.BindResult.BOUND);
        return claim;
    }

    private static void purchase(UUID user, String sku, boolean paid, String status) {
        db.update("""
                INSERT INTO account_cart.review_order_item (id, owner_id, product_id, sku, paid, status)
                VALUES (?, ?, 'loop', ?, ?, ?)
                """, UUID.randomUUID(), user, sku, paid, status);
    }

    private ProductReviews.Editor submit(LocalCartCommands.Claim claim, String sku, int rating, long version) {
        return shop.submitReview(claim, sid, claim.namespace(), new ProductReviews.Change("loop", sku, rating, "", version));
    }

    @Test void onlyPaidFulfilledPurchasesOfTheActualCatalogVariantBelongingToThisBuyerQualify() {
        var claim = login(buyer, sid);
        shop.add(claim, sid, claim.namespace(), UUID.randomUUID(), new LocalCartCommands.Addition("cobalt", 2));
        purchase(newBuyer(), "cobalt", true, "FULFILLED");
        purchase(buyer, "cobalt", true, "IN_FULFILLMENT");
        purchase(buyer, "cobalt", true, "CANCELLED");
        purchase(buyer, "cobalt", true, "CONFIRMED");
        purchase(buyer, "cobalt", false, "FULFILLED");
        assertThat(shop.reviewEditor(claim, sid, "loop").eligibleSkus()).isEmpty();
        assertThatThrownBy(() -> submit(claim, "cobalt", 5, 0)).isInstanceOf(LocalCartCommands.InvalidBatch.class);
        purchase(buyer, "tide-cobalt", true, "FULFILLED"); // a malformed fixture must not reassign the SKU
        assertThatThrownBy(() -> submit(claim, "tide-cobalt", 5, 0)).isInstanceOf(LocalCartCommands.InvalidBatch.class);
        assertThat(shop.publishedReviews("loop")).isEqualTo(new ProductReviews.Page("loop", 0, null, List.of()));
        assertThat(shop.ratings().ratings()).isEmpty();
        assertThatThrownBy(() -> new LocalCartCommands(db.getDataSource(), files).reviewEditor(claim, sid, "loop"))
                .isInstanceOf(LocalCartCommands.Conflict.class);
    }

    @Test void oneVoteAcrossRepeatPurchasesAndColorsWithVersionSpecificReplyAndPublishedOnlyAverage() {
        var claim = login(buyer, sid);
        for (String sku : List.of("cobalt", "coral", "cobalt")) purchase(buyer, sku, true, "FULFILLED");
        var first = submit(claim, "cobalt", 4, 0);
        assertThat(first.eligibleSkus()).containsExactly("cobalt", "coral");
        var reviewId = db.queryForObject("SELECT id FROM account_cart.product_review WHERE owner_id=?", UUID.class, buyer);
        String reply = "SELECT account_cart.reply_to_product_review(?, ?, 'Thanks!')";
        assertThat(db.queryForObject(reply, Boolean.class, reviewId, 1)).isTrue();
        assertThat(db.queryForObject(reply, Boolean.class, reviewId, 1)).isFalse();
        assertThat(shop.publishedReviews("loop").reviews().getFirst().reply()).isEqualTo("Thanks!");
        var answered = shop.publishedReviews("loop");
        assertThatThrownBy(() -> submit(claim, "cobalt", 4, 1)).isInstanceOf(LocalCartCommands.InvalidBatch.class);
        assertThat(shop.reviewEditor(claim, sid, "loop")).isEqualTo(first);
        assertThat(shop.publishedReviews("loop")).isEqualTo(answered);
        var changed = submit(claim, "coral", 5, 1);
        assertThat(changed.version()).isEqualTo("2");
        assertThat(changed.review()).isEqualTo(new ProductReviews.OwnReview("coral", 5, ""));
        assertThat(db.queryForObject(reply, Boolean.class, reviewId, 1)).isFalse();
        assertThat(shop.publishedReviews("loop").reviews()).singleElement().satisfies(r -> {
            assertThat(r.sku()).isEqualTo("coral");
            assertThat(r.reply()).isNull();
        });
        for (int stars : List.of(3, 5)) {
            UUID another = newBuyer();
            purchase(another, "chalk", true, "FULFILLED");
            submit(login(another, sid), "chalk", stars, 0);
        }
        var page = shop.publishedReviews("loop");
        assertThat(page.count()).isEqualTo(3);
        assertThat(page.average()).isEqualByComparingTo("4.3");
        assertThat(shop.ratings().ratings()).containsExactly(new ProductReviews.Summary("loop", 3, page.average()));
        assertThat(shop.publishedReviews("tide").count()).isZero();
        assertThatThrownBy(() -> db.update("DELETE FROM account_cart.product_review WHERE id=?", reviewId))
                .isInstanceOf(DataAccessException.class);
        db.update("UPDATE account_cart.product_review SET published=false WHERE id=?", reviewId);
        assertThat(shop.publishedReviews("loop").average()).isEqualByComparingTo("4.0");
        assertThat(shop.ratings().ratings().getFirst().count()).isEqualTo(2);
        assertThat(db.queryForObject(reply, Boolean.class, reviewId, 2)).isFalse();
        var again = login(buyer, sid);
        assertThat(shop.reviewEditor(again, sid, "loop").eligibleSkus()).isEmpty();
        assertThatThrownBy(() -> submit(again, "coral", 4, 2)).isInstanceOf(LocalCartCommands.Conflict.class);
    }

    @Test void simultaneousSubmissionsAndLateRequestsCannotDuplicateOrOverwriteOtherBuyers() throws Exception {
        purchase(buyer, "coral", true, "FULFILLED");
        var claim = login(buyer, sid);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var start = new CyclicBarrier(2);
            Callable<Boolean> attempt = () -> {
                start.await(5, TimeUnit.SECONDS);
                try { submit(claim, "coral", 4, 0); return true; }
                catch (LocalCartCommands.Conflict stale) { return false; }
            };
            var one = pool.submit(attempt);
            var two = pool.submit(attempt);
            assertThat(List.of(one.get(15, TimeUnit.SECONDS), two.get(15, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
        }
        var other = login(newBuyer(), "next-login");
        assertThat(shop.reviewEditor(other, "next-login", "loop").review()).isNull();
        assertThatThrownBy(() -> submit(claim, "coral", 2, 1)).isInstanceOf(LocalCartCommands.Conflict.class);
        assertThatThrownBy(() -> shop.reviewEditor(claim, sid, "loop")).isInstanceOf(LocalCartCommands.Conflict.class);
        var current = login(buyer, sid);
        db.update("UPDATE public.users SET status='SUSPENDED' WHERE id=?", buyer);
        assertThatThrownBy(() -> submit(current, "coral", 1, 1)).isInstanceOf(LocalCartCommands.Conflict.class);
        assertThat(shop.publishedReviews("loop").reviews()).singleElement().satisfies(r -> assertThat(r.rating()).isEqualTo(4));
    }

    @Test void mvcPublishesOnlyThePublicProjectionAndRequiresTheBoundSessionAndCsrfToWrite() throws Exception {
        var clock = Clock.systemUTC();
        var identity = new Identity(LocalAccountCartConfiguration.ISSUER, LocalAccountCartConfiguration.SUBJECT);
        var properties = new AuthenticationProperties(identity.issuer(), "test", "synthetic",
                LocalAccountCartConfiguration.ORIGIN, Set.of(identity.subject()), false,
                AuthenticationProperties.Provider.COGNITO, true);
        var users = mock(AuthenticatedUserService.class);
        when(users.currentUser(eq(identity), any())).thenReturn(Optional.of(new User(buyer, UserStatus.ACTIVE)));
        try (var registry = new BrowserSessionContextRegistry(clock)) {
            var mvc = MockMvcBuilders.standaloneSetup(new LocalCartProtocol(controller))
                    .addFilters(new CsrfFilter(new HttpSessionCsrfTokenRepository()),
                            new CurrentUserAccessFilter(users, properties, clock, registry, controller)).build();
            String path = "/api/account-cart/reviews";
            mvc.perform(get(path + "/loop")).andExpect(status().isUnauthorized());
            mvc.perform(get("/api/product-reviews/loop")).andExpect(status().isOk())
                    .andExpect(jsonPath("$.reviews").isEmpty()).andExpect(jsonPath("$.average").value(nullValue()));
            mvc.perform(get("/api/product-ratings")).andExpect(status().isOk()).andExpect(jsonPath("$.ratings").isEmpty());

            // Start at the already-authenticated local callback. The gate below
            // still uses the real registry, write scope, CSRF filter and JDBC.
            var session = new MockHttpSession();
            String q = registry.bootstrap(session, AuthenticationAttemptCoordinator.forSession(session));
            String cookie = BrowserSessionContextRegistry.COOKIE_NAME + "=" + q;
            var original = registry.beginOwner(registry.capture(session));
            assertThat(registry.reservePublication(original)).isTrue();
            assertThat(registry.publish(original)).isTrue();
            var principal = new CreastrixPrincipal(buyer, identity, Instant.now(), null, shop.eligibilityGeneration(buyer));
            var auth = UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of());
            SecurityContextHolder.getContext().setAuthentication(auth);
            var callback = new MockHttpServletRequest();
            callback.setSession(session);
            callback.setAttribute(LocalCartSessionBinding.EPOCH, shop.loginEpoch());
            callback.addHeader("Cookie", cookie);
            controller.binding.select(callback, auth, registry);
            controller.binding.complete(callback, new MockHttpServletResponse(), properties, registry, true);
            var claim = LocalCartSessionBinding.pin(callback, buyer).claim;

            purchase(buyer, "cobalt", true, "FULFILLED");
            var editor = mvc.perform(get(path + "/loop").session(session).header("Cookie", cookie))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.eligibleSkus[0]").value("cobalt"))
                    .andExpect(jsonPath("$.ownerId").value(buyer.toString())).andReturn();
            var csrf = (CsrfToken) editor.getRequest().getAttribute(CsrfToken.class.getName());
            String message = """
                    {"productId":"loop","sku":"cobalt","rating":5,"text":"Excellent 🌿","version":"0"}
                    """;
            mvc.perform(post(path).session(session).header("Cookie", cookie).contentType("application/json")
                    .content(message)).andExpect(status().isForbidden());
            mvc.perform(post(path).session(session).header("Cookie", cookie).header(csrf.getHeaderName(), csrf.getToken())
                    .contentType("application/json").content(message)).andExpect(status().isConflict());
            for (String invalid : List.of(message.replace("\"rating\":5", "\"rating\":3.5"),
                    message.replace("5", "4294967297"), message.replace("5", "0"), message.replace("5", "6"),
                    message.replace("Excellent", "x".repeat(2001)), message.replace("cobalt", "coral"),
                    message.replace("{", "{\"rating\":4,"), message.replace("{", "{\"ownerId\":\"someone\","))) {
                mvc.perform(post(path).session(session).header("Cookie", cookie).header(csrf.getHeaderName(), csrf.getToken())
                        .header("X-Cart-Context", claim.ticket()).header("X-Cart-Namespace", claim.namespace())
                        .contentType("application/json").content(invalid)).andExpect(status().is(422));
            }
            mvc.perform(post(path).session(session).header("Cookie", cookie).header(csrf.getHeaderName(), csrf.getToken())
                    .header("X-Cart-Context", claim.ticket()).header("X-Cart-Namespace", claim.namespace())
                    .contentType("application/json").content(message))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.version").value("1"));
            SecurityContextHolder.clearContext();
            mvc.perform(get("/api/product-reviews/loop")).andExpect(status().isOk())
                    .andExpect(jsonPath("$.count").value(1)).andExpect(jsonPath("$.reviews[0].sku").value("cobalt"))
                    .andExpect(jsonPath("$.reviews[0].text").value("Excellent 🌿"))
                    .andExpect(jsonPath("$.reviews[0].ownerId").doesNotHaveJsonPath())
                    .andExpect(jsonPath("$.reviews[0].orderItemId").doesNotHaveJsonPath())
                    .andExpect(jsonPath("$.reviews[0].reply").value(nullValue()));
            mvc.perform(get("/api/product-ratings")).andExpect(status().isOk())
                    .andExpect(jsonPath("$.ratings[0].productId").value("loop"))
                    .andExpect(jsonPath("$.ratings[0].average").value(5.0));
        } finally {
            SecurityContextHolder.clearContext();
        }
    }
}
