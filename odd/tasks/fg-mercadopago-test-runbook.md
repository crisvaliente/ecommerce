# FG Mercado Pago TEST runbook (local only)

## Current checkpoint — successful fresh TEST purchase (2026-12-15)

**Fresh FG checkout succeeded through the signed webhook; Gate 6 and production remain open.** This session evidence supersedes older pending/stopped claims below only where stated here.

- New order `c80d87f1-7d3a-4646-933b-5dd6f69a4252`, provider payment `195514478234`, total **34 UYU**. Parent's direct repeatable-read READ ONLY baseline: order `pendiente_pago`, unconsolidated and within original validity; attempt `iniciado`, preference present, current seller matches; `Hola` published, no variants, stock **33**.
- Human provider-screen evidence: Mastercard TEST payment credited for 34 UYU. HTTPS return on `fg.tiendaro.com/checkout/resultado` showed the correct new order, **Pago confirmado**, actual state `pagado`, total 34. No screenshots or private buyer data are retained here.
- Parent's direct postpayment READ ONLY check exited **0**: order `pagado`, consolidated to the exact approved attempt, not stock-blocked; attempt `aprobado`, `external_id` matches that provider payment, current seller matches. FG-attributed receipt `procesado`, `detalle=intento_aprobado_y_consolidado`, `verification_mode=signature`; stock **32**. This new order has **zero recovery proofs**: normal webhook consolidation, not privileged recovery.
- The earlier recovered purchase's **34→33** stock change is separate and was never reapplied; this fresh purchase accounts for **33→32** only. No cart-clear verification, live redelivery/idempotence/concurrency run, or tenant-wide unchanged-stock fingerprint was captured for this new run. Do not infer those results from payment success.
- Runtime checkpoint: Next on `127.0.0.1:3000` and the existing tunnel remain running; HTTPS FG root, collection and auth/login, plus platform auth/login, returned **200**. GET reachability is not additional webhook acceptance evidence.
- No further payment, recovery, service operation or production action is required by this checkpoint. The prior exposed TEST credential/webhook-route waiver remains temporary, not remediation. See [Gate 6 closure and publication boundaries](mercadopago-per-store.md#current-checkpoint--gate-6-closure-and-publication-2026-12-15) for the remaining bounded work; no new test rounds or publication are authorized here.

Objective: complete one simulated purchase for FG at `fg.localhost` using Mercado Pago TEST credentials owned by the FG owner and a temporary HTTPS tunnel.
Branch `feat/mercadopago-webhook-per-store`, baseline `d7dc054`. No production, real charges, push or merge. Agent never reads `.env*` or the key directory; every secret step is human-run.

## Specs
- **S1** — User: "Preparar Mercado Pago de PRUEBA y el callback HTTPS para completar una compra simulada."
- **S2** — User: "La aplicación debe quedar bajo su cuenta/control, con acceso de colaborador si corresponde. No usar credenciales productivas personales ni de Raeyz."
- **S3** — User: "No pedir contraseñas, tokens ni códigos por chat."

## Tasks
- **T1 [S2]** — blocked; FG owner creates the Developers application from a PC (planned for the next day) and then the test sellers/buyer from it.
- **T2 [S1]** — pending; named Cloudflare tunnel on `app.tiendaro.com` (operator) and a store host for FG return URLs in `empresa_dominio` (local write, needs explicit approval).
- **T3 [S1,S3]** — pending; human runs `mp:credentials set --mode test` for FG; human restarts Next with `APP_BASE_URL=<tunnel origin>` and `MP_CREDENTIALS_PRIVATE_KEY_V1`.
- **T4 [S1]** — pending; register the per-store webhook URL in the owner's application and run one approved-card purchase; verify order, attempt, stock and receipt.

## Prerequisites (owner side)
1. Developers account verified from a PC; application created under the owner's account (collaborator access if needed).
2. TEST seller account for Uruguay (`site_id` must be `MLU`, the CLI rejects others) and one TEST buyer.
3. From the application: TEST access token and webhook secret. Never paste them in chat.

## Domains (ADR 0002)
- **Platform domain:** `tiendaro.com`, bought by the operator on 2026-11-12 in its own new Cloudflare zone (not the `raeyz.com` zone). Hosts panel, admin login and webhooks. Never registered in `empresa_dominio`.
- **FG store domain:** `fglacasadelaherramienta.com`, to be registered by the FG owner under his own account. Registered in `empresa_dominio` for FG only after his domain exists.
- `raeyz.com` is not touched: its Access, rate-limit and Bot Fight rules stay as they are.

## Procedure
1. Keys: the local TEST key pair already exists; the server already runs with `MP_CREDENTIALS_PRIVATE_KEY_V1`.
2. Cloudflare (operator, in the `tiendaro.com` zone): create a named tunnel to `http://localhost:3000` and route a platform host such as `app.tiendaro.com` to it. No Access policy on that zone for the webhook path.
3. Store host for the buyer return: choose one of (a) a test host of FG under `tiendaro.com` such as `fg.tiendaro.com`, routed through the same tunnel and registered in `empresa_dominio` for FG, or (b) a test subdomain of `fglacasadelaherramienta.com` once the owner has it. Requires explicit local DB approval. Do not use `bootstrap:instance`.
4. Credentials (human): `printf '%s\n%s\n' "$TOKEN" "$SECRET" | pnpm mp:credentials set --empresa 34f72f79-8a9c-44a9-aa4f-a881a354f3a2 --mode test --key-version 1 --public-key-file <public key> --target local`. Record the printed `Webhook path:`; it is shown only once.
5. Restart Next with `APP_BASE_URL=https://app.tiendaro.com`. Open the panel through the platform host (the panel trusts only `APP_BASE_URL` and dev localhost origins).
6. In the owner's application, set the notification URL to `https://app.tiendaro.com/api/webhooks/mercadopago/<webhookKey>`.
7. Buy with the TEST buyer and an approved test card.

## Expected results
- Checkout creates an `intento_pago` and a preference with `notification_url` per store and back_urls on the tunnel host.
- Webhook arrives with `live_mode: false`; attempt `aprobado`, order `pagado` consolidated, stock deducted once, receipt scoped to FG.
- Before credentials: 409 `pagos_no_configurados` (already observed, order `fd1fcc4b-2cbf-40db-bcb2-7772cd5ed6bf` pending).

## Open points
- Does Mercado Pago accept `http` back_urls (not needed with the tunnel)?
- Default of `empresa_mercadopago.estado` unverified; checkout requires `activo`.
- Panel origin vs `APP_BASE_URL` (see step 5).
- Full two-seller matrix of `mercadopago-per-store.md` (lines 119-148) still pending; this runbook covers only the FG approved-card case.

## Log
- **L1** — User: "Retomamos el proyecto ecommerce para FG Herramientas." Owner could not enter Developers from mobile; user: "el dijo que mañana prueba desde una pc, por mientras nosotros entonces podemos ir configurando eso te parece?"
- **L2** — Explorer `mwcwzp2j-1-tyhh` mapped the flow (read-only): webhook URL built in `src/pages/api/ecommerce/intento-pago.ts:338`; back_urls from store hostname `:341-351`, `src/lib/storeRequest.ts:81-86`; origin allowlist `src/lib/apiSecurity.ts:39-50`; CLI `scripts/lib/mp-credentials.mjs`; live_mode match `src/lib/mercadoPagoWebhook.ts:666-678`.
- **L3** — User bought `tiendaro.com` in Cloudflare (US$11.17, renews at the same price) after discarding `raeyz.com` subdomain per ADR 0002 and several unavailable names. FG owner wants `fglacasadelaherramienta.com` for the store, registered by him.\n- **L4** — User created named tunnel `lab-plataforma` (Healthy) with routes `app.tiendaro.com` and `fg.tiendaro.com` to `http://localhost:3000`, and answered "mandale" to the proposed local insert. Guarded local insert (`loadGuardedLocalSupabase`, supabase status + Docker identity checks, no env file) added `fg.tiendaro.com` -> FG `34f72f79-8a9c-44a9-aa4f-a881a354f3a2` in `empresa_dominio`; readback: 1 -> 2 rows, existing `fg.localhost` row unchanged. First public GET on both hosts returned 502 (nothing answering on localhost:3000 at that moment). ADR 0002 amended with the test-host exception. Remaining: Supabase Auth redirect URLs, restart Next with `APP_BASE_URL=https://app.tiendaro.com`, owner application and TEST credentials.
