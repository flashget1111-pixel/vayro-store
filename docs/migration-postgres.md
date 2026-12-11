# Moving VAYRO from SQLite-on-temp-disk to Neon Postgres

## Why

On Netlify every request may land on a fresh copy of the app. Today each fresh copy
downloads a 32 KB snapshot from Neon, unzips it, writes a SQLite file and opens it.
Measured from the live function logs: 3.3-3.4 s per cold invocation, one at 5.96 s,
against 0.5 s warm and only 0.33 s of Lambda init. Add a write, which waits up to 6 s
for the Neon write lock, and the request crosses Netlify's 10 s limit and returns 502.
That is what the owner experiences as "the site falls over".

The fix is to make the app stateless: Neon is the live database, nothing is restored,
no lock, no snapshot for reads.

## Target shape

- `pg` (node-postgres) pool, one module `src/db/index.js` exporting `query`, `one`,
  `all`, `run`, `tx`, and `close` for tests.
- `DATABASE_URL` (pooled Neon connection string, already in Netlify env).
- Schema in Postgres dialect under `src/db/migrations/*.sql`, applied by
  `src/db/migrate.js` on boot, guarded by a Postgres advisory lock so two cold
  starts cannot migrate at once.
- Sessions already live in Postgres (`vayro_sessions`); keep that store.
- Uploaded receipts and product images: keep in Postgres as `bytea` for now
  (small files, few of them) behind the same paths, so no object storage is needed
  in step one. Revisit if volume grows.

## Conversion order (each step keeps the test suite green)

1. `src/db/index.js` -> pool + helpers; `migrate.js` -> Postgres.
2. Read-only services first: `catalog`, `settings`, `shipping`, `categories`,
   `stats`, `reports`.
3. `cart`, `inventory` (needs the conditional stock update in one statement).
4. `checkout` + `orders` last, because that is where money and stock meet:
   - `BEGIN` -> `SELECT ... FOR UPDATE` on the variant rows (ordered by id to avoid
     deadlock) -> conditional `UPDATE ... WHERE stock >= qty` -> insert order ->
     `COMMIT`.
   - `lastInsertRowid` becomes `RETURNING id`.
5. Routes: every handler becomes `async` and awaits; wrap with an `asyncHandler`
   so rejections reach the error middleware.
6. Views are untouched.

## Data migration

One-off script `scripts/migrate-snapshot-to-postgres.js`:
- reads the current snapshot bundle from Neon (`vayro_snapshots`),
- opens the SQLite file inside it,
- copies every table into the Postgres tables in foreign-key order,
- resets sequences to `max(id)`,
- verifies row counts per table and prints them.

Run it once against a scratch database, verify, then against production.

## Tests

`test/helpers.js` points at `TEST_DATABASE_URL` (a separate Neon database) and
truncates tables between runs. Keep the 68 existing tests; they must pass unchanged.

New tests required by the owner:
- **Oversell under concurrency**: seed one variant with stock 1, fire 8 simultaneous
  checkouts, assert exactly one order is created and the rest are refused with a
  clear message, and that stock never goes negative.
- **Cold start**: assert a request against an empty temp disk works with no restore
  step (there is nothing to restore any more).

## Latency budget

Neon is in Frankfurt. Budget ~60-100 ms per query. Pages must batch:
- product page: one query with joins for product, images and variants (not N+1),
- shop list: one query for products plus one for their images,
- admin lists: one query each with subqueries (they already are).
Target: 3-6 queries per page, so a page stays under ~600 ms warm.

## Rollback

The current SQLite snapshot stays in Neon untouched during the migration, so the
deployed SQLite version keeps working until the Postgres version is verified.
