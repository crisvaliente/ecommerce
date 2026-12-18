# Gate 6 — Mercado Pago per store (DESIGN ONLY, implementation not authorized)

Each store charges with its own Mercado Pago account: its own credentials, encrypted at rest; preferences created with its token; one webhook route per store that verifies, fetches and updates only that store's payments. Decision record: `docs/architecture/decisiones/0003-mercadopago-credenciales-por-comercio.md`.
Status 2026-11-02: documentation and design only. No code, infrastructure or production change. Implementation (and the platform-domain gate P1) need separate authorization.

## Specs

User statements (2026-11-02), verbatim:

> "Autorizo el merge del PR #50, adoptar D1 (credenciales cifradas por comercio) como decisión arquitectónica y preparar Gate 6 exclusivamente como documentación y diseño."
> "Priorizamos el lanzamiento de FG Herramientas, garantizando aislamiento de credenciales, pagos y webhooks entre comercios."
> "Dejá definidos los controles de seguridad, migración de Raeyz, pagos en curso y pruebas sandbox."

- **S1 — "aislamiento de credenciales".** A store's Mercado Pago access token and webhook secret are stored encrypted, readable in clear only by the production server, never logged, never sent to the browser, never present in previews, development or backups.
- **S2 — "aislamiento … de pagos".** A preference is always created with the token of the store resolved from the request domain (Gate 5). A store without active credentials cannot start a payment. A payment can only update a payment attempt of the store whose account received it.
- **S3 — "aislamiento … de webhooks".** Each store has its own webhook route. A notification is verified with that store's secret and the payment is fetched with that store's token; a notification, signature or payment of another store never changes this store's data.
- **S4 — "migración de Raeyz".** Raeyz moves to the per-store scheme with its current account and without a payment outage; the global token and secret are removed at the end.
- **S5 — "pagos en curso".** Preferences created before the switch, and late notifications for them (retries, refunds, chargebacks), keep being processed correctly.
- **S6 — "pruebas sandbox".** The whole flow is proven with two Mercado Pago test sellers and a test buyer, on a local stack, before any production step.

## Current state (evidence, `origin/master` `2550b83`)

| Concern | Today | Where |
|---|---|---|
| Token for preferences | one env token `MERCADOPAGO_ACCESS_TOKEN` | `src/pages/api/ecommerce/intento-pago.ts:69,194`; create/recover/reconcile `:509-552`; `src/lib/mercadoPagoPreference.ts:201-380` |
| `notification_url` | `${APP_BASE_URL}/api/webhooks/mercadopago`, same for every store | `intento-pago.ts:321` |
| Webhook secret and payment fetch | one env secret and the same env token | `src/pages/api/webhooks/mercadopago/index.ts:125-126`; signature `:231-400` (max age 300 s, future skew 30 s); fetch `:472-491` |
| Lookup fallback / dev bypass | both disabled when `NODE_ENV=production` | `index.ts:128-130,434-435` |
| Duplicate deliveries | unique `x_request_id` and `provider_event_id` in `webhook_recepcion_mp` | `20260416190000_mp_webhook_receipt_hardening.sql` |
| Payment attempt lookup | by `id = external_reference` only, no company filter | `index.ts:796,846` |
| Company on attempts | `intento_pago.empresa_id NOT NULL`, no record of which Mercado Pago account was used | local schema |
| Notification body fields already typed | `user_id` (seller account), `live_mode` | `index.ts:10-13` |
| Fetched payment fields typed | `id`, `status`, `status_detail`, `external_reference` (no `collector_id` yet) | `index.ts:17-20` |
| Production | 0 unexpired pending orders, 0 active attempts (read-only check 2026-11-02); `raeyz.com` behind Cloudflare Access, so no live payments | ops checks this session |

## Design

### Data

New table `public.empresa_mercadopago` (one row per store):

| Column | Purpose |
|---|---|
| `empresa_id uuid primary key references empresa(id) on delete restrict` | owner store |
| `mp_user_id bigint not null` | seller account id, from `GET /users/me` at load time |
| `live_mode boolean not null` | test vs real account; must match notifications and payments |
| `webhook_key text not null unique` | random 32-byte url-safe value used in the webhook path; never the company id |
| `access_token_enc text`, `webhook_secret_enc text` | sealed ciphertexts (below) |
| `previous_webhook_secret_enc text null`, `previous_secret_valid_until timestamptz null` | bounded overlap while rotating the webhook secret |
| `key_version smallint not null` | which platform key sealed the values |
| `estado text check (estado in ('activo','inactivo'))` | operator switch |
| `creado_en`, `actualizado_en`, `rotado_en` | audit |

Controls: RLS enabled and forced, no policies; `revoke all` from `public`, `anon`, `authenticated`; `service_role` gets `select` only (writes go through an operator SQL path, below). Unique `mp_user_id` per `live_mode`, so one Mercado Pago account cannot be attached to two stores.

`intento_pago` gains `mp_user_id bigint null`, stamped when the preference is created. Recover, reconcile and the webhook require it to equal the store's current `mp_user_id`. `null` is accepted only on the legacy route (migration).

`webhook_recepcion_mp` gains `empresa_id uuid null`, filled by the per-store route, so every receipt is attributable to a store.

### Encryption (D6-a: public-key sealing)

- The platform holds a key pair per `key_version`. The **private** key lives only in Vercel *Production* (`MP_CREDENTIALS_PRIVATE_KEY`); the **public** key is in the repository or the operator runbook.
- Sealing: ephemeral X25519 + HKDF-SHA256 + AES-256-GCM (Node `crypto`, no new dependency). The ciphertext binds `empresa_id`, the field name and `key_version` as associated data, so a ciphertext copied to another store or another field fails to decrypt.
- Consequences: the operator's laptop never holds a key that can decrypt; the database, a dump or a leaked service-role key reveal only ciphertexts; previews and development cannot decrypt (no private key there) and fail closed.
- Discarded alternative (D6-a): one symmetric AES-256-GCM key, which the operator would also need.

### Operator loading (no credential form in the panel, D6-c)

Command `mp:credentials set --empresa <id> --live|--test`, run from the operator's machine:

1. Reads the token and the webhook secret from stdin (never arguments, never env files, never echoed).
2. Calls `GET https://api.mercadopago.com/users/me` with the token: requires success, takes `id` as `mp_user_id`, requires the Uruguay site (`MLU`); refuses an `mp_user_id` already attached to another store. (Exact response fields to confirm against the API at implementation.)
3. Seals both values with the public key and writes the row through the operator's authenticated SQL path (`supabase db query --linked`), never with a service-role key on the laptop.
4. Prints only: store, `mp_user_id`, `live_mode`, `key_version`, and the webhook URL to configure in the store's Mercado Pago application (`${APP_BASE_URL}/api/webhooks/mercadopago/<webhook_key>`).

Rotation: the same command re-seals; a webhook secret rotation keeps the previous secret valid for at most 24 h (`previous_secret_valid_until`). Deactivation sets `estado = 'inactivo'`.

### Preferences (`POST /api/ecommerce/intento-pago`)

Store from the domain (Gate 5) → load its row → `estado` not active or row missing → `409 pagos_no_configurados` **before** the payment-attempt RPC → decrypt the token in memory for this request only → create/recover/reconcile with that token → stamp `intento_pago.mp_user_id` → `notification_url = ${APP_BASE_URL}/api/webhooks/mercadopago/<webhook_key>`. The env token is never read again after the migration.

### Webhook (`POST /api/webhooks/mercadopago/[webhookKey]`)

Order matters; every rejection leaves payment data unchanged:

1. Resolve `webhookKey` → row. Unknown → `404`, nothing written. Inactive → `200` absorbed, receipt recorded with `empresa_id`.
2. Verify the signature with this store's secret (and the previous one inside its window). Invalid → `401`, as today. Same age and skew limits.
3. Cheap pre-checks on the body: `user_id` must equal `mp_user_id` and `live_mode` must equal the row's, else absorbed.
4. Register the receipt (existing duplicate guards) with `empresa_id`.
5. Fetch the payment with **this store's** token. Mercado Pago only returns payments of that account; a foreign payment id fails and is absorbed.
6. Authoritative checks on the fetched payment: `collector_id` (seller) equals `mp_user_id`, `live_mode` matches, `external_reference` present.
7. Load the attempt by `id = external_reference` **and** `empresa_id = row.empresa_id` **and** `mp_user_id` matches; no match → absorbed.
8. Call `procesar_notificacion_intento_pago` (unchanged; consolidation already locks rows and checks the company).

Dev bypass and lookup fallback stay disabled in production (already so).

### Security controls (checklist)

- Ciphertext only at rest; private key only in Vercel Production; never in previews, development, backups or the repository.
- No credential, secret, ciphertext or `webhook_key` in logs or API responses (redaction test over every log call in the two handlers).
- Decryption fails closed: missing key, wrong `key_version`, tampered ciphertext or associated-data mismatch → the request fails with a generic error, no fallback to any other credential.
- No global fallback after the migration; a store without credentials cannot charge.
- Cross-store guards at three levels: route (`webhook_key`), account (`user_id`, `collector_id`, `mp_user_id`) and data (`empresa_id` on the attempt).
- One account per store (unique `mp_user_id`).
- Table unreachable from `anon`/`authenticated`; writes only through the operator path.
- Cloudflare: the webhook path must bypass Access on the domain of `APP_BASE_URL` (today it is blocked; launch blocker regardless of this gate).

## Raeyz migration and payments in flight

1. **Additive migration:** new table and columns; nothing removed. Old code keeps working.
2. **Load Raeyz credentials** with the operator command, from the same account the env token belongs to (`mp_user_id` must match the account of today's token).
3. **Deploy the new code.** New preferences use the per-store route and stamp `mp_user_id`.
4. **Legacy route** `POST /api/webhooks/mercadopago` stays, pinned explicitly to the Raeyz row (not "a default store"): it verifies with Raeyz's secret, fetches with Raeyz's token, and accepts `mp_user_id null` attempts only for Raeyz. This covers preferences created before step 3 and their late notifications (retries, refunds, chargebacks).
5. **Sunset (D6-b: 30 days without legacy-route traffic):** remove `MERCADOPAGO_ACCESS_TOKEN` and `MERCADOPAGO_WEBHOOK_SECRET` from Vercel, then remove the legacy route in a later commit.
6. **Rollback:** until step 5, reverting the code returns to the env credentials; the new table is ignored.

Payments in flight today: none (0 unexpired pending orders, 0 active attempts; orders expire after 1 hour). Even so, step 4 is kept because Mercado Pago can notify long after payment.

## Sandbox tests (before any production step)

Setup: two Mercado Pago **test sellers** (Uruguay) with their own applications and webhook secrets, one **test buyer**; local Supabase stack; the app exposed through a temporary HTTPS tunnel used as `APP_BASE_URL` (Mercado Pago must reach the webhook); store hosts `tienda-a.localhost` and `tienda-b.localhost` registered locally (if Mercado Pago rejects `http` return URLs, expose both store hosts through the tunnel too). Test credentials live only on the operator's machine and the local database; never in Vercel.

| Case | Expected |
|---|---|
| Buyer pays store A with an approved test card | A's order `pagado`, A's stock deducted, B untouched |
| Same for store B | symmetric |
| Rejected card / pending card | attempt `rechazado` / stays pending; no consolidation |
| Store without credentials | `409 pagos_no_configurados`, no attempt, no Mercado Pago call |
| A's real notification replayed to B's route | `401` (B's secret) |
| Valid B signature carrying an A payment id | fetch with B's token fails → absorbed, no change |
| Payment whose `collector_id` differs from the store | absorbed, no change |
| `external_reference` of a B attempt arriving on A's route | absorbed, no change |
| Duplicate delivery | absorbed by the existing guards |
| Payment of the same account without our `external_reference` (in-store sale with the Mercado Pago Point device) | absorbed as `payment_without_external_reference`, no change (behavior already in today's handler) |
| Legacy route with a pre-switch Raeyz preference | processed with Raeyz's credentials |

Automated tests (no Mercado Pago needed): seal/open round trip, tampered ciphertext, wrong associated data, missing key → fail closed; two-store handler matrix for preferences and webhook with mocked Mercado Pago; table grants and RLS on the local database; log redaction.

## Work units (each its own commit; all high risk)

| Unit | Content | Estimate |
|---|---|---|
| G6-1 | Migration (table, columns, grants), sealing module, operator command, tests | ~250 lines |
| G6-2 | Preferences with the store's token, `409 pagos_no_configurados`, `mp_user_id` stamp, per-store `notification_url`; read-only payment status in the panel (D6-c); tests | ~200 lines |
| G6-3 | Per-store webhook route with the 8-step order, tests (two-store matrix, redaction) | ~250 lines |
| G6-4 | Legacy route pinned to Raeyz, runbook (load, switch, sunset, rollback), docs | ~150 lines |

Each unit: test-first, independent verification, native review, then the sandbox run before any production step.

## Dependencies

- **Gate 5 (done):** store from the domain in `intento-pago`.
- **ADR 0002 / platform-domain gate:** the webhook base is `APP_BASE_URL`; this gate does not depend on buying the platform domain (per-store credentials need no OAuth redirect URI). When the platform moves, each store's Mercado Pago application must get the new webhook URL; the runbook covers it.
- **Verified restore (required, free plan):** no Supabase Pro (user decision 2026-11-02). Before G6-1 reaches production (it creates the credentials table and alters `intento_pago`) there must be a fresh backup that was restored successfully on an isolated local stack, per `docs/operations/respaldo-y-continuidad.md`. The procedure was verified on 2026-11-02 (full restore of the 02/11 backup matches production, including `auth.users` trigger and `storage` policies); it is repeated with a fresh backup before G6-1.
- **Project pause (free plan):** check `supabase projects list` before every production step of this gate and before the sandbox-to-production switch; a paused project stops the webhook.
- **FG Herramientas:** active **business** Mercado Pago account (user, 2026-11-03), already used with the Point device in the store (user, 2026-11-02). Online sales use the same account. **Online stock is independent of the physical store** (user, 2026-11-03): the panel stock is the online allocation only; Point sales never touch it and no POS integration is needed; the store must lower the online stock if it sells allocated units over the counter. Pending: the store creates the application in that account (D6-d); store domain not bought yet (onboarding with `domain:add`, Vercel, Cloudflare and Supabase Auth once bought).

## Decisions (user, 2026-11-02)

- **D6-a** — Encryption: **public-key sealing** (X25519 + HKDF-SHA256 + AES-256-GCM, associated data bound to store, field and key version). The symmetric alternative is discarded.
- **D6-b** — Legacy route sunset: **30 days without legacy-route traffic**, then remove the env credentials, then the route.
- **D6-c** — Panel: **read-only payment status** for store administrators. A panel API (capability `payments.access`, company from the canonical principal) returns only `{ configurado, live_mode, estado }` for the administrator's own company; never tokens, secrets, ciphertext, `mp_user_id` or `webhook_key`. No credential form in this gate.
- **D6-d** — **Each store owns its Mercado Pago application** in its own account and hands the token and webhook secret to the operator through the loading command; the operator never signs in to a store's Mercado Pago account.

## G6-1 implementation specs (authorized 2026-11-03: "adelante 1 y 2")

Scope: schema, sealing module and operator command only. Preferences and webhooks keep using the env credentials until G6-2/G6-3. Local database only; no production apply, no Vercel change, no push without a separate decision.

- **C1 — Migration** `supabase/migrations/20261103120000_mercadopago_per_store_credentials.sql`, one transaction with `lock_timeout`/`statement_timeout` like the other migrations, additive only:
  - `public.empresa_mercadopago` with the columns of "Data" above; checks: `mp_user_id > 0`; `webhook_key ~ '^[A-Za-z0-9_-]{43}$'` (32 random bytes, base64url); `access_token_enc`, `webhook_secret_enc` not null and starting with `v1:`; `previous_webhook_secret_enc` starts with `v1:` when present and is null exactly when `previous_secret_valid_until` is null; `key_version > 0`; `estado in ('activo','inactivo')` default `'activo'`; `unique (mp_user_id, live_mode)`; `empresa_id` FK `on delete restrict`; timestamps default `now()`.
  - RLS enabled **and forced**, no policies; `revoke all` from `public`, `anon`, `authenticated`, `service_role`; `grant select` to `service_role`. Writes happen as `postgres`, which has `BYPASSRLS` locally and in production (checked read-only 2026-11-03).
  - `intento_pago.mp_user_id bigint null` with `check (mp_user_id > 0)`; `webhook_recepcion_mp.empresa_id uuid null references empresa(id) on delete restrict`. Existing rows unchanged.
- **C2 — Sealing module** `src/lib/mercadoPagoCredentials.ts` (server only, Node `crypto`, no new dependency):
  - `generateCredentialKeyPair()` → `{ publicKeyPem, privateKeyPem }` (X25519, SPKI/PKCS#8 PEM).
  - `sealCredential({ publicKeyPem, plaintext, empresaId, field, keyVersion })` → `v1:<ephemeral SPKI DER>:<12-byte IV>:<ciphertext>:<16-byte tag>`, each part base64url. Shared secret X25519(ephemeral private, recipient public); key = HKDF-SHA256(ikm = shared secret, salt = ephemeral SPKI DER ‖ recipient SPKI DER, info = `ecommerce-platform/mercadopago-credentials/v1`, 32 bytes); AES-256-GCM with associated data `${empresaId}|${field}|${keyVersion}` (UTF-8). A new ephemeral key and IV for every seal.
  - `openCredential({ privateKeyPem, sealed, empresaId, field, keyVersion })` → plaintext.
  - `field` ∈ `access_token`, `webhook_secret`; `empresaId` a UUID; `keyVersion` a positive integer; plaintext non-empty and at most 4096 bytes.
  - Every failure throws `CredentialSealError` whose `code` and `message` are only one of `invalid_input`, `invalid_format`, `decryption_failed`; never the plaintext, the sealed value or a key. No logging.
- **C3 — Operator command** `scripts/mp-credentials.mjs` (logic in `scripts/lib/mp-credentials.mjs`, injectable `fetch`, SQL runner and stdin), npm script `mp:credentials`:
  - `keygen --out-dir <dir> --key-version <n>`: the directory must exist and be outside the repository; writes `mercadopago-credentials-v<n>.public.pem` (mode 0644) and `mercadopago-credentials-v<n>.private.pem` (mode 0600); refuses to overwrite; prints only the two paths.
  - `set --empresa <uuid> --mode live|test --key-version <n> --public-key-file <path> --target local|linked [--project-ref <ref>]` (`--project-ref` required exactly for `linked`):
    1. reads exactly two non-empty lines from stdin: access token, then webhook secret; secrets are never accepted as arguments or environment variables;
    2. `GET https://api.mercadopago.com/users/me` with the token must answer 200 with a positive integer `id` and `site_id` `MLU`; otherwise exit 1 naming only the failed check;
    3. seals both values (C2), generates `webhook_key`, and runs one `insert` with only ids and ciphertexts through `supabase db query --local|--linked [--project-ref <ref>] --output-format json -f <file>`; the SQL file lives in a private temporary directory (0700/0600) and is deleted in every outcome;
    4. a store that already has a row → exit 1 `credenciales_ya_configuradas` (rotation is a later unit); an account already attached to another store (`unique (mp_user_id, live_mode)`) → exit 1 `cuenta_ya_asociada`; in both cases nothing changes;
    5. success prints only: company id, `mp_user_id`, `live_mode`, `key_version`, `Webhook path: /api/webhooks/mercadopago/<webhook_key>`.
  - Exit codes: 0 success, 1 validation or database failure, 2 usage error (unknown or missing flag). The plaintext token and secret never appear in stdout, stderr, arguments, environment, files or the database.
- **C4 — Existing behavior.** Checkout, preferences, webhook and every existing suite behave as before; the migration only adds.
- **C5 — Docs.** README gets a short "Mercado Pago credentials (operator)" section with both subcommands; this document records evidence per task.

## Tasks (G6-1)

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 ✅ | C1, C4 | worker: migration + `scripts/mercadopago-credentials-db.test.mjs` (privileges, RLS, constraints, FK, new columns), applied to the local database | `c20b5a3` |
| T2 ✅ | C2 | worker: sealing module + `scripts/mercadopago-credentials.test.mjs` | `81bcfe6` |
| T3 ✅ | C3, C5 | worker: operator command + `scripts/mp-credentials-cli.test.mjs` (mocked Mercado Pago) + local end-to-end `set` in the DB test + README | `c20b5a3` (shared with T1: the DB test runs the command end to end) |
| T4 ✅ | C1–C5 | independent verify + full suites + native review per assess | `docs(odd): record G6-1 verification` |

## G6-2 implementation specs (authorized 2026-11-03: "Merge #54 + arrancar G6-2 en local")

Scope: preferences use the store's own credentials; the cart and the panel show the payment status. Local only; no push, production, Vercel or key generation without a separate decision.

- **P1 — Store credentials, fail closed.** New `src/lib/storePaymentCredentials.ts`: `loadStoreMercadoPagoCredentials({ client, empresaId, env })` reads only `mp_user_id, live_mode, access_token_enc, key_version, estado` of the store's row and returns one of:
  - `{ ok: true, accessToken, mpUserId, liveMode }` when the row exists, `estado = 'activo'`, the private key for the row's version is in `env.MP_CREDENTIALS_PRIVATE_KEY_V<key_version>` and `openCredential` succeeds;
  - `{ ok: false, status: 409, error: "pagos_no_configurados" }` when there is no row or it is `inactivo`;
  - `{ ok: false, status: 503, error: "pagos_no_disponibles", reason }` when the read fails, the key is missing or opening fails; `reason` is one of `lookup_failed`, `key_missing`, `decryption_failed` and is only for a log line.
  Never a fallback to `MERCADOPAGO_ACCESS_TOKEN` or to another store; the token is returned in memory only and never logged.
- **P2 — `POST /api/ecommerce/intento-pago`.** After the store-scoped order check and **before** `crear_intento_pago`, load the credentials (P1): `409 { "error": "pagos_no_configurados" }` or `503 { "error": "pagos_no_disponibles" }` with `Cache-Control: no-store` and one log line `[intento-pago] credentials_unavailable { empresa_id, reason }`; in both cases no payment attempt and no Mercado Pago call. Create, recover and reconcile use the store's token. `MERCADOPAGO_ACCESS_TOKEN` is no longer read here (nor required for `server_misconfigured`).
- **P3 — Account stamp.** A new preference persists `intento_pago.mp_user_id = mpUserId` in the same update that stores the preference. If an attempt already has a different non-null `mp_user_id`, recover/reconcile/reuse answer `409 { "error": "mercadopago_preference_conflict" }` without calling Mercado Pago. A `null` (attempt created before G6-2) is accepted and stamped.
- **P4 — `notification_url` unchanged** (`${APP_BASE_URL}/api/webhooks/mercadopago`) until G6-3 adds the per-store route; the webhook keeps verifying with the platform credentials in the meantime (only Raeyz can have live payments, and its stored account must be the same account as the env token).
- **P5 — Cart message.** `checkoutPaymentError` moves from `ShoppingCart.tsx` to `src/lib/buyerCheckout.ts` (same messages and actions for every existing code) and adds `pagos_no_configurados` / `pagos_no_disponibles` → "Esta tienda todavía no puede cobrar online. Probá más tarde." with no action.
- **P6 — Panel status (D6-c).** `GET /api/panel/pagos` with capability `payments.access` and the company of the canonical principal; any `empresa_id` input → `400 legacy_tenant_input` (same rule as the other panel APIs). Answers `200 { "configurado": boolean, "live_mode": boolean | null, "estado": "activo" | "inactivo" | null }` and selects only those columns; never the account id, webhook key, ciphertexts or key version. `/panel/payments` shows it in read only ("Pagos configurados (modo real|modo prueba)", "Pagos desactivados", "Pagos no configurados: pedile al operador de la plataforma que los cargue") and drops the disabled "Conectar MercadoPago (próximamente)" button.
- **P7 — Existing behavior.** Every existing payment-attempt response on a configured store is unchanged (`pedido_id_invalido`, `pedido_expirado`, reuse of a ready preference, return URLs, `notification_url`); checkout order creation and the webhook are untouched.
- **P8 — Docs.** README operator section: the private key goes to Vercel Production as `MP_CREDENTIALS_PRIVATE_KEY_V<n>`; rollout order: migration → `keygen` → private key in Vercel Production → load each store's credentials → deploy G6-2.

## Tasks (G6-2)

| ID | Specs | Route | Commit |
|---|---|---|---|
| T5 ✅ | P1 | worker: credentials loader + `scripts/store-payment-credentials.test.mjs` | `5a374cb` |
| T6 ✅ | P2, P3, P4, P7 | worker: `intento-pago.ts` + `scripts/payment-attempt-api.test.mjs` (two stores, store without credentials, missing key, foreign `mp_user_id`) | `5a374cb` |
| T7 ✅ | P5, P6, P8 | worker: cart message move + panel API + `/panel/payments` + tests + README | `f5bd340`, fix `9afe583` |
| T8 ✅ | P1–P8 | independent verify + suites + review per assess | `docs(odd): record G6-2 verification and review` |

## G6-3 implementation specs (specs only; implementation not yet authorized)

Scope: one webhook route per store, preferences pointing to it, and the existing route pinned to Raeyz for preferences created before the switch. No migration (G6-1 already added the columns). Local only until a separate decision.

Evidence (`feat/mercadopago-preferences-per-store` `e6b036d`): `src/pages/api/webhooks/mercadopago/index.ts` (1038 lines) reads `MERCADOPAGO_ACCESS_TOKEN`/`MERCADOPAGO_WEBHOOK_SECRET` (`:125-126`), verifies the signature (`:231-400`, max age 300 s, future skew 30 s), registers the receipt (`:493`), fetches the payment with the global token (`:472-491`) and loads the attempt **by id only** (`:796`, `:846`) before `procesar_notificacion_intento_pago` (`:898`). **No test executes this handler** (only static source checks in `checkout-idempotency.test.mjs`), so G6-3 starts by pinning today's behavior.

- **W1 — Characterize first.** Before changing behavior, a new `scripts/mercadopago-webhook-api.test.mjs` loads the real handler with mocked Supabase and `fetch` and pins today's responses: method and rate limit, invalid/stale/future signature → 401, duplicate delivery → absorbed, payment without `external_reference` (e.g. an in-store Point sale) → absorbed, unknown attempt → absorbed, approved → RPC called once, dev bypass and lookup fallback off when `NODE_ENV=production`.
- **W2 — Shared core.** The processing moves to `src/lib/mercadoPagoWebhook.ts`, parameterized by the store context `{ empresaId, mpUserId, liveMode, accessToken, webhookSecret, previousWebhookSecret, acceptUnstampedAttempts }`. Both routes use it; the W1 tests keep passing unchanged.
- **W3 — Per-store route** `src/pages/api/webhooks/mercadopago/[webhookKey].ts`:
  1. `webhookKey` not matching `^[A-Za-z0-9_-]{43}$` → `404`, no database read; unknown key → `404`, nothing written.
  2. Row `inactivo` → the signature is verified with the store's secrets first (the receipt's `verification_mode` is `signature`, so no receipt exists for an unauthenticated delivery); valid → receipt with `empresa_id`, then `200 { absorbed: true, reason: "tienda_inactiva" }`; invalid → `401`; secrets that cannot be decrypted → `200 tienda_inactiva` with no receipt and no retry. The payment is never fetched (refined at L31).
  3. Decrypt the row's secret and token with `MP_CREDENTIALS_PRIVATE_KEY_V<key_version>`; any failure → `503` with `Cache-Control: no-store` (Mercado Pago retries), nothing else written.
  4. Signature verified with the store's secret, or with `previous_webhook_secret_enc` while `previous_secret_valid_until` is in the future; otherwise `401`.
  5. Receipt registered with `empresa_id` (existing duplicate guards) **before** any absorb decision, so every authenticated delivery is auditable. (Refines the design order, which prechecked the body before the receipt.)
  6. Body `user_id` / `live_mode` different from the row → absorbed `cuenta_no_coincide`.
  7. Payment fetched with **this store's** token; a payment of another account fails to fetch → absorbed. Fetched `collector_id` ≠ `mp_user_id` or `live_mode` mismatch → absorbed `cuenta_no_coincide`.
  8. Attempt loaded by `id = external_reference` **and** `empresa_id = store` **and** `mp_user_id = row.mp_user_id`; no match → absorbed `intento_de_otra_tienda`. Then the RPC, unchanged.
- **W4 — Preferences point to the store's route.** `notification_url = ${APP_BASE_URL}/api/webhooks/mercadopago/<webhook_key>`; the credentials loader also reads `webhook_key` (never returned to the client or logged).
- **W5 — Legacy route pinned to Raeyz.** `POST /api/webhooks/mercadopago` (no key) serves preferences created before W4. It uses the store named by `MP_LEGACY_WEBHOOK_EMPRESA_ID` (Raeyz's company id, not a secret): its row's credentials, and it additionally accepts attempts with `mp_user_id null` of that company. Missing variable or row → `503` no-store. `MERCADOPAGO_ACCESS_TOKEN` and `MERCADOPAGO_WEBHOOK_SECRET` are no longer read by any route; the variables stay in Vercel until the sunset (D6-b) only as a rollback path.
- **W6 — Logs.** No token, secret, ciphertext, `webhook_key` or private key in any log line; trace lines carry `empresa_id`.
- **W7 — Two-store test matrix** (mocked Mercado Pago, no network): every case of the sandbox table above, plus malformed and unknown keys, inactive store, decryption failure, previous secret inside and after its window, legacy route with an unstamped Raeyz attempt (processed) and with an attempt of another store (absorbed), legacy route without its variable (503).
- **W8 — Docs.** Runbook: set `MP_LEGACY_WEBHOOK_EMPRESA_ID` in Production, configure each store's webhook URL and secret in its Mercado Pago application, single production window for G6-1 + G6-2 + G6-3, and the sunset of the global variables. README operator section updated.

## Tasks (G6-3)

| ID | Specs | Route | Commit |
|---|---|---|---|
| T9 | W1 | characterization tests of the current handler (must pass on today's code) | `13ca6cd` |
| T10 | W2, W3, W6 | shared core + per-store route + two-store matrix | `908e5a7` |
| T11 | W4, W5 | preferences to the store route + legacy route pinned to Raeyz | `29bff15` |
| T12 | W7, W8 | remaining matrix cases, runbook and README; independent verify + review per assess | — |
| T13 | W3.5, W3.7 | retryable failures must stay retryable: duplicate of a non-terminal receipt is reprocessed; fetch 404/403 answers 502 instead of absorbing (verifier finding 1, 2) | `f794cee` |

| T14 | W3.5, W3.8, W7 | guarded real local Supabase receipt uniqueness/concurrency and company/account filter checks; no schema or production changes | `9472f3d` |

## Log

- **L1** (user, 2026-11-02): "Autorizo el merge del PR #50, adoptar D1 (credenciales cifradas por comercio) como decisión arquitectónica y preparar Gate 6 exclusivamente como documentación y diseño." … "P1 y la implementación de Gate 6 quedan pendientes de autorización. Sin cambios productivos adicionales."
- **L2** (evidence): PR #50 merged as `2550b83`; production deploy Ready, app code unchanged (`git diff 8dcc3da 2550b83 -- src scripts supabase` empty).
- **L3** (correction): an earlier session note said the webhook lookup fallback was not restricted to non-production; `index.ts:128-130` shows it is (`NODE_ENV !== "production"`).
- **L4** (user, 2026-11-02): paused for usage limits after ADR 0003 (`ea8c111`); resumed with "retoma laburo".
- **L5** (user, 2026-11-02): "Decisión: no vamos a contratar Supabase Pro. Continuamos con el plan gratuito." … "Mantenemos la restauración verificable como requisito antes de migraciones de datos sensibles." Dependencies updated; backup/restore/continuity strategy in `docs/operations/respaldo-y-continuidad.md`.
- **L6** (user, 2026-11-02): D6-a "Clave pública (recomendado)"; D6-b "A los 30 días sin tráfico (recomendado)"; D6-c "Sí, solo lectura (recomendado)"; D6-d "Cada comercio, en su cuenta (recomendado)". Implementation still not authorized.
- **L7** (user, 2026-11-02): "ellos tienen su propia cuenta de mercado pago hasta con pos" … "pos de mercadopago el amarillo" (Mercado Pago Point).
- **L8** (user, 2026-11-03): "adelante 1 y 2" — push and PR of the docs branch (#52) and implementation of G6-1 in a local branch, test-first. Branch `feat/mercadopago-credentials-store`, stacked on `docs/verified-restore-procedure` (`ebb5763`).
- **L9** (worker, 2026-11-03): T1 (C1, C4) done. RED: `scripts/mercadopago-credentials-db.test.mjs` against the local DB with the table absent, 6/6 failing on `relation "public.empresa_mercadopago" does not exist`. Migration `20261103120000_mercadopago_per_store_credentials.sql` applied with `docker exec ... psql -f` and repaired with `supabase migration repair --status applied 20261103120000 --local`. GREEN: 7/7 (added the end-to-end case under T3, below) covering exact grants (anon/authenticated none, service_role select-only, insert/update/delete denied through supabase-js), RLS enabled+forced with zero policies, every check constraint (`mp_user_id`, `webhook_key` format, `v1:` prefixes, `key_version`, `estado`, the previous-secret pair) rejecting with no row written, `unique (mp_user_id, live_mode)` allowing the same account once live and once test, the FK blocking deletion of a company with a row, and the new nullable columns on `intento_pago`/`webhook_recepcion_mp` leaving existing rows untouched. Table left empty after the run (verified).
- **L10** (worker, 2026-11-03): T2 (C2) done. RED: `scripts/mercadopago-credentials.test.mjs` against the absent module, `ERR_MODULE_NOT_FOUND`. `src/lib/mercadoPagoCredentials.ts` implements X25519 + HKDF-SHA256 + AES-256-GCM sealing exactly as specified. GREEN: 10/10, stable across 20 repeated runs after fixing a flaky tamper case (flipping the *last* base64url character of a part sometimes lands on unused padding bits and silently fails to change the decoded bytes; fixed by XOR-flipping the first decoded byte instead).
- **L11** (worker, 2026-11-03): T3 (C3, C5) done. RED: `scripts/mp-credentials-cli.test.mjs` against the absent `scripts/lib/mp-credentials.mjs`, `ERR_MODULE_NOT_FOUND` (verified by temporarily moving the implementation aside and restoring it). GREEN: 15/15 against `scripts/lib/mp-credentials.mjs` (`parseArgs`, `runKeygen`, `runSet`, injectable fetch/SQL-runner/stdin/fs). The real `supabase db query --local --output-format json` prints its error JSON (including the violated constraint name, e.g. `empresa_mercadopago_pkey`) on **stdout**, not stderr, with exit code 1 — confirmed against the local database and used to map `credenciales_ya_configuradas` / `cuenta_ya_asociada`. Added one end-to-end case to `scripts/mercadopago-credentials-db.test.mjs` running the real `set --target local` (real `supabase db query --local`, a key pair generated in the test, a mocked `fetch`): the row exists with ciphertexts that open with the private key, and a second `set` for the same company exits `credenciales_ya_configuradas` with the row unchanged. npm script `mp:credentials` added; manually verified it exits 2 with no arguments. README "Mercado Pago credentials (operator)" section added.
- **L12** (worker, 2026-11-03): T4 partial. `pnpm exec tsc --noEmit --incremental false` clean; ESLint on the six changed/added files clean (after removing one unused import); `git diff --check` clean. All three new suites green (7/7, 10/10, 15/15). Pure suites (`ls scripts/*.test.mjs | grep -vE -- '-db\.test|bootstrap-instance'`, 24 files): 392/392. DB suites run sequentially — `checkout-availability-db` 7/7, `checkout-idempotency-db` 3/3, `order-operations-db` 8/8, `catalog-pending-order-guard-db` 23/23, `storefront-tenant-db` 2/2, `mercadopago-credentials-db` 7/7 — no regressions. Independent verification by another worker/session and native review still pending; nothing committed, pushed, or applied beyond the local database.
- **L13** (2026-11-03, T4): independent `gentle-ai-verify` (task `mw0ldzkf-1-b7m3`) on `ebb5763..b405f63`: C1–C5 PASS, no BLOCKER or WARNING; reran the three new suites (10/10, 15/15, 7/7, table empty afterwards), `tsc` clean; checked live: RLS enabled and forced with 0 policies, grants (service_role select only), FK `on delete restrict`, 11 constraints; no real network calls; unrecognized `supabase db query` errors exit 1 (`insert_failed`), never success. Orchestrator spot check: `sqlLiteral` doubles single quotes (enough with `standard_conforming_strings`), numeric values validated as integers, the SQL file holds only ids and ciphertexts and is removed in a `finally`. SUGGESTIONS (not fixed): parse the `supabase db query` JSON error instead of matching constraint names in the text; the temporary directory is not removed if `chmod` fails before the `try` (it is still empty).
- **L14** (2026-11-03, native review): `gentle_review assess` on `ebb5763..b405f63` (10 files, 1429 lines) returned tier **medium**, `reviewDue: false` (`under_budget`). Per the harness rule the native tier wins, so no native review was started; the independent verification covers the risk. A review can still be run on explicit user request.
- **L15** (slice boundary): G6-1 is 1429 added lines over three code commits, above the ~400-line slice; kept as written because the migration, the sealing module and the operator command are one tested unit (the DB test drives the command end to end), and each lives in its own commit for review.
- **L16** (user, 2026-11-03): "seguimos y fg tiene su cuenta de mercadopago de empresa" → "Merge #54 + arrancar G6-2 en local (recomendado)". PR #54 merged as `1fe6514` (deploy Ready, smoke unchanged). Branch `feat/mercadopago-preferences-per-store` from `master`.
- **L17** (decision, ordering): G6-2 keeps `notification_url` on the existing route (the per-store route arrives in G6-3), and once G6-2 is deployed a store without loaded credentials cannot charge, Raeyz included; rollout order recorded in P8.
- **L18** (worker, 2026-11-03): T5 (P1) done. RED: `scripts/store-payment-credentials.test.mjs` against the absent `src/lib/storePaymentCredentials.ts`, `ERR_MODULE_NOT_FOUND`. `loadStoreMercadoPagoCredentials` implemented exactly per P1 (reads only `mp_user_id, live_mode, access_token_enc, key_version, estado`, filters by `empresa_id`, fails closed on no/inactive row (409), read error / missing `env.MP_CREDENTIALS_PRIVATE_KEY_V<key_version>` / `openCredential` failure (503 with `reason`), never reads `MERCADOPAGO_ACCESS_TOKEN`, never returns the ciphertext or key). GREEN: 10/10, using real key pairs and `sealCredential`/`openCredential` from G6-1, including the AAD-mismatch (ciphertext sealed for another store) case.
- **L19** (worker, 2026-11-03): T6 (P2, P3, P4, P7) done. RED: extending `scripts/payment-attempt-api.test.mjs` with two-store sealed credential fixtures and `MP_CREDENTIALS_PRIVATE_KEY_V1` (no `MERCADOPAGO_ACCESS_TOKEN` in the test env) against the unmodified handler failed with `Cannot find module '../../../lib/storePaymentCredentials'` (3 pre-existing cases broke because the handler still imported nothing of the sort — confirmed by running before editing `intento-pago.ts`). `intento-pago.ts` now loads store credentials (P1) right after the store-scoped order check and before `crear_intento_pago`: 409/503 as specified, `Cache-Control: no-store` and `[intento-pago] credentials_unavailable` logged only for 503, no RPC and no Mercado Pago call on either failure. `MERCADOPAGO_ACCESS_TOKEN` removed from the module entirely (grep-verified absent); every `createMercadoPagoPreference`/`recoverMercadoPagoPreference`/`reconcileMercadoPagoPreference` call now uses the store's own decrypted token. `intento_pago.mp_user_id` is stamped in the same update that persists a new or recovered preference; a stamped attempt whose `mp_user_id` differs from the current store's answers `409 mercadopago_preference_conflict` with no Mercado Pago call (checked once, after the retry/claim/reconcile dance resolves `intento`, so it also covers reuse); a `null` value is accepted and gets stamped. `notification_url` is untested change (still the shared platform route, per P4/L17). GREEN: 19/19 (13 scenarios, two parametrized over both stores). **Learned**: discriminated unions in this codebase's TS config (`strict: false`) don't narrow on `!result.ok test()`'s negative branch or on `if (x) {...} else {...}`'s else branch for a 3-member union sharing one discriminant value twice — only `result.ok === false` narrows reliably (confirmed with isolated repros against the installed TS 5.7.3); matches the existing convention already used everywhere else in `src/lib` and `src/pages/api`. Also: in the mocked-handler test harness, restoring `process.env` must happen only after the async handler settles, not right after the module loads, because credential lookups now read `process.env` at request time instead of at module-load time; restoring too early silently produced `key_missing` 503s that looked like a logic bug in the handler.
- **L20** (worker, 2026-11-03): T7 (P5, P6, P8) done. RED: `scripts/buyer-checkout.test.mjs` importing the not-yet-exported `checkoutPaymentError` failed with `SyntaxError: ... does not provide an export named 'checkoutPaymentError'`; `scripts/panel-pagos-api.test.mjs` against the absent `src/pages/api/panel/pagos.ts` failed on `ENOENT`. `checkoutPaymentError` moved into `src/lib/buyerCheckout.ts` with every existing code/message/action from `ShoppingCart.tsx`'s local `paymentError` unchanged, plus `pagos_no_configurados`/`pagos_no_disponibles` → the new non-actionable message; `ShoppingCart.tsx` now imports and calls it, with no other change to the component. `GET /api/panel/pagos` follows the `categorias.ts` pattern exactly: `authorizePanelRequest(req, "payments.access")`, `createPanelServiceClient()`, `legacy_tenant_input` for any `empresa_id` in query or body, non-GET → 405, selecting only `live_mode, estado` filtered by the principal's `empresaId`, mapping to `{ configurado, live_mode, estado }` (never the account id, webhook key, ciphertext or key version), a read/service error → generic `500 internal_error`. `/panel/payments` fetches it with the session's bearer token and renders the three read-only states (configured in real/test mode, disabled, not configured) plus a loading/error state; the disabled "Conectar MercadoPago (próximamente)" button is gone. README's "Mercado Pago credentials (operator)" section now names `MP_CREDENTIALS_PRIVATE_KEY_V<n>` and records the G6-2 rollout order and the new error/response contracts. GREEN: `buyer-checkout.test.mjs` 11/11, `panel-pagos-api.test.mjs` 18/18.
- **L21** (worker, 2026-11-03): T8 partial (independent verification and native review still pending). `pnpm exec tsc --noEmit --incremental false` clean; ESLint clean on every touched/added file; `git diff --check` clean. Pure suites (`ls scripts/*.test.mjs | grep -vE -- '-db\.test|bootstrap-instance'`, 27 files): 435/435 (was 392/392 before G6-2; +43 from the three new/extended suites). DB suites run sequentially with `ALLOW_LOCAL_SUPABASE_MUTATIONS=1`: `mercadopago-credentials-db` 7/7, `checkout-availability-db` 7/7, `checkout-idempotency-db` 3/3, `order-operations-db` 8/8, `storefront-tenant-db` 2/2 — no regressions. `grep MERCADOPAGO_ACCESS_TOKEN src/pages/api/ecommerce/intento-pago.ts` empty; the same grep against `src/pages/api/webhooks/mercadopago/index.ts` still finds it twice, unchanged. Nothing committed, pushed, or applied beyond the local database; the webhook handler was not touched.
- **L22** (2026-11-03, T8): independent `gentle-ai-verify` (task `mw0md6y8-3-cef8`) on `1fe6514..933741c`: P1–P8 PASS, no BLOCKER or WARNING (reran store-payment-credentials 10/10, payment-attempt-api 19/19, buyer-checkout 11/11, panel-pagos-api 18/18, checkout-idempotency 16/16; `tsc` clean; webhook untouched). It missed the JSX escape bug below. Orchestrator spot check: the foreign-account guard (`intento-pago.ts:511`) runs before every Mercado Pago call (recover `:532`, create `:555`, reconcile `:574`).
- **L23** (native review 1): lineage `review-522618d089860ffe` (tier high, lenses risk + reliability) on `1fe6514..933741c` → `correction_required`: CRITICAL `R1-jsx-literal-unicode-escape` / `R3-jsx-unicode-escape-regression` — `src/pages/panel/payments.tsx` had `\u00XX` escapes inside JSX text (rendered literally), including an existing message (regression). Correction plan 14 lines; RED: new test in `scripts/panel-pagos-api.test.mjs` 18/19 → GREEN 19/19, `tsc`/ESLint clean; committed `9afe583`. The targeted validation could not run: after the session was resumed, facade STATUS projected current changes instead of the committed range (`applicability: unrelated`), and the retained binding was rejected without a model run. `abandon` requires an input the facade rejects, so this lineage remains open in `correction_required`, superseded by review 2.
- **L24** (native review 2, user decision "Revisión nueva del rango corregido"): lineage `review-2daeca53f28b708f` (tier high, lenses risk + reliability) on `1fe6514..9afe583` (12 files, 1157 lines) → **approved**; acknowledgement completed (authority burned). Non-blocking findings, later work: R1-001 WARNING `intento-pago.ts:511-513` (account guard); R1-002 SUGGESTION `intento-pago.ts:265-280` (credentials load); R3-409-no-store-header WARNING `intento-pago.ts:271-280` (the 409 path does not set `Cache-Control: no-store`); R3-null-stamp-unproved WARNING `scripts/payment-attempt-api.test.mjs:466-479` (the null-stamp test does not assert that `mp_user_id` is written). Plus the verifier's SUGGESTION: foreign-account tests for recover and reconcile modes. The provider returned locations and severities only; the readings are the orchestrator's.
- **L25** (slice boundary): G6-2 is about 1150 lines over two code commits plus a correction; kept as one reviewed unit because preferences, cart message and panel status share the same contract, split into separate commits.
- **L26** (user, 2026-11-03: "Corregir las 3 observaciones + push y PR"): follow-ups from review 2 fixed in `959ff19`. RED: `scripts/payment-attempt-api.test.mjs` 19/22 — the two `pagos_no_configurados` cases lacked `Cache-Control: no-store`, and the reuse case with `mp_user_id null` wrote no stamp (a real gap against P3, not only a test gap: a ready reused preference never recorded the account). New foreign-account cases for recover and reconcile passed from the start (the single guard already covered them; now pinned). GREEN: 22/22; payment suites 78/78; pure 439/439; `mercadopago-credentials-db` 7/7, `checkout-idempotency-db` 3/3; `tsc`, ESLint, `git diff --check` clean. Fix: no-store on every credentials failure; conditional stamp `update … .is("mp_user_id", null)` in the reuse path, 409 `mercadopago_preference_conflict` if it does not apply. `gentle_review assess` on `dff1bf7..959ff19` (2 files, 40 lines): medium, no review due (`under_budget`).
- **L27** (user, 2026-11-03: "si, adelante" to: docs PR of the rollout runbook, then G6-3 specs): PR #57 opened (runbook). G6-3 specified (W1–W8, T9–T12) on branch `feat/mercadopago-webhook-per-store`, stacked on G6-2 (`e6b036d`). Implementation not yet authorized. Recommendation recorded: a single production window for G6-1 + G6-2 + G6-3, and a fresh session for the implementation.
- **L28** (user, 2026-11-03): "autorizo" → "G6-3 en una sesión nueva (recomendado)". G6-3 implementation (T9–T12) is authorized, to start in a fresh session from T9 (characterization tests of the current webhook). Local only; no push, merge or production without a separate decision.
- **L29** (user, 2026-11-03): "el dominio aun no lo compramos" and "el stock independiente de la tienda fisica que la de online". Recorded in Dependencies; work continues without waiting for the domain.
- **L30** (worker, 2026-11-05, T9 / W1): `scripts/mercadopago-webhook-api.test.mjs` (71 subtests / 38 tests) pins today's handler with mocked Supabase and `fetch`, handler untouched (`git diff --stat src/` empty). Passes on current code; 14 temporary handler mutations (fallback/bypass in production, stale/future window, duplicate, missing external_reference, unknown attempt, state mapping, RPC twice, rate limit, method, signature compare, secret logged, snapshot id) each made it fail. Pure suites 510/510, `tsc`, ESLint, `git diff --check` clean. Not pinned: `MP_WEBHOOK_DEBUG_FULL`, mixed module-load/per-request env case, payment-id case quirk. Committed `13ca6cd`.
- **L31** (worker, 2026-11-05, T10 / W2, W3, W6): shared core `src/lib/mercadoPagoWebhook.ts`, legacy `index.ts` reduced to a thin route (context with `empresaId`/`mpUserId`/`liveMode` null), new `[webhookKey].ts`, `scripts/mercadopago-webhook-store-api.test.mjs`. RED 0/129 (`ENOENT`), GREEN 151/151; T9 71/71 unchanged; pure suites 661/661; `tsc`, ESLint, `git diff --check` clean. Differential: the legacy route against a `git archive` of the base commit over 49 scenarios (status, body, headers, logs, writes, RPC, fetch) is byte-identical. 31 + 8 mutations on throwaway copies, only two equivalent mutants survived. Spec refinement: the first version recorded a `signature`-mode receipt for an inactive store before any verification (false audit record); corrected test-first so W3.2 verifies first (see W3.2). Decisions beyond the spec: only HTTP 404/403 on the payment fetch are absorbed (`payment_lookup_failed`), 5xx/401/429/network errors answer 502 so Mercado Pago retries (to confirm in the sandbox); missing body/payment account fields count as `cuenta_no_coincide`; a failed key lookup answers 503 `store_lookup_failed` no-store; dev bypass, lookup fallback and the debug-full log do not exist on the store route; the core receives the Supabase client factory and policy by injection. Not verified: real PostgREST (`.or()` filter, new columns) and real Mercado Pago 404/403 (T12). Committed `908e5a7`.
- **L32** (slice boundary): T10 is about 3000 lines (core 1297, route 214, tests 1467), above the ~400-line slice; kept as one commit because the core extraction, the route and the characterization it must keep green are one behavior-preserving unit; the tests are half of it.
- **L33** (worker, 2026-11-05, T11 / W4, W5): the credentials loader also returns `webhookKey` (server only); `intento-pago.ts` sets `notification_url` to `${APP_BASE_URL}/api/webhooks/mercadopago/<webhook_key>`. The legacy `index.ts` is pinned to `MP_LEGACY_WEBHOOK_EMPRESA_ID` through shared helpers moved into the core (`processStoreDelivery`, `openStoreSecrets`, `loadMercadoPagoStoreRow`); unstamped attempts of that company are accepted, others absorbed `intento_de_otra_tienda`; missing variable/row -> 503 `legacy_store_not_configured` no-store. RED 9 (W4) and 18/19 (W5); GREEN `mercadopago-webhook-store-api` 187/187, `mercadopago-webhook-api` 75/75, `store-payment-credentials` 10/10, `payment-attempt-api` 36/36, pure suites 715/715, `tsc`, ESLint, `git diff --check` clean; `grep MERCADOPAGO_ACCESS_TOKEN|MERCADOPAGO_WEBHOOK_SECRET src` empty. The T9 suite changed only where it encoded the removed global-env behavior (fixtures sealed with the old constants, store lookup in `assertNothingTouched`, receipt `empresa_id`, fetch 404/403 absorbed, `payment_not_correlatable` -> `intento_de_otra_tienda`); every other T9 assertion is untouched. Removed dead code: the unscoped lookup, `payment_not_correlatable` and the `MP_WEBHOOK_DEBUG_FULL` block (the operational checklist still mentions it; T12). Pending for T12: `local-env.sample` (no `.env.example` exists), docs that name the global variables (README, ADR 0001/0003, troubleshooting, operational-checklist, checkout-webhook-flow). Committed `29bff15`.
- **L34** (independent verify, 2026-11-05, `gentle-ai-verify` task `mw3mvdec-6-mrfz`) on T9-T11: no BLOCKER; W1-W8 code PASS except WARNINGs. 308/308 tests, `tsc` clean, grep of global vars empty. Finding 1 (high, pre-existing since `13ca6cd`): the receipt is inserted before fetch/attempt/RPC and the unique index on `x_request_id`/`provider_event_id` ignores `estado`, so a retry after 502/500/409 is answered 200 `duplicate_delivery` and the payment is lost; the "so Mercado Pago retries" rationale of L31 does not hold. Finding 2: absorbing fetch 404/403 and strict account-field checks can lose a delivery permanently on an unverified assumption. Finding 3: receipt uniqueness is global, not per store (needs a migration; recorded as follow-up, not fixed here). Finding 4: T9 edits broader than L33 stated (502 test now upstream 500 and no upstream body in `detail`, fixtures gained `user_id`/`live_mode`/`collector_id`, the no-company-filter test became the W5 filter test, mock gained `.or()`, rate-limit/405 count one store lookup). Findings 5-7 low: legacy `MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS` NaN quirk, DB error text in authenticated 500 `detail`, unsigned body payment id. Decision: T13 fixes findings 1 and the 404/403 half of 2 without a migration.
- **L35** (worker, 2026-11-05, T13): a delivery that hits the receipt unique index now reads the existing receipt (by the collided column, scoped to the store's `empresa_id`): `procesado`/`absorbido` -> 200 `duplicate_delivery`; `recibido`/`error` -> reprocessed on the existing receipt (no second insert, RPC once, receipt terminal); another empresa, null empresa, or unreadable -> absorbed as duplicate. Every 502/500/409 path already left `error`; fetch 404/403 no longer absorbed (`payment_lookup_failed` removed), answering 502 (deliberate trade-off: a foreign payment id is retried until Mercado Pago gives up rather than risking a permanent loss). Found while implementing: the receipt update used the delivery's own `x_request_id`, wrong when the collision was on `provider_event_id`; now uses the existing receipt's. RED 107/358, GREEN 104/104 + 254/254, pure suites 811/811, `tsc`, ESLint, `git diff --check` clean; 6 mutations killed. Not pinned: concurrent deliveries (relies on the idempotent RPC), real PostgREST, a transient receipt read failure absorbs the duplicate (logged `absorb_read_failed`). Verifier finding 3 (global receipt uniqueness across stores) stays open as a follow-up needing a migration. Committed `f794cee`.

- **L36** (native review, 2026-11-05): the full G6-3 range was refused before authority creation (`lens_context_budget_exceeded`). User selected smaller ranges and said "reintenta". The reduced T13 candidate (target `sha256:ef00632ab2131a82ba632f09976c958f5f621add950264b5a211896fca17c67e`, base tree `66c36f1e493c1909f4bcaf9e0a7bcacc3d8540da`, candidate tree `29e33994a37367c909e3789bc156f27e734e041b`, 8 files / 981 changed lines) passed four lenses: risk, resilience, readability, reliability. Lineage `review-6f129ef644895e2c` APPROVED; exact acknowledgement completed, authority burned. Non-blocking advisory findings only: `R3-001` (reliability) `src/lib/mercadoPagoWebhook.ts:954-958`, `R4-001` (resilience) `:947-948`, both WARNING, separate later work. This approval covers only T13, not the complete G6-3 implementation. Other slices, real PostgREST/concurrency checks, Mercado Pago sandbox evidence and the PR #57 runbook remain pending. Nothing pushed or deployed.

- **L37** (native review continuation): user "adelante" authorized isolated review slices. T11 `86ce9b1..29bff15` in registered `.review-worktrees/g6-3-t11`: lineage `review-39171c131b651c95`, target `sha256:77bb401b297893685ed461aa1cb9fe9ca8af2065465668ecae6bef33acb6a45a`, three lenses risk/resilience/reliability, APPROVED and exact acknowledgement burned authority. T10 `0ab33ee..908e5a7` in registered `.review-worktrees/g6-3-t10`: lineage `review-d78ef25bf2b2df69`, target `sha256:f422ab78e002b8a4a9bc508ef01a3293ae69bc1fc988de20534e0af424d8a14d`, all four lenses, APPROVED and exact acknowledgement burned authority. T10 advisory-only WARNING R3-001 at historical `[webhookKey].ts:200`, R4-001 at :206 remain separate later work, no correction offered. Both isolated ranges fit the native context budget without rewriting history. No source edits, push, deployment or new functional checks in this review continuation. Existing L36 evidence of T13 approval preserved. Next: local DB verification; explorer task mw3sfyb2-1-m4de maps existing harness and missing real-DB checks.

- **L38** (local verification continuation): explorer mw3sfyb2-1-m4de found no real-DB webhook receipt/concurrency tests. T14 adds bounded checks through supabase-js with `loadGuardedLocalSupabase` (explicit mutation opt-in, HTTP 127.0.0.1:55491, matching REST origin, healthy expected Docker DB image and port 55476); scoped fixtures only, cleanup in finally. Characterize current global receipt uniqueness without changing schema; real webhook RPC concurrency remains separate unless covered by the new tests.

- **L39** (T14 verification and fixture recovery): first run failed cleanup (1/7 passed, six cleanup failures: service_role has no receipt DELETE). Eight receipts and six companies remained. User explicitly approved fixture-only local recovery and validation through the tool choice. Parent verified all eight receipt/company pairs, fixture payment markers, receipt state and company labels in a guarded local SQL transaction, removed exactly eight receipts and six companies, verified absent and committed. Corrected suite then passed 7/7 with zero tracked fixtures remaining; checkout-idempotency DB 3/3 and credentials DB 7/7 passed sequentially. Real PostgREST filters: 24 lookups over six unchanged attempts; both eight-way duplicate-insert races had one winner/seven 23505 errors; distinct keys both persisted. Global uniqueness collides across companies (known prelaunch issue). No handler/RPC concurrency test and no Mercado Pago sandbox evidence yet. ESLint and diff check clean; test command documented in README. Characterization adds no production behavior, so no meaningful RED. Commit `9472f3d` (220 lines). Native assess on `58e1857..9472f3d`: medium, reviewDue false (`under_budget`), no native review started for this test-only slice.

- **L40** (explicit user pause): "bien, capaz buscamos un punto de pausa estable y pausamos ya que nos quedan 18% de limite de uso en codex". Stable pause at HEAD `7b1dc85` before this documentation-only checkpoint: T10/T11/T13 native reviews approved and acknowledged; T14 real DB suite 7/7, checkout-idempotency DB 3/3, credentials DB 7/7, isolated fixtures removed. No active jobs, no production changes or push. Global receipt uniqueness remains a confirmed prelaunch issue; investigation finished, implementation/application of a new migration NOT authorized. Recommended next scope awaiting human approval: attributed receipts unique per empresa for both identifiers; separate partial indexes preserve deduplication for empresa_id NULL legacy receipts (ordinary composite uniqueness alone would silently weaken it); scope receipt status updates by empresa_id as well as x_request_id. Require local test-first coverage and review; rollback to global indexes may fail after cross-company duplicate identifiers exist and must never delete records automatically. Mercado Pago sandbox proof and PR #57 runbook still pending. Registered `.review-worktrees/g6-3-t10` and `g6-3-t11` remain intentionally untracked at main root; do not stage or remove them blindly. Resume from this document and Engram, then request the specific local migration authorization; the pause is not that authorization.
