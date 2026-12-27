# Ecommerce

Next.js application backed by Supabase.

## Instance contract

Each deployment has one canonical storefront described by `instance.config.json`:

- `instanceKey`: stable technical namespace;
- `store.name`, `store.slug`, and optional `store.description`;
- `store.assets.logo`, `store.assets.hero`, and `store.assets.favicon` as public asset paths;
- `locale`;
- `currency`, currently restricted to `UYU`.

`src/config/instance.ts` validates that file and exposes the fixed storage contract:

```text
bucket: producto-imagenes
path: empresa/{empresaId}/producto/{productoId}/{imagenId}.{ext}
```

Each instance must provide valid local files for its configured logo, hero, and favicon paths. Asset validation checks the paths, not the file contents.

Secrets and deployment-specific URLs belong in `.env.local`, never in the JSON file. `APP_BASE_URL` is the platform origin: it receives the Mercado Pago webhook and is the trusted origin for panel APIs. The public base of Mercado Pago `notification_url` can optionally be separated from `APP_BASE_URL` with `MP_WEBHOOK_BASE_URL` + `MP_WEBHOOK_ALLOWED_HOSTS` (see Webhook routes). Buyer checkout, payment return URLs, and sign-up redirects use the domain of the store the buyer is on (see Gate 2 tenant domains).

## Local baseline

Use only credentials from the local Supabase stack. Never copy hosted credentials into the local environment.

1. Install the locked dependencies:

   ```bash
   pnpm install --frozen-lockfile
   ```

2. Review `instance.config.json`, then start Supabase locally:

   ```bash
   pnpm exec supabase start
   ```

3. Rebuild an empty local database from migrations:

   ```bash
   pnpm exec supabase db reset --local
   ```

   `supabase/seed.sql` is intentionally empty: a database reset no longer creates a smoke tenant or fixed fixture UUIDs.

4. Create the local environment file:

   ```bash
   cp local-env.sample .env.local
   pnpm exec supabase status -o env
   ```

   Map `API_URL`, `ANON_KEY`, and `SERVICE_ROLE_KEY` to the Supabase variables in `.env.local`. Set local-only credentials for the first admin and smoke users.

5. Bootstrap the configured tenant and first admin:

   ```bash
   pnpm bootstrap:instance
   ```

   The command is idempotent, resolves the tenant by `store.slug`, registers the normalized `APP_BASE_URL` hostname without reassigning collisions, links a real Supabase Auth user as `admin`, and verifies the private product image bucket. It never prints passwords.

6. Optionally create an idempotent demo catalog:

   ```bash
   pnpm seed:optional
   ```

7. Optionally bootstrap local smoke users against the configured tenant:

   ```bash
   pnpm smoke:bootstrap
   ```

8. Run static validation and build:

   ```bash
   pnpm test:instance-config
   pnpm lint
   pnpm build
   ```

For local Mercado Pago testing, first prepare the dedicated key pair in [Local TEST key setup](#local-test-key-setup). It is not needed for admin/catalog work.

To run the development server afterward:

```bash
pnpm dev
```

Open the URL configured in `APP_BASE_URL`.

### Diagnóstico local (solo ejecución humana)

Desde la raíz del proyecto, ejecutá vos este comando; el agente no debe ejecutarlo ni leer `.env.local`:

```bash
ALLOW_LOCAL_SUPABASE_MUTATIONS=1 node scripts/diagnose-local-supabase.mjs
```

Compara únicamente `.env.local` y el entorno efectivo del **proceso de diagnóstico** con el Supabase local protegido (API loopback `55491`, REST coincidente y DB esperada saludable en `55476`). Usa el parser de Next sin cargar otros archivos de entorno. No inspecciona el entorno de un servidor Next **ya iniciado**: la herencia de variables puede ser distinta.

La salida JSON contiene solo booleanos en `archivo` y `proceso_diagnostico`: `url_local` (URL coincide, ignorando `/` final), `clave_presente`, `clave_local` (clave de servicio coincide) y `es_anon` (se usó la clave anon como servicio). Lo esperado en ambos es `true`, `true`, `true`, `false`. Una comparación completa termina con código `0` aun si hay diferencias; un fallo de preparación/lectura/parser termina con `1` y un mensaje genérico, sin detalles sensibles. Compartí solo ese JSON, nunca claves ni contenido del archivo.

El opt-in es obligatorio por el guard existente aunque esta comparación sea de solo lectura: no repara ni edita `.env.local`, configuración o DB. Supabase CLI puede actualizar su caché habitual de metadatos.

## Gate 2 tenant domains

Public collection reads select a company only from the direct Node/Next `Host` header and an exact row in the private `public.empresa_dominio` registry. Query/body/cookie values, `Origin`, `Referer`, `X-Forwarded-Host`, `empresa.slug`, aliases, and localhost are never fallbacks. Buyer write APIs (`POST /api/ecommerce/pedido`, `POST /api/ecommerce/intento-pago`, `PUT /api/ecommerce/mi-cuenta/direccion`) resolve their store the same way: an unknown domain answers `404 tienda_no_encontrada`, a registry failure `503 tienda_no_disponible`, and only an `Origin`/`Referer` of that same store is trusted. Orders use the store of the domain (a different body `empresa_id` answers `400 empresa_no_coincide_con_dominio`), Mercado Pago `back_urls` return to that domain, and sign-up confirmation and Google sign-in return to `<current origin>/auth/callback`. Branding, locale, currency, and auth namespace remain instance-wide; the Mercado Pago webhook URL is per store (see Mercado Pago credentials (operator)).

Roll out in this order:

1. Apply migrations and run `pnpm test:storefront-tenant:db`.
2. Run `pnpm bootstrap:instance`; it registers the normalized `APP_BASE_URL` hostname with a plain collision-safe insert. Register every production, local, preview, alias, and health-check hostname intended to serve the storefront explicitly.
3. Verify through trusted SQL that each hostname has the intended owner and that anon/authenticated roles cannot enumerate the registry.
4. Prove on the actual hosting path that the requested custom domain is preserved as exactly one direct Node/Next `Host`. Do not deploy this v1 if only `X-Forwarded-Host` preserves it.
5. Deploy runtime code, then smoke two mapped hosts, an unknown host (404), conflicting query/forwarding inputs (no tenant change), and an induced registry failure (503 with `Cache-Control: no-store`).

Local two-host probes should avoid wildcard-DNS assumptions:

```bash
curl --resolve tenant-a.localhost:3000:127.0.0.1 -sS -D /tmp/tenant-a.headers \
  -o /tmp/tenant-a.html http://tenant-a.localhost:3000/coleccion
curl --resolve tenant-b.localhost:3000:127.0.0.1 -sS -D /tmp/tenant-b.headers \
  -o /tmp/tenant-b.html http://tenant-b.localhost:3000/coleccion
```

Invalid and unknown hosts intentionally return the generic 404. Registry infrastructure failures return a generic unavailable storefront and log only `[storefront-tenant] lookup_failed` plus the safe normalized hostname. If rollout locks out a valid host, correct its mapping or revert the runtime integration first. Retain the additive registry and Gate 1 isolation for diagnosis; never introduce a slug fallback or reassign a collision with upsert.

## Bootstrap safety

- Run migrations before bootstrap.
- `SUPABASE_SERVICE_ROLE_KEY` is accepted only by local scripts and server-side code.
- An existing admin belonging to another tenant causes bootstrap to fail instead of being reassigned.
- Demo seeding and smoke-user bootstrap reject non-local Supabase URLs.
- Mercado Pago credentials are optional for admin/catalog and local order validation, but each store needs its own row in `public.empresa_mercadopago` before checkout or webhooks can be exercised (see Mercado Pago credentials (operator)).
- Supabase Auth must allow `https://<store domain>/auth/callback` for every store domain (and `${APP_BASE_URL}/auth/callback` locally) in its redirect URLs.

## Mercado Pago credentials (operator)

Gate 6 (`odd/tasks/mercadopago-per-store.md`) stores each store's Mercado Pago access token and webhook secret sealed with the platform's public key in `public.empresa_mercadopago`. The public key seals credentials; only the matching private key can decrypt them. Production private keys belong only in the production runtime after secure provisioning, not on the operator's machine; local testing uses a separate pair (below). The database and a dump alone cannot decrypt credentials. Preference creation and both webhook routes read only that table; no route reads `MERCADOPAGO_ACCESS_TOKEN` or `MERCADOPAGO_WEBHOOK_SECRET` any more.

`keygen` generates a key pair once per `key_version`, outside the repository. The operator must explicitly choose an existing, access-restricted directory outside the checkout; replace the placeholder before running:

```bash
MP_KEY_DIR='/absolute/path/outside/the/repo'
pnpm mp:credentials keygen --out-dir "$MP_KEY_DIR" --key-version 1
```

Prints the public and private PEM paths (modes `0644`/`0600`) and refuses to overwrite either file. The private key is supplied to the appropriate server runtime as `MP_CREDENTIALS_PRIVATE_KEY_V<n>` (one env var per `key_version`, e.g. `MP_CREDENTIALS_PRIVATE_KEY_V1`). Never commit private keys or put them in client-visible variables. Keep local TEST and production pairs separate; never reuse production keys locally.

`set` loads one store's credentials, reading the token and the webhook secret from stdin (never as flags or environment variables):

```bash
printf '%s\n%s\n' "$ACCESS_TOKEN" "$WEBHOOK_SECRET" | pnpm mp:credentials set \
  --empresa <empresa-uuid> --mode live --key-version 1 \
  --public-key-file /path/outside/the/repo/mercadopago-credentials-v1.public.pem \
  --target local
```

Use `--target linked --project-ref <ref>` for a linked project (not authorized for production in this gate). The command verifies the token against `GET /users/me` (Uruguay site, `MLU`), seals both values, and writes one row through the SQL runner; it never accepts a credential already configured for the store (`credenciales_ya_configuradas`) or a Mercado Pago account already attached to another store (`cuenta_ya_asociada`). Success prints only the company id, `mp_user_id`, `live_mode`, `key_version`, and `Webhook path: /api/webhooks/mercadopago/<webhook_key>`. That is the only time the command shows the key (there is no subcommand that prints it again; the other source is the `webhook_key` column of the store's row, read through the operator's SQL path), so record it when loading the store.

### Existing-row TEST replacement

For an existing row, use the separately guarded `inspect-test`, `rotate-test`,
`switch-seller-test` and `restore-test` procedures in
[Controlled credential replacement](docs/integrations/mercadopago/credential-replacement.md).
They are **local TEST only**, require explicit seller/state expectations, preserve
history/key version, and save sealed rollback material outside the repository.
They do not renew the exposed webhook route: that requires a separate human
choice and reviewed operation. No agent credential/DB execution or production
activation is authorized by these instructions.

### Local TEST key setup

After the [local baseline](#local-baseline) environment setup, run the `keygen` command above with a directory dedicated to local TEST keys. No seller access token or webhook secret is needed to prepare this pair. Keep both generated files outside the repository and the private file owner-readable only (`0600`).

`local-env.sample` does not include the private-key variable. Instead of embedding the PEM in `.env.local`, start the server from the same Bash session with the file's contents injected into its environment:

```bash
MP_CREDENTIALS_PRIVATE_KEY_V1="$(< "$MP_KEY_DIR/mercadopago-credentials-v1.private.pem")" pnpm dev
```

This replaces the plain `pnpm dev` step for local payment testing. Run it with shell tracing disabled (`set +x`); do not print or log the variable. Quoted Bash substitution preserves the PEM's internal newlines (it drops trailing newlines); the runtime expects PEM text, not a file path or literal `\n` escapes. No dotenv escaping is required. Restart with this assignment whenever starting a new server process.

Use the matching `mercadopago-credentials-v1.public.pem` with `set --key-version 1`; the stored version selects `MP_CREDENTIALS_PRIVATE_KEY_V1`. If choosing another version, change the filenames, `--key-version`, and environment suffix together.

Later, when the seller's actual TEST access token and webhook signing secret are available, use the existing `set` stdin procedure above with **`--target local --mode test`**, the local store UUID, and this pair's public-key file. That step contacts Mercado Pago and writes the local database; key preparation alone does neither and does not enable checkout. `--mode test` sets the stored mode; an `APP_USR` token prefix does not establish live mode. Follow the webhook instructions below when exercising real test deliveries.

### Webhook routes

- **Per-store route:** `POST ${APP_BASE_URL}/api/webhooks/mercadopago/<webhook_key>`. Preferences created by `POST /api/ecommerce/intento-pago` already carry it as `notification_url`. Configure the same URL and the signing secret you loaded with `set` in that store's own Mercado Pago application (each store owns its application; the operator never signs in to a store's account). The route verifies the signature with that store's secret, fetches the payment with that store's token, and only updates payment attempts of that store whose `mp_user_id` matches.
- **Legacy route:** `POST ${APP_BASE_URL}/api/webhooks/mercadopago` (no key) serves preferences created before the per-store route existed and their late notifications. It acts as one explicitly pinned store, the company in `MP_LEGACY_WEBHOOK_EMPRESA_ID` (Raeyz's company id, not a secret): that store's row verifies and fetches, and attempts of that company without `mp_user_id` are accepted. Attempts of any other company are absorbed.
- **Optional webhook base:** `MP_WEBHOOK_BASE_URL` + `MP_WEBHOOK_ALLOWED_HOSTS` form an optional pair for `POST /api/ecommerce/intento-pago`. When `MP_WEBHOOK_BASE_URL` is unset, `notification_url` keeps using normalized `APP_BASE_URL` unchanged (the allowlist is ignored). When set, it must be a strict `https://` origin (no credentials, port other than 443, path, query, or hash; no IP literals or `localhost`/`*.localhost`) whose hostname matches exactly, case-insensitively, an entry of the comma-separated bare hostnames in `MP_WEBHOOK_ALLOWED_HOSTS`; wildcards and suffix matching are rejected, and any invalid or empty allowlist entry invalidates the whole list. An empty, whitespace-only, invalid value, or missing/invalid allowlist fails closed with `500 server_misconfigured` before payment-attempt work. The override changes only `notification_url` for NEW preferences; per-store and legacy webhook routes and signature validation are unchanged.
- **Error contracts:**
  - per-store route: `404` for a key that is malformed or unknown (a malformed key does not touch the database); `401 invalid_webhook_signature` for a bad, stale, or future signature; `503` with `Cache-Control: no-store` when the store lookup fails (`store_lookup_failed`) or its secrets cannot be decrypted (`credentials_unavailable`), so Mercado Pago retries;
  - legacy route: the same, plus `503 legacy_store_not_configured` (no-store) when `MP_LEGACY_WEBHOOK_EMPRESA_ID` is missing or invalid, or the company has no row;
  - an inactive store (`estado = 'inactivo'`) never fetches or processes a payment: an authentic payment delivery answers `200` absorbed as `tienda_inactiva`, an unauthenticated one `401`; undecryptable secrets of an inactive store also answer `200` absorbed, without retry;
  - other absorbed deliveries answer `200`: `cuenta_no_coincide` (the notification's or payment's seller account or `live_mode` differs from the store's), `intento_de_otra_tienda` (no attempt of that store matches `external_reference`), plus the existing `duplicate_delivery`, `payment_without_external_reference`, and `payment_status_ignored`;
  - retryable failures answer non-`2xx` and leave the delivery's `webhook_recepcion_mp` receipt unfinished (`estado` `recibido` or `error`): `502 payment_lookup_failed` for every payment fetch failure (`404` and `403` included, because a just-created payment can be invisible for a moment; a payment id of another account therefore keeps answering `502` until Mercado Pago gives up), `500` for a receipt, attempt read, attempt update or RPC failure, and `409` when the RPC does not consolidate an approved payment. Mercado Pago's retry of such a delivery finds the unfinished receipt and is processed again (the RPC is idempotent). A receipt in `procesado` or `absorbido` is final: its retries answer `200 duplicate_delivery` without touching anything, as does a duplicate whose receipt belongs to another company or cannot be read.
- **Dev bypass:** `MP_WEBHOOK_DEV_MODE` and `MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK` exist only on the legacy route and never apply when `NODE_ENV=production`; the per-store route has neither.

### Local database verification

Run `ALLOW_LOCAL_SUPABASE_MUTATIONS=1 pnpm run test:mercadopago-webhook:db` against the guarded local Supabase instance only. It creates isolated fixtures and verifies receipt persistence, duplicate-insert races, and company/account filters through PostgREST, then removes its fixtures. Receipt cleanup uses local Docker/Postgres because `service_role` has no receipt DELETE privilege. It verifies that receipt identifiers can coexist across companies and the legacy NULL-company scope, while concurrent inserts of the same identifier within each scope have exactly one winner. It does not test concurrent handler deliveries or the notification-processing RPC.

For full-handler concurrency, run `ALLOW_LOCAL_SUPABASE_MUTATIONS=1 pnpm run test:mercadopago-webhook:processing:db`. This executes the public `[webhookKey]` handler with real local credential/receipt/attempt reads and writes and the real payment-processing RPC; only Mercado Pago payment HTTP is mocked with deterministic approved responses. Six concurrent deliveries with identical keys, then distinct event/request keys, verify one stock deduction and paid-order consolidation, symmetrically across two companies. The harness requires the guarded loopback Supabase instance/container, generates fresh sealed test credentials without reading `.env`, and awaits all deliveries before cleanup (including on failure). Exact fixture identifiers scope cleanup; local Postgres is used only for credential setup/removal and receipt removal, with zero remaining resources checked afterward. This is not Mercado Pago sandbox proof: real test-account payment creation, provider signatures/delivery and retries still require separate sandbox verification.

### Production rollout

G6-3 ships in a second production window, after G6-1 and G6-2 are live (`docs/operations/salida-mercadopago-por-comercio.md`); the step-by-step procedure is `docs/operations/salida-mercadopago-webhook-por-comercio.md`, and it is blocked until the FG Herramientas sandbox purchase is recorded. Inside the G6-3 window there is no intermediate deploy, because preferences point to the per-store route as soon as the new code is live and the legacy route needs its pinned store. Full order across both windows: apply **both** `20261103120000_mercadopago_per_store_credentials.sql` and `20261110120000_mp_webhook_receipt_store_isolation.sql` → `keygen` → put the private key in Vercel Production as `MP_CREDENTIALS_PRIVATE_KEY_V<n>` → load each store's credentials with `set` (Raeyz's row must belong to the same Mercado Pago account as the global token) → set `MP_LEGACY_WEBHOOK_EMPRESA_ID` in Production → deploy → configure each store's webhook URL and secret in its Mercado Pago application.

**Receipt isolation:** the receipt migration replaces the global unique indexes with `ux_mp_webhook_recepcion_x_request_id_empresa` and `ux_mp_webhook_recepcion_provider_event_id_empresa` (unique per `empresa_id`), plus the corresponding `_legacy` indexes for rows whose `empresa_id IS NULL`. NULL-company rows remain deduplicated within that separate legacy scope; they are not attributed or backfilled. Both routes read and update receipts only for their resolved company. Index names retain the old identifier prefixes so duplicate classification works with either schema.

**Safe receipt rollback:** first detect global duplicates of each non-NULL identifier across all rows (`GROUP BY x_request_id` and `GROUP BY provider_event_id`, each with `HAVING count(*) > 1`). Refuse rollback if either check finds duplicates; never delete receipts or backfill companies automatically. With no duplicates, use one transaction to recreate **both old global unique indexes** (`ux_mp_webhook_recepcion_x_request_id` and `ux_mp_webhook_recepcion_provider_event_id`, the latter excluding NULL event ids) **before** dropping any of the four new indexes. A failed unique-index creation must abort the transaction and retain the scoped protection; preflight alone does not protect against concurrent inserts. This is an operator plan, not authorization to apply anything to production; this block was applied and tested only locally.

From then on, `POST /api/ecommerce/intento-pago` reads only the requesting store's row in `public.empresa_mercadopago`: a store without active credentials gets `409 pagos_no_configurados` before any payment attempt is created, and a store whose row cannot be decrypted (missing key, wrong `key_version`, tampered ciphertext) gets `503 pagos_no_disponibles`. `GET /api/panel/pagos` (capability `payments.access`) exposes only `{ configurado, live_mode, estado }` for the caller's own company.

`MERCADOPAGO_ACCESS_TOKEN` and `MERCADOPAGO_WEBHOOK_SECRET` stay in Vercel only as a rollback path (reverting the code returns to them; no current route reads them). Sunset (D6-b): after 30 days without legacy-route traffic, remove both variables from Vercel, then remove the legacy route in a later commit.
