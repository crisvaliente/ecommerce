import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

import { generateCredentialKeyPair, sealCredential } from "../src/lib/mercadoPagoCredentials.ts";
import {
  createCleanupRegistry, createTrackedAuthProfile, createTrackedCompany,
  loadGuardedLocalSupabase, runTrackedSetup, trackedInsert,
} from "./lib/local-auth-fixtures.mjs";

// S1–S2: characterization of the public handler + real local PostgREST/RPC.
// Only Mercado Pago HTTP is simulated; no provider credentials or .env files.
const { env, service } = loadGuardedLocalSupabase();
const require = createRequire(import.meta.url);
const Module = require("node:module");
const ts = require("typescript");
const routeFile = new URL("../src/pages/api/webhooks/mercadopago/[webhookKey].ts", import.meta.url);
const securityFile = new URL("../src/lib/apiSecurity.ts", import.meta.url).pathname;
const initialStock = 29;
const quantity = 3;
let ipSequence = 0;

function sql(query) {
  return execFileSync("docker", [
    "exec", "supabase_db_ecommerce", "psql", "-v", "ON_ERROR_STOP=1",
    "-U", "postgres", "-d", "postgres", "-Atc", query,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

async function one(table, id) {
  const result = await service.from(table).select("*").eq("id", id).single();
  assert.ifError(result.error);
  return result.data;
}

async function snapshot(store) {
  return {
    attempt: await one("intento_pago", store.attemptId),
    order: await one("pedido", store.orderId),
    product: await one("producto", store.productId),
    items: (await rows("pedido_item", "pedido_id", store.orderId)).sort((a, b) => a.id.localeCompare(b.id)),
    receipts: (await rows("webhook_recepcion_mp", "empresa_id", store.companyId)).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

async function rows(table, key, value) {
  const result = await service.from(table).select("*").eq(key, value);
  assert.ifError(result.error);
  return result.data;
}

async function withFixture(t, exercise) {
  const registry = createCleanupRegistry();
  const resources = [];
  const receiptScopes = [];
  let identity;
  const remember = (table, id, key = "id") => { resources.push({ table, id, key }); return id; };
  const trackDelete = (table, id, priority = 400) => {
    remember(table, id);
    registry.register(`${table}:${id}`, async () => {
      const result = await service.from(table).delete().eq("id", id);
      assert.ifError(result.error);
    }, priority);
  };
  // The handler owns receipt UUID generation. Register exact company/request
  // identifiers BEFORE delivery, resolve their generated IDs after allSettled,
  // and delete only those IDs via guarded postgres (no service DELETE grant).
  function trackReceipt(companyId, requestId) {
    assert.match(companyId, /^[0-9a-f-]{36}$/);
    assert.match(requestId, /^[0-9a-f-]{36}$/);
    const scope = { companyId, requestId };
    receiptScopes.push(scope);
    registry.register(`receipt:${companyId}:${requestId}`, async () => {
      const found = await service.from("webhook_recepcion_mp").select("id")
        .eq("empresa_id", companyId).eq("x_request_id", requestId);
      assert.ifError(found.error);
      for (const { id } of found.data) {
        assert.match(id, /^[0-9a-f-]{36}$/);
        remember("webhook_recepcion_mp", id);
        sql(`delete from public.webhook_recepcion_mp where id = '${id}'::uuid and empresa_id = '${companyId}'::uuid and x_request_id = '${requestId}'`);
      }
    }, 700);
  }
  try {
    const stores = await runTrackedSetup(registry, async () => {
      identity = await createTrackedAuthProfile(service, registry, { label: "mp-processing" });
      remember("usuario", identity.profileId);
      const addressId = randomUUID();
      trackDelete("direccion_usuario", addressId);
      await trackedInsert(service, registry, "direccion_usuario", {
        id: addressId, usuario_id: identity.profileId, direccion: "Local webhook fixture",
        ciudad: "Montevideo", pais: "Uruguay", codigo_postal: "11000", tipo_direccion: "hogar",
      });
      const stores = [];
      for (const [index, label] of ["a", "b"].entries()) {
        const companyId = remember("empresa", await createTrackedCompany(service, registry, `mp-processing-${label}`));
        const store = {
          companyId, mpUserId: 920000001 + index, paymentId: String(92000000101 + index),
          webhookKey: randomBytes(32).toString("base64url"), token: randomUUID(), secret: randomUUID(),
          productId: randomUUID(),
        };
        remember("empresa_mercadopago", companyId, "empresa_id");
        registry.register(`credentials:${companyId}`, async () => {
          sql(`delete from public.empresa_mercadopago where empresa_id = '${companyId}'::uuid`);
        }, 400);
        const seal = (field, plaintext) => sealCredential({
          publicKeyPem: keyPair.publicKeyPem, empresaId: companyId, keyVersion: 1, field, plaintext,
        });
        const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
        sql(`insert into public.empresa_mercadopago
          (empresa_id, mp_user_id, live_mode, webhook_key, access_token_enc, webhook_secret_enc, key_version)
          values (${literal(companyId)}, ${store.mpUserId}, false, ${literal(store.webhookKey)},
          ${literal(seal("access_token", store.token))}, ${literal(seal("webhook_secret", store.secret))}, 1)`);
        trackDelete("producto", store.productId);
        await trackedInsert(service, registry, "producto", {
          id: store.productId, empresa_id: companyId, nombre: "Local processing fixture",
          descripcion: "Local test only", precio: 1250, stock: initialStock, estado: "published", usa_variantes: false,
        });
        const order = await service.rpc("crear_pedido_con_items_idempotente", {
          p_usuario_id: identity.profileId, p_empresa_id: companyId, p_direccion_envio_id: addressId,
          p_items: [{ producto_id: store.productId, variante_id: null, cantidad: quantity }],
          p_idempotency_key: randomUUID(), p_request_fingerprint: "b".repeat(64),
        });
        for (const row of order.data ?? []) trackDelete("pedido", row.pedido_id, 500);
        assert.ifError(order.error);
        assert.equal(order.data.length, 1);
        store.orderId = order.data[0].pedido_id;
        // RPC-generated IDs are registered immediately on return, before more writes.
        const items = await rows("pedido_item", "pedido_id", store.orderId);
        for (const item of items) remember("pedido_item", item.id);
        assert.equal(items.length, 1);
        assert.equal(items[0].cantidad, quantity);
        const attempt = await service.rpc("crear_intento_pago", {
          p_usuario_id: identity.profileId, p_pedido_id: store.orderId, p_canal_pago: "mercadopago",
        });
        // Delete the order first: its consolidated-attempt FK prevents deleting
        // an approved attempt while the paid order still points to it.
        for (const row of attempt.data ?? []) trackDelete("intento_pago", row.intento_pago_id, 450);
        assert.ifError(attempt.error);
        assert.equal(attempt.data.length, 1);
        assert.equal(attempt.data[0].ok, true);
        assert.equal(attempt.data[0].codigo_resultado, "creado");
        store.attemptId = attempt.data[0].intento_pago_id;
        const stamped = await service.from("intento_pago").update({ mp_user_id: store.mpUserId }).eq("id", store.attemptId);
        assert.ifError(stamped.error);
        stores.push(store);
      }
      return stores;
    });
    await exercise(stores, trackReceipt);
  } finally {
    // Also verify cleanup when setup, delivery or an assertion failed.
    try {
      await registry.cleanup();
    } finally {
      for (const { companyId, requestId } of receiptScopes) {
        const remaining = await service.from("webhook_recepcion_mp").select("id", { count: "exact", head: true })
          .eq("empresa_id", companyId).eq("x_request_id", requestId);
        assert.ifError(remaining.error);
        assert.equal(remaining.count, 0, "tracked receipt scope must be empty");
      }
      for (const table of new Set(resources.map((r) => r.table))) {
        const group = resources.filter((r) => r.table === table);
        const remaining = await service.from(table).select(group[0].key, { count: "exact", head: true })
          .in(group[0].key, group.map((r) => r.id));
        assert.ifError(remaining.error);
        assert.equal(remaining.count, 0, `${table}: all tracked resources must be gone`);
        t.diagnostic(`cleanup ${table}: ${group.length} tracked IDs, 0 remaining`);
      }
      if (identity) {
        const result = await service.auth.admin.getUserById(identity.authUserId);
        assert.equal(result.data.user, null);
        assert.equal(result.error?.status, 404);
        t.diagnostic("cleanup auth.users: 1 tracked ID, 0 remaining");
      }
    }
  }
}

const keyPair = generateCredentialKeyPair();

async function withHandler(stores, exercise) {
  const originalLoad = Module._load;
  const originalFetch = globalThis.fetch;
  const changes = {
    NEXT_PUBLIC_SUPABASE_URL: env.API_URL,
    SUPABASE_SERVICE_ROLE_KEY: env.SERVICE_ROLE_KEY,
    MP_CREDENTIALS_PRIVATE_KEY_V1: keyPair.privateKeyPem,
    MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS: "300",
  };
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, process.env[key]]));
  const providerCalls = [];
  Object.assign(process.env, changes);
  Module._load = function (id, parent, isMain) {
    if (id === "@supabase/supabase-js") return { createClient: () => service };
    if (id === "../../../../lib/apiSecurity") return require(securityFile);
    return originalLoad.call(this, id, parent, isMain);
  };
  globalThis.fetch = async (input, options) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input.href);
    if (url.hostname === "api.mercadopago.com") {
      providerCalls.push(url.href);
      const store = stores.find((s) => url.href === `https://api.mercadopago.com/v1/payments/${s.paymentId}`);
      assert.ok(store, "no unexpected provider request may reach HTTP");
      assert.equal(options.method, "GET");
      assert.equal(options.headers.Authorization, `Bearer ${store.token}`);
      return new Response(JSON.stringify({
        id: Number(store.paymentId), status: "approved", status_detail: "accredited",
        external_reference: store.attemptId, collector_id: store.mpUserId, live_mode: false,
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    assert.equal(url.origin, new URL(env.API_URL).origin, "only guarded Supabase HTTP is allowed");
    return originalFetch(input, options);
  };
  try {
    const compiled = ts.transpileModule(await readFile(routeFile, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: routeFile.pathname,
    }).outputText;
    const loaded = new Module(routeFile.pathname);
    loaded.filename = routeFile.pathname;
    loaded.paths = Module._nodeModulePaths(process.cwd());
    loaded._compile(compiled, routeFile.pathname);
    await exercise(loaded.exports.default, providerCalls);
  } finally {
    // exercise awaits allSettled: no request can observe partially restored globals.
    Module._load = originalLoad;
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function delivery(store, requestId, eventId) {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", store.secret)
    .update(`id:${store.paymentId};request-id:${requestId};ts:${timestamp};`).digest("hex");
  ipSequence += 1;
  return {
    method: "POST", query: { webhookKey: store.webhookKey, "data.id": store.paymentId },
    headers: {
      "x-request-id": requestId, "x-signature": `ts=${timestamp},v1=${signature}`,
      "x-forwarded-for": `10.83.${Math.floor(ipSequence / 250)}.${ipSequence % 250 + 1}`,
    },
    body: { type: "payment", action: "payment.updated", id: eventId, data: { id: store.paymentId }, user_id: store.mpUserId, live_mode: false },
    socket: { remoteAddress: "127.0.0.1" },
  };
}

function expectedRpc(store, first) {
  return {
    ok: true, codigo_resultado: first ? "intento_aprobado_y_consolidado" : "sin_cambios_idempotente",
    intento_pago_id: store.attemptId, pedido_id: store.orderId,
    estado_anterior: first ? "iniciado" : "aprobado", estado_actual: "aprobado",
    consolidacion_ejecutada: first, consolidacion_ok: first ? true : null,
    consolidacion_codigo: first ? "consolidado" : null,
    pedido_estado_final: "pagado", intento_pago_consolidado_id: store.attemptId,
  };
}

for (const distinct of [false, true]) {
  test(`S1–S2: full handler concurrent approved payment, ${distinct ? "distinct event/request keys" : "same event/request keys"}`, async (t) => {
    await withFixture(t, async (stores, trackReceipt) => {
      await withHandler(stores, async (handler, providerCalls) => {
        // Symmetric, sequential rounds: each company pays while the other remains
        // byte-for-byte unchanged, including its timestamps, payloads and quantities.
        for (const [index, store] of stores.entries()) {
          const other = stores[1 - index];
          const untouched = await snapshot(other);
          const before = await snapshot(store);
          assert.equal(before.attempt.estado, "iniciado");
          assert.equal(before.order.estado, "pendiente_pago");
          assert.equal(before.product.stock, initialStock);
          const sharedRequest = randomUUID();
          const sharedEvent = randomUUID();
          const requests = Array.from({ length: 6 }, () => ({
            requestId: distinct ? randomUUID() : sharedRequest,
            eventId: distinct ? randomUUID() : sharedEvent,
          }));
          for (const requestId of new Set(requests.map((r) => r.requestId))) trackReceipt(store.companyId, requestId);
          const callsBefore = providerCalls.length;
          const settled = await Promise.allSettled(requests.map(async ({ requestId, eventId }) => {
            const res = {
              statusCode: 200, headers: {}, body: undefined,
              setHeader(key, value) { this.headers[key] = value; },
              status(code) { this.statusCode = code; return this; },
              json(body) { this.body = body; return this; },
            };
            await handler(delivery(store, requestId, eventId), res);
            return res;
          }));
          let processed = 0;
          let consolidated = 0;
          for (const result of settled) {
            assert.equal(result.status, "fulfilled");
            const res = result.value;
            assert.equal(res.statusCode, 200);
            if (!distinct && res.body.reason === "duplicate_delivery") {
              assert.deepEqual(res.body, { ok: true, absorbed: true, reason: "duplicate_delivery", paymentId: store.paymentId });
              continue;
            }
            processed += 1;
            const first = res.body.rpc?.codigo_resultado === "intento_aprobado_y_consolidado";
            if (first) consolidated += 1;
            assert.deepEqual(res.body, {
              ok: true, absorbed: true, reason: "payment_processed", payment_id: store.paymentId,
              intento_pago_id: store.attemptId, mp_status: "approved", signature_verified: true,
              fallback_used: false, verification_mode: "signature", rpc: expectedRpc(store, first),
            });
          }
          assert.equal(consolidated, 1, "exactly one RPC result must consolidate");
          assert.ok(processed >= 1);
          if (distinct) assert.equal(processed, requests.length);
          assert.equal(providerCalls.length - callsBefore, processed);
          const after = await snapshot(store);
          assert.equal(after.attempt.estado, "aprobado");
          assert.equal(after.attempt.external_id, store.paymentId);
          assert.equal(after.attempt.ultimo_evento_tipo, "payment.updated");
          assert.equal(after.attempt.ultimo_evento_payload.external_reference, store.attemptId);
          assert.ok(Number.isFinite(Date.parse(after.attempt.notificado_en)));
          assert.equal(after.order.estado, "pagado");
          assert.equal(after.order.intento_pago_consolidado_id, store.attemptId);
          assert.equal(after.order.bloqueado_por_stock, false);
          assert.equal(after.product.stock, initialStock - quantity);
          assert.deepEqual(after.items, before.items);
          assert.deepEqual(await snapshot(other), untouched);
          const receipts = await rows("webhook_recepcion_mp", "empresa_id", store.companyId);
          assert.equal(receipts.length, distinct ? requests.length : 1);
          assert.deepEqual(receipts.map((r) => r.x_request_id).sort(), [...new Set(requests.map((r) => r.requestId))].sort());
          for (const receipt of receipts) {
            assert.equal(receipt.payment_id, store.paymentId);
            assert.equal(receipt.provider_event_id, requests.find((r) => r.requestId === receipt.x_request_id).eventId);
            assert.equal(receipt.estado, "procesado");
            assert.equal(receipt.verification_mode, "signature");
            assert.ok(["intento_aprobado_y_consolidado", "sin_cambios_idempotente"].includes(receipt.detalle));
            assert.ok(Number.isFinite(Date.parse(receipt.procesado_en)));
          }
          t.diagnostic(`company ${index}: 6 deliveries, ${processed} processed, 1 consolidation, ${receipts.length} terminal receipts, stock ${initialStock}->${initialStock - quantity}; other company unchanged`);
        }
      });
    });
  });
}
