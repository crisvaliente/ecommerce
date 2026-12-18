import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import util from "node:util";

import { generateCredentialKeyPair, sealCredential } from "../src/lib/mercadoPagoCredentials.ts";

// W2/W3/W5/W6 (odd/tasks/mercadopago-per-store.md): the per-store webhook route
// and the legacy route pinned to one store, with mocked Supabase and Mercado
// Pago (no network), stores with real sealed credentials. Every case asserts every observable effect: response,
// headers, and the reads, writes, RPC and Mercado Pago calls made AND not made.

const require = createRequire(import.meta.url);
const Module = require("node:module");
const ts = require("typescript");

const ROUTE_FILE = new URL("../src/pages/api/webhooks/mercadopago/[webhookKey].ts", import.meta.url);
const LEGACY_ROUTE_FILE = new URL("../src/pages/api/webhooks/mercadopago/index.ts", import.meta.url);
const CORE_FILE = new URL("../src/lib/mercadoPagoWebhook.ts", import.meta.url).pathname;
const API_SECURITY_FILE = new URL("../src/lib/apiSecurity.ts", import.meta.url).pathname;

const NOW_SECONDS = 1_800_000_000;
const REQUEST_ID = "req-store-0001";
const EVENT_ID = 987654;
const WINDOW_OPEN = new Date((NOW_SECONDS + 3600) * 1000).toISOString();
const WINDOW_CLOSED = new Date((NOW_SECONDS - 3600) * 1000).toISOString();
const WINDOW_EDGE = new Date(NOW_SECONDS * 1000).toISOString();

const KEY_PAIRS = { 1: generateCredentialKeyPair(), 2: generateCredentialKeyPair() };

function store(letter, empresaId, mpUserId, { liveMode = true, keyVersion = 1 } = {}) {
  const lower = letter.toLowerCase();
  return {
    letter,
    empresaId,
    mpUserId,
    liveMode,
    keyVersion,
    webhookKey: crypto.createHash("sha256").update(`webhook-key-${letter}`).digest("base64url"),
    token: `token-store-${lower}`,
    secret: `secret-store-${lower}`,
    previousSecret: `previous-secret-store-${lower}`,
    paymentId: `${mpUserId}0001`,
    attemptId: `5555555${lower === "a" ? "a" : lower === "b" ? "b" : "c"}-5555-4555-8555-555555555555`,
  };
}

const STORE_A = store("A", "11111111-1111-4111-8111-111111111111", 100001);
const STORE_B = store("B", "22222222-2222-4222-8222-222222222222", 200002, { keyVersion: 2 });
const STORE_T = store("T", "33333333-3333-4333-8333-333333333333", 300003, { liveMode: false });
const STORES = [STORE_A, STORE_B, STORE_T];

function seal(target, field, plaintext) {
  return sealCredential({
    publicKeyPem: KEY_PAIRS[target.keyVersion].publicKeyPem,
    plaintext,
    empresaId: target.empresaId,
    field,
    keyVersion: target.keyVersion,
  });
}

function credentialRow(target, overrides = {}) {
  return {
    empresa_id: target.empresaId,
    mp_user_id: target.mpUserId,
    live_mode: target.liveMode,
    access_token_enc: seal(target, "access_token", target.token),
    webhook_secret_enc: seal(target, "webhook_secret", target.secret),
    previous_webhook_secret_enc: null,
    previous_secret_valid_until: null,
    key_version: target.keyVersion,
    estado: "activo",
    ...overrides,
  };
}

function rowsByKey(overrides = {}) {
  return Object.fromEntries(
    STORES.map((target) => [target.webhookKey, credentialRow(target, overrides[target.letter] ?? {})]),
  );
}

function defaultAttempts() {
  return STORES.map((target) => ({ id: target.attemptId, empresa_id: target.empresaId, mp_user_id: target.mpUserId }));
}

function approvedPayment(target, overrides = {}) {
  return {
    id: Number(target.paymentId),
    status: "approved",
    status_detail: "accredited",
    external_reference: target.attemptId,
    collector_id: target.mpUserId,
    live_mode: target.liveMode,
    ...overrides,
  };
}

function defaultPayments() {
  return Object.fromEntries(STORES.map((target) => [target.token, { [target.paymentId]: approvedPayment(target) }]));
}

function rpcRow(target, code = "intento_aprobado_y_consolidado", ok = true) {
  return {
    ok,
    codigo_resultado: code,
    intento_pago_id: target.attemptId,
    pedido_id: "44444444-4444-4444-8444-444444444444",
    estado_anterior: "iniciado",
    estado_actual: "aprobado",
    consolidacion_ejecutada: true,
    consolidacion_ok: true,
    consolidacion_codigo: "consolidado",
    pedido_estado_final: "pagado",
    intento_pago_consolidado_id: target.attemptId,
  };
}

let ipCounter = 0;

function uniqueIp() {
  ipCounter += 1;
  return `10.2.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`;
}

function sign({ secret, dataId, requestId = REQUEST_ID, ts: signedTs = NOW_SECONDS }) {
  const parts = [];
  if (dataId) parts.push(`id:${dataId}`);
  parts.push(`request-id:${requestId}`, `ts:${signedTs}`);
  const v1 = crypto.createHmac("sha256", secret).update(`${parts.join(";")};`).digest("hex");
  return `ts=${signedTs},v1=${v1}`;
}

// A notification Mercado Pago would send to `target`'s route for its own payment.
function delivery(target, { webhookKey = target.webhookKey, paymentId = target.paymentId, secret = target.secret, ts: signedTs, body, headers, method = "POST", query } = {}) {
  return {
    method,
    query: query ?? { webhookKey, "data.id": paymentId },
    body: body === undefined
      ? {
        type: "payment",
        action: "payment.updated",
        id: EVENT_ID,
        live_mode: target.liveMode,
        user_id: target.mpUserId,
        data: { id: paymentId },
      }
      : body,
    headers: headers === undefined
      ? { "x-signature": sign({ secret, dataId: paymentId, ts: signedTs }), "x-request-id": REQUEST_ID, "x-forwarded-for": uniqueIp() }
      : { "x-forwarded-for": uniqueIp(), ...headers },
    socket: { remoteAddress: "127.0.0.1" },
  };
}

function response() {
  return {
    statusCode: 200,
    headers: {},
    payload: undefined,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

function dependencies({
  rows = rowsByKey(),
  attempts = defaultAttempts(),
  payments = defaultPayments(),
  identity = { id: STORE_T.mpUserId, site_id: "MLU", tags: ["test_user"] },
  identityResult = null,
  orders = [{ id: "test-order", empresa_id: STORE_T.empresaId, total: "34.00" }],
  orderError = null,
  fetchResult = null,
  lookupError = null,
  receiptInsertError = null,
  // Default models the old GLOBAL indexes for backward-compatibility scenarios;
  // scopedReceipts opts into the migrated per-company and NULL-legacy indexes.
  scopedReceipts = false,
  // The receipts table: rows already stored, mutated by the handler's inserts
  // and updates and shared between deliveries to model Mercado Pago retries.
  receipts = [],
  receiptReadError = null,
  receiptReadThrows = null,
  intentoReadError = null,
  intentoReadThrows = null,
  intentoUpdateError = null,
  rpcData = null,
  rpcError = null,
  onRpc = null,
} = {}) {
  // Without an explicit RPC answer, the database approves the attempt's own store.
  const defaultRpcData = (params) => {
    const owner = STORES.find((candidate) => candidate.attemptId === params.p_intento_pago_id);
    return owner ? [rpcRow(owner)] : null;
  };
  const calls = {
    clients: [],
    order: [],
    credentialReads: [],
    receiptInserts: [],
    receiptReads: [],
    receiptUpdates: [],
    attemptReads: [],
    attemptUpdates: [],
    rpc: [],
    fetches: [],
  };

  function attemptMatches(row, filters) {
    return filters.every(([column, value]) => {
      if (column !== "or") return row[column] === value;
      // PostgREST or(): "mp_user_id.is.null,mp_user_id.eq.<n>"
      return value.split(",").some((clause) => {
        const [field, operator, operand] = clause.split(".");
        return operator === "is" ? row[field] === null : row[field] === Number(operand);
      });
    });
  }

  const client = {
    from(table) {
      if (table === "empresa_mercadopago") {
        return {
          select(columns) {
            const filters = [];
            const builder = {
              eq(column, value) { filters.push([column, value]); return builder; },
              async maybeSingle() {
                calls.order.push("credentials.read");
                calls.credentialReads.push({ columns, filters });
                if (lookupError) return { data: null, error: lookupError };
                const key = filters.find(([column]) => column === "webhook_key")?.[1];
                const empresaId = filters.find(([column]) => column === "empresa_id")?.[1];
                const row = key !== undefined
                  ? rows[key]
                  : Object.values(rows).find((candidate) => candidate.empresa_id === empresaId);
                return { data: row ?? null, error: null };
              },
            };
            return builder;
          },
        };
      }
      if (table === "webhook_recepcion_mp") {
        return {
          async insert(payload) {
            calls.order.push("receipt.insert");
            calls.receiptInserts.push(payload);
            if (receiptInsertError) return { error: receiptInsertError };
            const candidates = receipts.filter((row) => !scopedReceipts || row.empresa_id === payload.empresa_id);
            const clash = candidates.some((row) => row.x_request_id === payload.x_request_id)
              ? "ux_mp_webhook_recepcion_x_request_id"
              : payload.provider_event_id !== null && candidates.some((row) => row.provider_event_id === payload.provider_event_id)
                ? "ux_mp_webhook_recepcion_provider_event_id"
                : null;
            if (clash) {
              return { error: { code: "23505", message: `duplicate key value violates unique constraint "${clash}"` } };
            }
            receipts.push({ ...payload, estado: "recibido", detalle: null });
            return { error: null };
          },
          select(columns) {
            const filters = [];
            const builder = {
              eq(column, value) { filters.push([column, value]); return builder; },
              async maybeSingle() {
                calls.order.push("receipt.read");
                calls.receiptReads.push({ columns, filters });
                if (receiptReadThrows) throw receiptReadThrows;
                if (receiptReadError) return { data: null, error: receiptReadError };
                const row = receipts.find((candidate) => filters.every(([column, value]) => candidate[column] === value));
                const selected = row && Object.fromEntries(columns.split(",").map((column) => [column.trim(), row[column.trim()]]));
                return { data: selected ?? null, error: null };
              },
            };
            return builder;
          },
          update(values) {
            const filters = [];
            const builder = {
              eq(column, value) { filters.push([column, value]); return builder; },
              then(resolve, reject) {
                calls.order.push("receipt.update");
                const [column, value] = filters[0];
                calls.receiptUpdates.push({ estado: values.estado, detalle: values.detalle, processedAt: typeof values.procesado_en, column, value, filters });
                for (const row of receipts.filter((candidate) => filters.every(([key, value]) => candidate[key] === value))) {
                  row.estado = values.estado;
                  row.detalle = values.detalle;
                }
                return Promise.resolve({ error: null }).then(resolve, reject);
              },
            };
            return builder;
          },
        };
      }
      if (table === "intento_pago") {
        return {
          select(columns) {
            const filters = [];
            const builder = {
              eq(column, value) { filters.push([column, value]); return builder; },
              or(expression) { filters.push(["or", expression]); return builder; },
              async maybeSingle() {
                calls.order.push("attempt.read");
                calls.attemptReads.push({ columns, filters });
                if (intentoReadThrows) throw intentoReadThrows;
                if (intentoReadError) return { data: null, error: intentoReadError };
                const row = attempts.find((candidate) => attemptMatches(candidate, filters));
                return { data: row ? { id: row.id, pedido_id: row.pedido_id } : null, error: null };
              },
            };
            return builder;
          },
          update(values) {
            const filters = [];
            const builder = {
              eq(column, value) { filters.push([column, value]); return builder; },
              then(resolve) {
                calls.order.push("attempt.update");
                calls.attemptUpdates.push({
                  filters,
                  external_id: values.external_id,
                  ultimo_evento_tipo: values.ultimo_evento_tipo,
                  ultimo_evento_payload: values.ultimo_evento_payload,
                  notifiedAt: typeof values.notificado_en,
                });
                resolve({ error: intentoUpdateError });
              },
            };
            return builder;
          },
        };
      }
      if (table === "pedido") {
        return { select() {
          const filters = [];
          const builder = {
            eq(column, value) { filters.push([column, value]); return builder; },
            async maybeSingle() {
              calls.order.push("order.read");
              return { data: orders.find((row) => filters.every(([key, value]) => row[key] === value)) ?? null, error: orderError };
            },
          };
          return builder;
        } };
      }
      throw new Error(`unexpected table ${table}`);
    },
    async rpc(name, params) {
      calls.order.push("rpc");
      calls.rpc.push({ name, params });
      onRpc?.();
      return { data: rpcError ? null : rpcData === null ? defaultRpcData(params) : rpcData, error: rpcError };
    },
  };

  async function mockedFetch(url, options) {
    calls.order.push("fetch");
    const authorization = options?.headers?.Authorization ?? null;
    calls.fetches.push({ url, authorization });
    if (url === "https://api.mercadopago.com/users/me") {
      if (identityResult) return identityResult(options);
      return { ok: true, async json() { return identity; } };
    }
    if (fetchResult) return fetchResult();
    const token = authorization?.replace(/^Bearer /, "");
    const paymentId = url.split("/").pop();
    const payment = payments[token]?.[paymentId];
    if (!payment) return { ok: false, status: 404, async text() { return '{"message":"Payment not found"}'; } };
    return { ok: true, status: 200, async json() { return payment; }, async text() { return JSON.stringify(payment); } };
  }

  return {
    calls,
    receipts,
    mockedFetch,
    mocks: {
      "@supabase/supabase-js": {
        createClient(url, key, options) {
          calls.clients.push({ url, key, options });
          return client;
        },
      },
      "../../../../lib/apiSecurity": require(API_SECURITY_FILE),
    },
  };
}

const BASE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
  NODE_ENV: "test",
  MP_CREDENTIALS_PRIVATE_KEY_V1: KEY_PAIRS[1].privateKeyPem,
  MP_CREDENTIALS_PRIVATE_KEY_V2: KEY_PAIRS[2].privateKeyPem,
};
const OPTIONAL_ENV_KEYS = [
  "MP_WEBHOOK_DEV_MODE",
  "MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK",
  "MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS",
  "MP_WEBHOOK_DEBUG_FULL",
  "MERCADOPAGO_ACCESS_TOKEN",
  "MERCADOPAGO_WEBHOOK_SECRET",
  "MP_LEGACY_WEBHOOK_EMPRESA_ID",
];

// Fixes env, Date.now, fetch and console, loads `load()` through the mocked
// require and restores everything only after the async work settles.
async function withEnvironment({ mocks, mockedFetch }, { env = {} } = {}, load, run) {
  const originalLoad = Module._load;
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalConsole = { log: console.log, warn: console.warn, error: console.error };
  const logs = [];
  const capture = (level) => (...args) => { logs.push({ level, args }); };

  Object.assign(process.env, BASE_ENV);
  for (const key of OPTIONAL_ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  Module._load = function (id, parent, isMain) {
    if (id in mocks) return mocks[id];
    return originalLoad.call(this, id, parent, isMain);
  };
  globalThis.fetch = mockedFetch;
  Date.now = () => NOW_SECONDS * 1000;
  console.log = capture("log");
  console.warn = capture("warn");
  console.error = capture("error");
  try {
    return await run(await load(), logs);
  } finally {
    Module._load = originalLoad;
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    Object.assign(console, originalConsole);
    process.env = originalEnv;
  }
}

async function loadRoute(routeFile = ROUTE_FILE) {
  const source = await readFile(routeFile, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: routeFile.pathname.split("/").pop(),
  }).outputText;
  const loaded = new Module(routeFile.pathname);
  loaded.filename = routeFile.pathname;
  loaded.paths = Module._nodeModulePaths(process.cwd());
  loaded._compile(compiled, routeFile.pathname);
  return loaded.exports.default;
}

async function deliver({ req, env, routeFile = ROUTE_FILE, ...dependencyOptions }) {
  const deps = dependencies(dependencyOptions);
  const res = response();
  const logs = await withEnvironment(deps, { env }, () => loadRoute(routeFile), async (handler, captured) => {
    await handler(req, res);
    return captured;
  });
  return {
    status: res.statusCode,
    body: res.payload,
    headers: res.headers,
    calls: deps.calls,
    receipts: deps.receipts.map((row) => ({ ...row })),
    logs,
  };
}

// Everything observable about one delivery, with empty defaults so each case
// states exactly what it expects to happen and implicitly what must not.
function effects(result) {
  return {
    status: result.status,
    body: result.body,
    noStore: result.headers["Cache-Control"] === "no-store",
    clients: result.calls.clients.length,
    credentialReads: result.calls.credentialReads.map(({ filters }) => filters),
    receiptInserts: result.calls.receiptInserts,
    receiptReads: result.calls.receiptReads.map(({ filters }) => filters),
    receiptUpdates: result.calls.receiptUpdates.map(({ estado, detalle }) => ({ estado, detalle })),
    attemptReads: result.calls.attemptReads.map(({ filters }) => filters),
    attemptUpdates: result.calls.attemptUpdates.map(({ filters, external_id: externalId }) => ({ filters, externalId })),
    rpc: result.calls.rpc,
    fetches: result.calls.fetches,
  };
}

function expected(overrides) {
  return {
    status: 200,
    body: undefined,
    noStore: false,
    clients: 1,
    credentialReads: [],
    receiptInserts: [],
    receiptReads: [],
    receiptUpdates: [],
    attemptReads: [],
    attemptUpdates: [],
    rpc: [],
    fetches: [],
    ...overrides,
  };
}

const keyRead = (target) => [[["webhook_key", target.webhookKey]]];

// The read of the receipt a duplicate collided with: by the colliding column,
// scoped to the store's company.
const duplicateReadFilters = (column, target = STORE_A) => [
  [column, column === "x_request_id" ? REQUEST_ID : String(EVENT_ID)],
  ["empresa_id", target.empresaId],
];

function receiptFor(target, overrides = {}) {
  return {
    provider_event_id: String(EVENT_ID),
    x_request_id: REQUEST_ID,
    payment_id: target.paymentId,
    topic: "payment",
    action: "payment.updated",
    signature_ts: NOW_SECONDS,
    trace_id: REQUEST_ID,
    verification_mode: "signature",
    empresa_id: target.empresaId,
    ...overrides,
  };
}

const attemptRead = (target) => [[["id", target.attemptId], ["empresa_id", target.empresaId], ["mp_user_id", target.mpUserId]]];
const fetchOf = (target, paymentId = target.paymentId) => ({
  url: `https://api.mercadopago.com/v1/payments/${paymentId}`,
  authorization: `Bearer ${target.token}`,
});
const absorbed = (reason) => ({ ok: true, absorbed: true, reason });

function processedBody(target, status = "approved", row = rpcRow(target)) {
  return {
    ok: true,
    absorbed: true,
    reason: "payment_processed",
    payment_id: target.paymentId,
    intento_pago_id: target.attemptId,
    mp_status: status,
    signature_verified: true,
    fallback_used: false,
    verification_mode: "signature",
    rpc: row,
  };
}

// Effects of a fully processed approved payment of `target`.
function processedEffects(target, overrides = {}) {
  return expected({
    body: processedBody(target),
    credentialReads: keyRead(target),
    receiptInserts: [receiptFor(target)],
    receiptUpdates: [{ estado: "procesado", detalle: "intento_aprobado_y_consolidado" }],
    attemptReads: attemptRead(target),
    attemptUpdates: [{
      filters: [["id", target.attemptId], ["empresa_id", target.empresaId]],
      externalId: target.paymentId,
    }],
    rpc: [{ name: "procesar_notificacion_intento_pago", params: { p_intento_pago_id: target.attemptId, p_estado_objetivo: "aprobado" } }],
    fetches: [fetchOf(target)],
    ...overrides,
  });
}

// Effects of a delivery absorbed after the receipt was recorded and the
// payment fetched: no attempt read or write, no RPC.
function absorbedAfterReceipt(target, reason, overrides = {}) {
  return expected({
    body: absorbed(reason),
    credentialReads: keyRead(target),
    receiptInserts: [receiptFor(target)],
    receiptUpdates: [{ estado: "absorbido", detalle: reason }],
    ...overrides,
  });
}

function testProviderTrue(options = {}) {
  const req = delivery(STORE_T);
  req.body.live_mode = true;
  return deliver({
    req,
    attempts: [{ id: STORE_T.attemptId, empresa_id: STORE_T.empresaId, mp_user_id: STORE_T.mpUserId, pedido_id: "test-order" }],
    payments: { [STORE_T.token]: { [STORE_T.paymentId]: approvedPayment(STORE_T, { live_mode: true, transaction_amount: 34, currency_id: "UYU" }) } },
    ...options,
  });
}

test("T1 signed local TEST provider true verifies identity and payment before existing RPC", async () => {
  const result = await testProviderTrue();
  assert.deepEqual({ status: result.status, body: result.body }, { status: 200, body: processedBody(STORE_T) });
  assert.deepEqual(result.calls.fetches, [
    { url: "https://api.mercadopago.com/users/me", authorization: `Bearer ${STORE_T.token}` },
    fetchOf(STORE_T),
  ]);
  assert.deepEqual(result.calls.order, ["credentials.read", "receipt.insert", "fetch", "fetch", "attempt.read", "order.read", "attempt.update", "rpc", "receipt.update"]);
  assert.equal(result.calls.rpc.length, 1);
  assert.equal(result.receipts[0].estado, "procesado");
});

function assertRejectedT1(result, reason, fetches) {
  assert.deepEqual({ status: result.status, body: result.body }, { status: 200, body: absorbed(reason) });
  assert.equal(result.calls.fetches.length, fetches);
  assert.equal(result.calls.attemptUpdates.length, 0);
  assert.equal(result.calls.rpc.length, 0);
  assert.equal(result.receipts[0].estado, "absorbido");
  assert.equal(result.receipts[0].detalle, reason);
}

test("T1 rejects authenticated wrong account/country/missing or non-array test tags before payment", async () => {
  for (const identity of [
    { id: STORE_A.mpUserId, site_id: "MLU", tags: ["test_user"] },
    { id: STORE_T.mpUserId, site_id: "MLA", tags: ["test_user"] },
    { id: STORE_T.mpUserId, site_id: "MLU", test_user: true },
    { id: STORE_T.mpUserId, site_id: "MLU", tags: "test_user" },
    { site_id: "MLU", tags: ["test_user"] },
  ]) {
    const req = delivery(STORE_T);
    Object.assign(req.body, { live_mode: true, test_user: true });
    assertRejectedT1(await testProviderTrue({ identity, req }), "cuenta_no_coincide", 1);
  }
});

test("T1 identity failures are safe retryable errors, including stalled response body", async () => {
  for (const identityResult of [
    async () => { throw new Error(`private ${STORE_T.token} ${STORE_T.secret}`); },
    async () => ({ ok: false, status: 503, text() { throw new Error("must not consume"); } }),
    async () => ({ ok: true, json: () => new Promise(() => {}) }),
  ]) {
    const result = await testProviderTrue({ identityResult });
    assert.deepEqual({ status: result.status, body: result.body }, { status: 502, body: { error: "account_identity_unavailable" } });
    assert.equal(result.calls.fetches.length, 1);
    assert.equal(result.calls.attemptReads.length, 0);
    assert.equal(result.calls.attemptUpdates.length, 0);
    assert.equal(result.calls.rpc.length, 0);
    assert.equal(result.receipts[0].estado, "error");
    assert.equal(result.receipts[0].detalle, "account_identity_unavailable");
    const publicEvidence = JSON.stringify([result.body, result.logs, result.receipts]);
    assert.ok(!publicEvidence.includes(STORE_T.token));
    assert.ok(!publicEvidence.includes(STORE_T.secret));
  }
});

test("T1 wrong seller, invalid modes and invalid HMAC never reach identity or RPC", async () => {
  for (const fields of [{ user_id: STORE_A.mpUserId }, { live_mode: "true" }, { live_mode: 1 }, { live_mode: null }, { live_mode: undefined }]) {
    const req = delivery(STORE_T);
    Object.assign(req.body, { live_mode: true }, fields);
    assertRejectedT1(await testProviderTrue({ req }), "cuenta_no_coincide", 0);
  }
  const req = delivery(STORE_T, { secret: "wrong-fake-secret" });
  req.body.live_mode = true;
  const result = await testProviderTrue({ req });
  assert.deepEqual({ status: result.status, body: result.body }, { status: 401, body: { error: "invalid_webhook_signature" } });
  assert.equal(result.calls.fetches.length, 0);
  assert.equal(result.calls.rpc.length, 0);
  assert.equal(result.calls.receiptInserts.length, 0);
});

test("T1 authoritative payment must agree with notification mode and collector", async () => {
  for (const overrides of [{ live_mode: false }, { live_mode: undefined }, { live_mode: "true" }, { collector_id: STORE_A.mpUserId }]) {
    const result = await testProviderTrue({ payments: { [STORE_T.token]: { [STORE_T.paymentId]: approvedPayment(STORE_T, { live_mode: true, ...overrides }) } } });
    assertRejectedT1(result, "cuenta_no_coincide", 2);
    assert.equal(result.calls.attemptReads.length, 0);
  }
});

test("T1 validates authoritative amount/currency/payment id and scoped order before any mutation", async () => {
  for (const overrides of [{ transaction_amount: 33 }, { transaction_amount: "34" }, { transaction_amount: undefined }, { currency_id: "USD" }, { currency_id: undefined }, { id: "wrong-payment" }]) {
    const result = await testProviderTrue({ payments: { [STORE_T.token]: { [STORE_T.paymentId]: approvedPayment(STORE_T, { live_mode: true, transaction_amount: 34, currency_id: "UYU", ...overrides }) } } });
    assertRejectedT1(result, "payment_order_mismatch", 2);
  }
  const forged = delivery(STORE_T);
  Object.assign(forged.body, { live_mode: true, transaction_amount: 34, currency_id: "UYU", metadata: { total: 34 } });
  assertRejectedT1(await testProviderTrue({ req: forged, payments: { [STORE_T.token]: { [STORE_T.paymentId]: approvedPayment(STORE_T, { live_mode: true }) } } }), "payment_order_mismatch", 2);
  for (const orders of [[], [{ id: "test-order", empresa_id: STORE_A.empresaId, total: 34 }], [{ id: "test-order", empresa_id: STORE_T.empresaId, total: null }]]) {
    assertRejectedT1(await testProviderTrue({ orders }), "payment_order_mismatch", 2);
  }
  for (const attempts of [[], [{ id: STORE_T.attemptId, empresa_id: STORE_A.empresaId, mp_user_id: STORE_T.mpUserId }], [{ id: STORE_T.attemptId, empresa_id: STORE_T.empresaId, mp_user_id: STORE_A.mpUserId }]]) {
    assertRejectedT1(await testProviderTrue({ attempts }), "intento_de_otra_tienda", 2);
  }
  const failure = await testProviderTrue({ orderError: { message: "read failure" } });
  assert.deepEqual({ status: failure.status, body: failure.body }, { status: 500, body: { error: "order_lookup_failed" } });
  assert.equal(failure.calls.rpc.length, 0);
  assert.equal(failure.calls.attemptUpdates.length, 0);
  assert.equal(failure.receipts[0].estado, "error");
});

test("T1 identity error receipts reprocess; terminal old absorption is untouched", async () => {
  const failed = await testProviderTrue({ identityResult: async () => { throw new Error("offline"); } });
  const retry = await testProviderTrue({ receipts: failed.receipts });
  assert.deepEqual({ status: retry.status, body: retry.body }, { status: 200, body: processedBody(STORE_T) });
  assert.equal(retry.calls.rpc.length, 1);
  const old = { ...receiptFor(STORE_T), estado: "absorbido", detalle: "cuenta_no_coincide" };
  const result = await testProviderTrue({ receipts: [old] });
  assert.deepEqual({ status: result.status, body: result.body }, { status: 200, body: { ...absorbed("duplicate_delivery"), paymentId: STORE_T.paymentId } });
  assert.equal(result.calls.fetches.length, 0);
  assert.equal(result.calls.rpc.length, 0);
  assert.equal(result.calls.receiptUpdates.length, 0);
  assert.equal(old.detalle, "cuenta_no_coincide");
});

const SCENARIOS = {
  processed: () => ({ req: delivery(STORE_A) }),
  processedB: () => ({ req: delivery(STORE_B) }),
  unknownKey: () => ({ req: delivery(STORE_A, { webhookKey: "Z".repeat(43) }) }),
  inactive: () => ({ req: delivery(STORE_A), rows: rowsByKey({ A: { estado: "inactivo" } }) }),
  keyMissing: () => ({ req: delivery(STORE_B), env: { MP_CREDENTIALS_PRIVATE_KEY_V2: undefined } }),
  tamperedSecret: () => ({ req: delivery(STORE_A), rows: rowsByKey({ A: { webhook_secret_enc: `${credentialRow(STORE_A).webhook_secret_enc.slice(0, -4)}AAAA` } }) }),
  invalidSignature: () => ({ req: delivery(STORE_A, { secret: "not-the-secret" }) }),
  replayToOtherStore: () => ({ req: delivery(STORE_A, { webhookKey: STORE_B.webhookKey }) }),
  previousSecret: () => ({
    req: delivery(STORE_A, { secret: STORE_A.previousSecret }),
    rows: rowsByKey({ A: previousSecretOverrides(STORE_A, WINDOW_OPEN) }),
  }),
  duplicate: () => ({ req: delivery(STORE_A), receiptInsertError: { code: "23505", message: 'duplicate key value violates unique constraint "ux_mp_webhook_recepcion_x_request_id"' } }),
  bodyUserMismatch: () => ({ req: delivery(STORE_A, { body: bodyFor(STORE_A, { user_id: STORE_B.mpUserId }) }) }),
  bodyLiveModeMismatch: () => ({ req: delivery(STORE_A, { body: bodyFor(STORE_A, { live_mode: false }) }) }),
  foreignPaymentId: () => ({ req: delivery(STORE_B, { paymentId: STORE_A.paymentId }) }),
  collectorMismatch: () => ({ payments: paymentsWith(STORE_A, { collector_id: STORE_B.mpUserId }), req: delivery(STORE_A) }),
  paymentLiveModeMismatch: () => ({ payments: paymentsWith(STORE_A, { live_mode: false }), req: delivery(STORE_A) }),
  noExternalReference: () => ({ payments: paymentsWith(STORE_A, { external_reference: null }), req: delivery(STORE_A) }),
  foreignAttempt: () => ({ payments: paymentsWith(STORE_B, { external_reference: STORE_A.attemptId }), req: delivery(STORE_B) }),
  pending: () => ({ payments: paymentsWith(STORE_A, { status: "pending" }), req: delivery(STORE_A) }),
  rpcFailure: () => ({ req: delivery(STORE_A), rpcError: { message: "rpc boom" } }),
  fetchFailure: () => ({ req: delivery(STORE_A), fetchResult: () => ({ ok: false, status: 500, async text() { return "upstream down"; } }) }),
  notPayment: () => ({ req: delivery(STORE_A, { body: { type: "merchant_order", live_mode: true, user_id: STORE_A.mpUserId } }) }),
};

function bodyFor(target, overrides = {}) {
  return {
    type: "payment",
    action: "payment.updated",
    id: EVENT_ID,
    live_mode: target.liveMode,
    user_id: target.mpUserId,
    data: { id: target.paymentId },
    ...overrides,
  };
}

function previousSecretOverrides(target, validUntil) {
  return {
    previous_webhook_secret_enc: seal(target, "webhook_secret", target.previousSecret),
    previous_secret_valid_until: validUntil,
  };
}

function paymentsWith(target, overrides) {
  return { [target.token]: { [target.paymentId]: approvedPayment(target, overrides) } };
}

// --- W3.1 key format and unknown key ---------------------------------------

test("W3.1 a key that does not match ^[A-Za-z0-9_-]{43}$ answers 404 without creating a client or reading anything", async (t) => {
  const malformed = {
    "empty": "",
    "42 characters": "a".repeat(42),
    "44 characters": "a".repeat(44),
    "plus sign": `${"a".repeat(42)}+`,
    "slash": `${"a".repeat(42)}/`,
    "padding": `${"a".repeat(42)}=`,
    "space": `${"a".repeat(42)} `,
    "newline suffix": `${"a".repeat(43)}\n`,
    "dot segments": "..",
    "an array of valid keys": [STORE_A.webhookKey, STORE_A.webhookKey],
    "missing": undefined,
  };
  for (const [name, webhookKey] of Object.entries(malformed)) {
    await t.test(name, async () => {
      const result = await deliver({ req: delivery(STORE_A, { query: webhookKey === undefined ? { "data.id": STORE_A.paymentId } : { webhookKey, "data.id": STORE_A.paymentId } }) });
      assert.deepEqual(effects(result), expected({ status: 404, body: { error: "not_found" }, clients: 0 }));
      assert.deepEqual(result.calls.order, []);
    });
  }
});

test("W3.1 an unknown but well-formed key answers 404 after one lookup by that key and writes nothing", async () => {
  const result = await deliver(SCENARIOS.unknownKey());
  assert.deepEqual(effects(result), expected({
    status: 404,
    body: { error: "not_found" },
    credentialReads: [[["webhook_key", "Z".repeat(43)]]],
  }));
  assert.deepEqual(result.calls.order, ["credentials.read"]);
});

test("W3.1 the lookup reads only the columns it needs, never by company id", async () => {
  const result = await deliver(SCENARIOS.processed());
  assert.equal(
    result.calls.credentialReads[0].columns,
    "empresa_id, mp_user_id, live_mode, access_token_enc, webhook_secret_enc, previous_webhook_secret_enc, previous_secret_valid_until, key_version, estado",
  );
});

test("W3.1 a failed lookup answers 503 no-store and writes nothing, so Mercado Pago retries", async () => {
  const result = await deliver({ ...SCENARIOS.processed(), lookupError: { message: "db down" } });
  assert.deepEqual(effects(result), expected({
    status: 503,
    body: { error: "store_lookup_failed" },
    noStore: true,
    credentialReads: keyRead(STORE_A),
  }));
});

// --- W3.2 inactive store ----------------------------------------------------
// An inactive store processes nothing, but a receipt is only ever recorded for
// a delivery whose signature was verified with the store's own secret.

const INACTIVE = { A: { estado: "inactivo" } };
const inactiveRows = (overrides = {}) => rowsByKey({ A: { ...INACTIVE.A, ...overrides } });
const credentialsUnavailableLine = (reason) => ({
  level: "warn",
  message: "[mp-webhook] inactive_store_credentials_unavailable",
  payload: { traceId: REQUEST_ID, empresaId: STORE_A.empresaId, reason },
});
const inactiveLines = (result) => result.logs
  .filter((entry) => entry.args[0] === "[mp-webhook] inactive_store_credentials_unavailable")
  .map((entry) => ({ level: entry.level, message: entry.args[0], payload: entry.args[1] }));

test("W3.2 an inactive store with a valid signature answers 200 tienda_inactiva and records the verified receipt with empresa_id; the payment is never fetched", async () => {
  const result = await deliver(SCENARIOS.inactive());
  assert.deepEqual(effects(result), expected({
    body: absorbed("tienda_inactiva"),
    credentialReads: keyRead(STORE_A),
    receiptInserts: [receiptFor(STORE_A)],
    receiptUpdates: [{ estado: "absorbido", detalle: "tienda_inactiva" }],
  }));
  assert.deepEqual(result.calls.order, ["credentials.read", "receipt.insert", "receipt.update"]);
});

test("W3.2 an inactive store verifies with the previous secret inside its window, and not after it", async () => {
  const inside = await deliver({
    req: delivery(STORE_A, { secret: STORE_A.previousSecret }),
    rows: inactiveRows(previousSecretOverrides(STORE_A, WINDOW_OPEN)),
  });
  assert.deepEqual(effects(inside), expected({
    body: absorbed("tienda_inactiva"),
    credentialReads: keyRead(STORE_A),
    receiptInserts: [receiptFor(STORE_A)],
    receiptUpdates: [{ estado: "absorbido", detalle: "tienda_inactiva" }],
  }));
  const after = await deliver({
    req: delivery(STORE_A, { secret: STORE_A.previousSecret }),
    rows: inactiveRows(previousSecretOverrides(STORE_A, WINDOW_CLOSED)),
  });
  assert.deepEqual(effects(after), expected({
    status: 401,
    body: { error: "invalid_webhook_signature" },
    credentialReads: keyRead(STORE_A),
  }));
});

test("W3.2 an inactive store answers 401 to every invalid signature, with no receipt and nothing else written", async (t) => {
  const cases = {
    "signed with another secret": { req: delivery(STORE_A, { secret: "not-the-secret" }) },
    "A's delivery replayed with B's secret": { req: delivery(STORE_A, { secret: STORE_B.secret }) },
    "no signature headers": { req: delivery(STORE_A, { headers: {} }) },
    "no request id": { req: delivery(STORE_A, { headers: { "x-signature": sign({ secret: STORE_A.secret, dataId: STORE_A.paymentId }) } }) },
    "stale ts": { req: delivery(STORE_A, { ts: NOW_SECONDS - 301 }) },
    "future ts": { req: delivery(STORE_A, { ts: NOW_SECONDS + 31 }) },
  };
  for (const [name, options] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await deliver({ ...options, rows: inactiveRows() });
      assert.deepEqual(effects(result), expected({
        status: 401,
        body: { error: "invalid_webhook_signature" },
        credentialReads: keyRead(STORE_A),
      }));
      assert.deepEqual(result.calls.order, ["credentials.read"]);
    });
  }
});

test("W3.2 an inactive store whose secrets cannot be decrypted is absorbed 200 without a receipt, without retry, and logs only the company and a reason", async (t) => {
  const sealedA = credentialRow(STORE_A);
  const cases = {
    "private key of the row's version is missing": { options: { rows: inactiveRows(), env: { MP_CREDENTIALS_PRIVATE_KEY_V1: undefined } }, reason: "key_missing" },
    "wrong private key": { options: { rows: inactiveRows(), env: { MP_CREDENTIALS_PRIVATE_KEY_V1: KEY_PAIRS[2].privateKeyPem } }, reason: "decryption_failed" },
    "tampered webhook secret": { options: { rows: inactiveRows({ webhook_secret_enc: `${sealedA.webhook_secret_enc.slice(0, -4)}AAAA` }) }, reason: "decryption_failed" },
    "secret sealed for another store": { options: { rows: inactiveRows({ webhook_secret_enc: seal({ ...STORE_A, empresaId: STORE_B.empresaId }, "webhook_secret", "x") }) }, reason: "decryption_failed" },
    "previous secret unreadable inside its window": {
      options: { rows: inactiveRows({ previous_webhook_secret_enc: "v1:garbage", previous_secret_valid_until: WINDOW_OPEN }) },
      reason: "decryption_failed",
    },
  };
  for (const [name, { options, reason }] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await deliver({ req: delivery(STORE_A), ...options });
      assert.deepEqual(effects(result), expected({ body: absorbed("tienda_inactiva"), credentialReads: keyRead(STORE_A) }));
      assert.equal(result.headers["Cache-Control"], undefined);
      assert.deepEqual(result.calls.order, ["credentials.read"]);
      assert.deepEqual(inactiveLines(result), [credentialsUnavailableLine(reason)]);
      assert.deepEqual(result.logs.filter((entry) => entry.args[0] === "[mp-webhook] inactive_store_credentials_unavailable").map((entry) => Object.keys(entry.args[1]).sort()), [["empresaId", "reason", "traceId"]]);
    });
  }
});

test("W3.2 an inactive store never needs its access token: an unreadable token does not stop a verified delivery", async () => {
  const result = await deliver({ req: delivery(STORE_A), rows: inactiveRows({ access_token_enc: "v1:garbage" }) });
  assert.deepEqual(effects(result), expected({
    body: absorbed("tienda_inactiva"),
    credentialReads: keyRead(STORE_A),
    receiptInserts: [receiptFor(STORE_A)],
    receiptUpdates: [{ estado: "absorbido", detalle: "tienda_inactiva" }],
  }));
});

test("W3.2 an inactive store absorbs a duplicate delivery without a second receipt update", async () => {
  const result = await deliver({ ...SCENARIOS.inactive(), receiptInsertError: { code: "23505", message: "dup ux_mp_webhook_recepcion_x_request_id" } });
  assert.deepEqual(effects(result), expected({
    body: absorbed("tienda_inactiva"),
    credentialReads: keyRead(STORE_A),
    receiptInserts: [receiptFor(STORE_A)],
  }));
});

test("W3.2 an inactive store whose receipt cannot be written answers 500 so the delivery is retried", async () => {
  const result = await deliver({ ...SCENARIOS.inactive(), receiptInsertError: { code: "XX000", message: "disk full" } });
  assert.deepEqual(effects(result), expected({
    status: 500,
    body: { error: "webhook_receipt_registration_failed", detail: "disk full" },
    credentialReads: keyRead(STORE_A),
    receiptInserts: [receiptFor(STORE_A)],
  }));
});

test("W3.2 an inactive store absorbs a non-payment notification or a signed one without payment id, recording no receipt", async () => {
  const notPayment = await deliver({ ...SCENARIOS.notPayment(), rows: inactiveRows() });
  assert.deepEqual(effects(notPayment), expected({ body: absorbed("tienda_inactiva"), credentialReads: keyRead(STORE_A) }));
  const withoutPaymentId = await deliver({
    rows: inactiveRows(),
    req: delivery(STORE_A, {
      query: { webhookKey: STORE_A.webhookKey },
      body: { type: "payment", live_mode: true, user_id: STORE_A.mpUserId },
      headers: { "x-signature": sign({ secret: STORE_A.secret, dataId: null }), "x-request-id": REQUEST_ID },
    }),
  });
  assert.deepEqual(effects(withoutPaymentId), expected({ body: absorbed("tienda_inactiva"), credentialReads: keyRead(STORE_A) }));
});

test("W3.2 the dev bypass and the lookup fallback do not exist for an inactive store either", async () => {
  const result = await deliver({
    req: delivery(STORE_A, { secret: "wrong", headers: { "x-dev-webhook-bypass": "1", "x-signature": sign({ secret: "wrong", dataId: STORE_A.paymentId }), "x-request-id": REQUEST_ID } }),
    rows: inactiveRows(),
    env: { MP_WEBHOOK_DEV_MODE: "1", MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK: "1" },
  });
  assert.deepEqual(effects(result), expected({
    status: 401,
    body: { error: "invalid_webhook_signature" },
    credentialReads: keyRead(STORE_A),
  }));
});

// --- W3.3 decryption fails closed ------------------------------------------

test("W3.3 any decryption failure answers 503 no-store and nothing else is written or fetched", async (t) => {
  const sealedA = credentialRow(STORE_A);
  const sealedB = credentialRow(STORE_B);
  const cases = {
    "private key of the row's version is missing": SCENARIOS.keyMissing(),
    "private key of another version is the only one set": {
      req: delivery(STORE_B),
      env: { MP_CREDENTIALS_PRIVATE_KEY_V2: undefined, MP_CREDENTIALS_PRIVATE_KEY_V1: KEY_PAIRS[1].privateKeyPem },
    },
    "wrong private key for the version": { req: delivery(STORE_A), env: { MP_CREDENTIALS_PRIVATE_KEY_V1: KEY_PAIRS[2].privateKeyPem } },
    "tampered webhook secret ciphertext": SCENARIOS.tamperedSecret(),
    "tampered access token ciphertext": { req: delivery(STORE_A), rows: rowsByKey({ A: { access_token_enc: `${sealedA.access_token_enc.slice(0, -4)}AAAA` } }) },
    "secret ciphertext sealed for another store": { req: delivery(STORE_A), rows: rowsByKey({ A: { webhook_secret_enc: seal({ ...STORE_A, empresaId: STORE_B.empresaId }, "webhook_secret", "x") } }) },
    "token ciphertext in the secret column (field mismatch)": { req: delivery(STORE_A), rows: rowsByKey({ A: { webhook_secret_enc: sealedA.access_token_enc } }) },
    "ciphertext sealed with another key version": { req: delivery(STORE_A), rows: rowsByKey({ A: { key_version: 2 } }) },
    "not a sealed value": { req: delivery(STORE_A), rows: rowsByKey({ A: { webhook_secret_enc: "plain-text-secret" } }) },
    "previous secret ciphertext unreadable inside its window": {
      req: delivery(STORE_A),
      rows: rowsByKey({ A: { previous_webhook_secret_enc: `${sealedB.webhook_secret_enc}`, previous_secret_valid_until: WINDOW_OPEN } }),
    },
  };
  for (const [name, options] of Object.entries(cases)) {
    await t.test(name, async () => {
      const target = options.req.query.webhookKey === STORE_B.webhookKey ? STORE_B : STORE_A;
      const result = await deliver(options);
      assert.deepEqual(effects(result), expected({
        status: 503,
        body: { error: "credentials_unavailable" },
        noStore: true,
        credentialReads: keyRead(target),
      }));
      assert.deepEqual(result.calls.order, ["credentials.read"]);
    });
  }
});

test("W3.3 the secret and the token are opened with the private key of the row's own version", async () => {
  const [a, b] = [await deliver(SCENARIOS.processed()), await deliver(SCENARIOS.processedB())];
  assert.deepEqual(effects(a), processedEffects(STORE_A));
  assert.deepEqual(effects(b), processedEffects(STORE_B));
});

// --- W3.4 signature ---------------------------------------------------------

test("W3.4 a delivery signed with the store's secret is processed", async () => {
  const result = await deliver(SCENARIOS.processed());
  assert.deepEqual(effects(result), processedEffects(STORE_A));
  assert.deepEqual(result.calls.order, [
    "credentials.read", "receipt.insert", "fetch", "attempt.read", "attempt.update", "rpc", "receipt.update",
  ]);
});

test("W3.4 every invalid signature answers 401 and writes nothing (no receipt, no fetch)", async (t) => {
  const bad = (headers) => ({ req: delivery(STORE_A, { headers: { "x-request-id": REQUEST_ID, ...headers } }) });
  const goodSignature = sign({ secret: STORE_A.secret, dataId: STORE_A.paymentId });
  const cases = {
    "signed with another secret": SCENARIOS.invalidSignature(),
    "signed with the platform-style secret of no store": { req: delivery(STORE_A, { secret: "secret-store-b" }) },
    "no signature header": { req: delivery(STORE_A, { headers: { "x-request-id": REQUEST_ID } }) },
    "no request id": bad({ "x-signature": goodSignature, "x-request-id": undefined }),
    "stale ts": { req: delivery(STORE_A, { ts: NOW_SECONDS - 301 }) },
    "future ts": { req: delivery(STORE_A, { ts: NOW_SECONDS + 31 }) },
    "stale ts signed with the previous secret inside its window": {
      req: delivery(STORE_A, { secret: STORE_A.previousSecret, ts: NOW_SECONDS - 301 }),
      rows: rowsByKey({ A: previousSecretOverrides(STORE_A, WINDOW_OPEN) }),
    },
    "signed for another payment id": { req: delivery(STORE_A, { headers: { "x-signature": sign({ secret: STORE_A.secret, dataId: "999" }), "x-request-id": REQUEST_ID } }) },
  };
  for (const [name, options] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await deliver(options);
      assert.deepEqual(effects(result), expected({
        status: 401,
        body: { error: "invalid_webhook_signature" },
        credentialReads: keyRead(STORE_A),
      }));
      assert.deepEqual(result.calls.order, ["credentials.read"]);
    });
  }
});

test("W3.4 a real delivery of store A replayed to store B's route answers 401 (B's secret), nothing written", async () => {
  const result = await deliver(SCENARIOS.replayToOtherStore());
  assert.deepEqual(effects(result), expected({
    status: 401,
    body: { error: "invalid_webhook_signature" },
    credentialReads: keyRead(STORE_B),
  }));
});

test("W3.4 the previous secret verifies while previous_secret_valid_until is in the future", async () => {
  const result = await deliver(SCENARIOS.previousSecret());
  assert.deepEqual(effects(result), processedEffects(STORE_A));
  const [line] = result.logs.filter((entry) => entry.args[0] === "[mp-webhook] signature_previous_secret_used");
  assert.deepEqual(line.args[1], { empresaId: STORE_A.empresaId, traceId: REQUEST_ID });
});

test("W3.4 the current secret still verifies while a previous one is also valid", async () => {
  const result = await deliver({ req: delivery(STORE_A), rows: rowsByKey({ A: previousSecretOverrides(STORE_A, WINDOW_OPEN) }) });
  assert.deepEqual(effects(result), processedEffects(STORE_A));
  assert.equal(result.logs.some((entry) => entry.args[0] === "[mp-webhook] signature_previous_secret_used"), false);
});

test("W3.4 the previous secret is rejected once its window ended or at the very instant it ends, and never decrypted", async (t) => {
  for (const [name, validUntil] of [["closed an hour ago", WINDOW_CLOSED], ["ends exactly now", WINDOW_EDGE], ["unparseable date", "not-a-date"]]) {
    await t.test(name, async () => {
      const result = await deliver({
        req: delivery(STORE_A, { secret: STORE_A.previousSecret }),
        rows: rowsByKey({ A: previousSecretOverrides(STORE_A, validUntil) }),
      });
      assert.deepEqual(effects(result), expected({
        status: 401,
        body: { error: "invalid_webhook_signature" },
        credentialReads: keyRead(STORE_A),
      }));
    });
  }
});

test("W3.4 an expired previous secret that cannot be decrypted does not block current-secret deliveries", async () => {
  const result = await deliver({
    req: delivery(STORE_A),
    rows: rowsByKey({ A: { previous_webhook_secret_enc: "v1:garbage", previous_secret_valid_until: WINDOW_CLOSED } }),
  });
  assert.deepEqual(effects(result), processedEffects(STORE_A));
});

test("W3.4 another store's previous secret never verifies", async () => {
  const result = await deliver({
    req: delivery(STORE_A, { secret: STORE_B.previousSecret }),
    rows: rowsByKey({ A: previousSecretOverrides(STORE_A, WINDOW_OPEN), B: previousSecretOverrides(STORE_B, WINDOW_OPEN) }),
  });
  assert.equal(result.status, 401);
  assert.deepEqual(effects(result).receiptInserts, []);
});

test("W3.4 the dev bypass and the lookup fallback do not exist on the per-store route", async () => {
  const mock = {
    ...bodyFor(STORE_A),
    dev_mock_payment: { id: STORE_A.paymentId, status: "approved", external_reference: STORE_A.attemptId },
  };
  const bypass = await deliver({
    req: delivery(STORE_A, { body: mock, headers: { "x-dev-webhook-bypass": "1" } }),
    env: { MP_WEBHOOK_DEV_MODE: "1" },
  });
  const fallback = await deliver({
    req: delivery(STORE_A, { secret: "wrong" }),
    env: { MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK: "1" },
  });
  for (const result of [bypass, fallback]) {
    assert.deepEqual(effects(result), expected({
      status: 401,
      body: { error: "invalid_webhook_signature" },
      credentialReads: keyRead(STORE_A),
    }));
  }
});

test("W3.4 a non-payment notification is absorbed after the credentials resolve, without receipt or fetch", async () => {
  const result = await deliver(SCENARIOS.notPayment());
  assert.deepEqual(effects(result), expected({
    body: absorbed("not_payment_event"),
    credentialReads: keyRead(STORE_A),
  }));
});

test("W3.4 a signed notification without a payment id is absorbed before any receipt", async () => {
  const result = await deliver({
    req: delivery(STORE_A, {
      query: { webhookKey: STORE_A.webhookKey },
      body: { type: "payment", live_mode: true, user_id: STORE_A.mpUserId },
      headers: { "x-signature": sign({ secret: STORE_A.secret, dataId: null }), "x-request-id": REQUEST_ID },
    }),
  });
  assert.deepEqual(effects(result), expected({ body: absorbed("missing_payment_id"), credentialReads: keyRead(STORE_A) }));
});

// --- W3.5 receipt before any absorb decision --------------------------------

test("W3.5 the receipt carries empresa_id and is written before the payment is fetched", async () => {
  const result = await deliver(SCENARIOS.processedB());
  assert.deepEqual(result.calls.receiptInserts, [receiptFor(STORE_B)]);
  assert.ok(result.calls.order.indexOf("receipt.insert") < result.calls.order.indexOf("fetch"));
});

test("W3.5 every absorb decision after authentication leaves a receipt with empresa_id", async (t) => {
  const cases = {
    bodyUserMismatch: SCENARIOS.bodyUserMismatch(),
    bodyLiveModeMismatch: SCENARIOS.bodyLiveModeMismatch(),
    foreignPaymentId: SCENARIOS.foreignPaymentId(),
    collectorMismatch: SCENARIOS.collectorMismatch(),
    paymentLiveModeMismatch: SCENARIOS.paymentLiveModeMismatch(),
    noExternalReference: SCENARIOS.noExternalReference(),
    foreignAttempt: SCENARIOS.foreignAttempt(),
    pending: SCENARIOS.pending(),
  };
  for (const [name, options] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await deliver(options);
      assert.equal(result.calls.receiptInserts.length, 1);
      assert.equal(result.calls.receiptInserts[0].empresa_id, options.req.query.webhookKey === STORE_B.webhookKey ? STORE_B.empresaId : STORE_A.empresaId);
      assert.equal(result.calls.order.indexOf("receipt.insert"), 1, "the receipt is the first write, right after the credentials read");
    });
  }
});

test("W3.5 a duplicate whose existing receipt cannot be found for the store is absorbed by the existing guards: no fetch, no attempt access, no RPC", async (t) => {
  for (const constraint of ["x_request_id", "provider_event_id"].flatMap((identifier) =>
    ["", "_empresa", "_legacy"].map((suffix) => `ux_mp_webhook_recepcion_${identifier}${suffix}`))) {
    await t.test(constraint, async () => {
      const result = await deliver({ ...SCENARIOS.duplicate(), receiptInsertError: { code: "23505", message: `duplicate key value violates unique constraint "${constraint}"` } });
      assert.deepEqual(effects(result), expected({
        body: { ok: true, absorbed: true, reason: "duplicate_delivery", paymentId: STORE_A.paymentId },
        credentialReads: keyRead(STORE_A),
        receiptInserts: [receiptFor(STORE_A)],
        receiptReads: [duplicateReadFilters(constraint.includes("provider_event_id") ? "provider_event_id" : "x_request_id")],
      }));
      const [registration] = result.logs.filter((entry) => entry.args[0] === "[mp-webhook] receipt_registration").map((entry) => entry.args[1].registration);
      assert.equal(registration.reason, constraint.includes("provider_event_id") ? "duplicate_provider_event_id" : "duplicate_x_request_id");
    });
  }
});

test("W3.5 a receipt that cannot be written answers 500 and neither fetches nor processes", async () => {
  const result = await deliver({ ...SCENARIOS.processed(), receiptInsertError: { code: "XX000", message: "disk full" } });
  assert.deepEqual(effects(result), expected({
    status: 500,
    body: { error: "webhook_receipt_registration_failed", detail: "disk full" },
    credentialReads: keyRead(STORE_A),
    receiptInserts: [receiptFor(STORE_A)],
  }));
});

test("W3.5 a body without id or action registers null event id and action, still with empresa_id", async () => {
  const result = await deliver({ req: delivery(STORE_A, { body: { type: "payment", live_mode: true, user_id: STORE_A.mpUserId } }) });
  assert.deepEqual(result.calls.receiptInserts, [receiptFor(STORE_A, { provider_event_id: null, action: null })]);
  assert.equal(result.status, 200);
});

// --- W3.6 body account checks -----------------------------------------------

test("W3.6 a body whose user_id or live_mode differs from the store is absorbed cuenta_no_coincide, before any fetch", async (t) => {
  const cases = {
    "user_id of another store": SCENARIOS.bodyUserMismatch(),
    "live_mode differs": SCENARIOS.bodyLiveModeMismatch(),
    "user_id missing": { req: delivery(STORE_A, { body: bodyFor(STORE_A, { user_id: undefined }) }) },
    "live_mode missing": { req: delivery(STORE_A, { body: bodyFor(STORE_A, { live_mode: undefined }) }) },
    "live_mode as a string": { req: delivery(STORE_A, { body: bodyFor(STORE_A, { live_mode: "true" }) }) },
    "user_id of a prefix of the account": { req: delivery(STORE_A, { body: bodyFor(STORE_A, { user_id: "10000" }) }) },
  };
  for (const [name, options] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await deliver(options);
      assert.deepEqual(effects(result), absorbedAfterReceipt(STORE_A, "cuenta_no_coincide"));
      assert.deepEqual(result.calls.order, ["credentials.read", "receipt.insert", "receipt.update"]);
    });
  }
});

test("W3.6 the account id may arrive as a string and a test seller matches live_mode false", async () => {
  const asString = await deliver({ req: delivery(STORE_A, { body: bodyFor(STORE_A, { user_id: String(STORE_A.mpUserId) }) }) });
  assert.deepEqual(effects(asString), processedEffects(STORE_A));
  const testSeller = await deliver({ req: delivery(STORE_T) });
  assert.deepEqual(effects(testSeller), processedEffects(STORE_T));
  const testSellerLive = await deliver({ req: delivery(STORE_T, { body: bodyFor(STORE_T, { live_mode: true }) }) });
  // Identity permits provider true, but the authoritative payment is false:
  // disagreement still rejects before attempt access or mutation.
  assert.deepEqual(effects(testSellerLive), absorbedAfterReceipt(STORE_T, "cuenta_no_coincide", {
    fetches: [{ url: "https://api.mercadopago.com/users/me", authorization: `Bearer ${STORE_T.token}` }, fetchOf(STORE_T)],
  }));
});

// --- W3.7 payment fetch and account checks ----------------------------------

test("W3.7 the payment is fetched once with THIS store's token, never another's", async () => {
  for (const target of [STORE_A, STORE_B]) {
    const result = await deliver({ req: delivery(target) });
    assert.deepEqual(result.calls.fetches, [fetchOf(target)]);
  }
});

test("W3.7 a valid delivery of B carrying A's payment id fails to fetch with B's token and answers 502 (retryable, receipt left as error), nothing else changes", async () => {
  const result = await deliver(SCENARIOS.foreignPaymentId());
  assert.deepEqual(effects(result), expected({
    status: 502,
    body: { error: "payment_lookup_failed", detail: `MercadoPago GET /v1/payments/${STORE_A.paymentId} failed: 404` },
    credentialReads: keyRead(STORE_B),
    receiptInserts: [receiptFor(STORE_B, { payment_id: STORE_A.paymentId })],
    receiptUpdates: [{ estado: "error", detalle: "payment_lookup_failed" }],
    fetches: [fetchOf(STORE_B, STORE_A.paymentId)],
  }));
  assert.deepEqual(result.calls.order, ["credentials.read", "receipt.insert", "fetch", "receipt.update"]);
});

test("W3.7 every payment lookup failure, 404 and 403 included, answers 502 so Mercado Pago retries, and is marked as error", async (t) => {
  const cases = {
    "HTTP 404 (a just-created payment may not be visible yet)": { req: delivery(STORE_A), fetchResult: () => ({ ok: false, status: 404, async text() { return "not found"; } }) },
    "HTTP 403": { req: delivery(STORE_A), fetchResult: () => ({ ok: false, status: 403, async text() { return "forbidden"; } }) },
    "HTTP 500": SCENARIOS.fetchFailure(),
    "HTTP 401 (token rejected)": { req: delivery(STORE_A), fetchResult: () => ({ ok: false, status: 401, async text() { return "unauthorized"; } }) },
    "HTTP 429": { req: delivery(STORE_A), fetchResult: () => ({ ok: false, status: 429, async text() { return "slow down"; } }) },
    "network failure": { req: delivery(STORE_A), fetchResult: () => { throw new Error("network down"); } },
  };
  for (const [name, options] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await deliver(options);
      assert.equal(result.status, 502);
      assert.equal(result.body.error, "payment_lookup_failed");
      assert.deepEqual(effects(result), expected({
        status: 502,
        body: result.body,
        credentialReads: keyRead(STORE_A),
        receiptInserts: [receiptFor(STORE_A)],
        receiptUpdates: [{ estado: "error", detalle: "payment_lookup_failed" }],
        fetches: [fetchOf(STORE_A)],
      }));
    });
  }
});

test("W3.7 a fetched payment of another seller account or mode is absorbed cuenta_no_coincide, attempt untouched", async (t) => {
  const cases = {
    "collector_id of another store": SCENARIOS.collectorMismatch(),
    "collector_id missing": { req: delivery(STORE_A), payments: paymentsWith(STORE_A, { collector_id: undefined }) },
    "live_mode differs": SCENARIOS.paymentLiveModeMismatch(),
    "live_mode missing": { req: delivery(STORE_A), payments: paymentsWith(STORE_A, { live_mode: undefined }) },
  };
  for (const [name, options] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await deliver(options);
      assert.deepEqual(effects(result), absorbedAfterReceipt(STORE_A, "cuenta_no_coincide", { fetches: [fetchOf(STORE_A)] }));
      assert.deepEqual(result.calls.order, ["credentials.read", "receipt.insert", "fetch", "receipt.update"]);
    });
  }
});

test("W3.7 a payment of the right account without external_reference (a Point sale) is absorbed", async (t) => {
  for (const external_reference of [null, "", "   "]) {
    await t.test(JSON.stringify(external_reference), async () => {
      const result = await deliver({ req: delivery(STORE_A), payments: paymentsWith(STORE_A, { external_reference }) });
      assert.deepEqual(effects(result), absorbedAfterReceipt(STORE_A, "payment_without_external_reference", { fetches: [fetchOf(STORE_A)] }));
    });
  }
});

// --- W3.8 attempt scoped by store and account, then the RPC ------------------

test("W3.8 the attempt is read by id AND empresa_id AND mp_user_id", async () => {
  const result = await deliver(SCENARIOS.processedB());
  assert.deepEqual(result.calls.attemptReads.map(({ filters }) => filters), attemptRead(STORE_B));
});

test("W3.8 store B's valid delivery cannot touch store A's attempt: absorbed intento_de_otra_tienda, no update, no RPC", async () => {
  const result = await deliver(SCENARIOS.foreignAttempt());
  assert.deepEqual(effects(result), absorbedAfterReceipt(STORE_B, "intento_de_otra_tienda", {
    receiptInserts: [receiptFor(STORE_B)],
    attemptReads: [[["id", STORE_A.attemptId], ["empresa_id", STORE_B.empresaId], ["mp_user_id", STORE_B.mpUserId]]],
    fetches: [fetchOf(STORE_B)],
  }));
  assert.deepEqual(result.calls.order, ["credentials.read", "receipt.insert", "fetch", "attempt.read", "receipt.update"]);
});

test("W3.8 an attempt of the store but stamped with another account, unstamped, or missing is absorbed", async (t) => {
  const cases = {
    "stamped with another mp_user_id": [{ id: STORE_A.attemptId, empresa_id: STORE_A.empresaId, mp_user_id: 999 }],
    "unstamped (mp_user_id null) is not accepted on a store route": [{ id: STORE_A.attemptId, empresa_id: STORE_A.empresaId, mp_user_id: null }],
    "company of another store": [{ id: STORE_A.attemptId, empresa_id: STORE_B.empresaId, mp_user_id: STORE_A.mpUserId }],
    "no such attempt": [],
  };
  for (const [name, attempts] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await deliver({ req: delivery(STORE_A), attempts });
      assert.deepEqual(effects(result), absorbedAfterReceipt(STORE_A, "intento_de_otra_tienda", {
        attemptReads: attemptRead(STORE_A),
        fetches: [fetchOf(STORE_A)],
      }));
    });
  }
});

test("W3.8 an attempt read error answers 500 db_read_failed, marks the receipt as error and never reaches the RPC", async () => {
  const result = await deliver({ ...SCENARIOS.processed(), intentoReadError: { message: "read boom" } });
  assert.deepEqual(effects(result), expected({
    status: 500,
    body: { error: "db_read_failed", detail: "read boom" },
    credentialReads: keyRead(STORE_A),
    receiptInserts: [receiptFor(STORE_A)],
    receiptUpdates: [{ estado: "error", detalle: "db_read_failed" }],
    attemptReads: attemptRead(STORE_A),
    fetches: [fetchOf(STORE_A)],
  }));
});

test("W3.8 the snapshot update is scoped to the store, a failed update answers 500 and never reaches the RPC", async () => {
  const result = await deliver({ ...SCENARIOS.processed(), intentoUpdateError: { message: "update boom" } });
  assert.deepEqual(effects(result), processedEffects(STORE_A, {
    status: 500,
    body: { error: "db_update_failed", detail: "update boom" },
    receiptUpdates: [{ estado: "error", detalle: "db_update_failed" }],
    rpc: [],
  }));
  const [update] = result.calls.attemptUpdates;
  assert.equal(update.ultimo_evento_tipo, "payment.updated");
  assert.equal(update.notifiedAt, "string");
  assert.deepEqual(update.ultimo_evento_payload, approvedPayment(STORE_A));
});

test("W3.8 a status without internal meaning stores the snapshot, never calls the RPC and is absorbed", async (t) => {
  for (const status of ["pending", "in_process", "refunded", null]) {
    await t.test(String(status), async () => {
      const result = await deliver({ req: delivery(STORE_A), payments: paymentsWith(STORE_A, { status }) });
      assert.deepEqual(effects(result), processedEffects(STORE_A, {
        body: absorbed("payment_status_ignored"),
        receiptUpdates: [{ estado: "absorbido", detalle: "payment_status_ignored" }],
        rpc: [],
      }));
    });
  }
});

test("W3.8 approved, rejected and cancelled map to the internal state and call the RPC exactly once each", async (t) => {
  for (const [mpStatus, internal] of [["approved", "aprobado"], ["rejected", "rechazado"], ["cancelled", "cancelado"], ["REJECTED", "rechazado"]]) {
    await t.test(mpStatus, async () => {
      const result = await deliver({ req: delivery(STORE_B), payments: paymentsWith(STORE_B, { status: mpStatus }) });
      assert.deepEqual(result.calls.rpc, [{
        name: "procesar_notificacion_intento_pago",
        params: { p_intento_pago_id: STORE_B.attemptId, p_estado_objetivo: internal },
      }]);
      assert.equal(result.body.reason, "payment_processed");
    });
  }
});

test("W3.8 RPC outcomes keep today's contract: idempotent replay is a success, failures are distinct and mark the receipt", async (t) => {
  const cases = {
    "replay sin_cambios_idempotente": { rpcData: [rpcRow(STORE_A, "sin_cambios_idempotente")], status: 200, estado: "procesado", detalle: "sin_cambios_idempotente", body: processedBody(STORE_A, "approved", rpcRow(STORE_A, "sin_cambios_idempotente")) },
    "rpc error": { rpcError: { message: "rpc boom" }, status: 500, estado: "error", detalle: "rpc_failed", body: { error: "rpc_failed", detail: "rpc boom" } },
    "rpc without result": { rpcData: [], status: 500, estado: "error", detalle: "rpc_without_result", body: { error: "rpc_without_result" } },
    "approved but not consolidated": {
      rpcData: [rpcRow(STORE_A, "intento_aprobado_no_consolidado", false)],
      status: 409,
      estado: "error",
      detalle: "rpc_semantic_failure:intento_aprobado_no_consolidado",
      body: {
        error: "payment_approved_not_consolidated",
        detail: "intento_aprobado_no_consolidado",
        consolidacion_codigo: "consolidado",
        pedido_estado_final: "pagado",
        intento_pago_consolidado_id: STORE_A.attemptId,
      },
    },
    "other semantic failure": { rpcData: [rpcRow(STORE_A, "intento_inexistente", false)], status: 409, estado: "error", detalle: "rpc_semantic_failure:intento_inexistente", body: { error: "rpc_semantic_failure", detail: "intento_inexistente" } },
  };
  for (const [name, { status, estado, detalle, body, ...rpcOptions }] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await deliver({ req: delivery(STORE_A), ...rpcOptions });
      assert.deepEqual(effects(result), processedEffects(STORE_A, { status, body, receiptUpdates: [{ estado, detalle }] }));
    });
  }
});

test("W3.8 an unexpected exception during processing answers 500 webhook_processing_failed and marks the receipt as error", async () => {
  const result = await deliver({ ...SCENARIOS.processed(), intentoReadThrows: new Error("client exploded") });
  assert.deepEqual(effects(result), expected({
    status: 500,
    body: { error: "webhook_processing_failed", detail: "client exploded" },
    credentialReads: keyRead(STORE_A),
    receiptInserts: [receiptFor(STORE_A)],
    receiptUpdates: [{ estado: "error", detalle: "webhook_processing_failed" }],
    attemptReads: attemptRead(STORE_A),
    fetches: [fetchOf(STORE_A)],
  }));
});

test("W3.1 a client that throws during the key lookup is a lookup failure: 503 no-store", async () => {
  const deps = dependencies();
  const res = response();
  const exploding = { ...deps, mocks: { ...deps.mocks, "@supabase/supabase-js": { createClient: () => ({ from: () => { throw new Error("client exploded"); } }) } } };
  await withEnvironment(exploding, {}, loadRoute, (handler) => handler(SCENARIOS.processed().req, res));
  assert.deepEqual({ status: res.statusCode, body: res.payload, noStore: res.headers["Cache-Control"] }, {
    status: 503,
    body: { error: "store_lookup_failed" },
    noStore: "no-store",
  });
});

// --- Route plumbing ----------------------------------------------------------

test("route: a non-POST request answers 405 with rate-limit headers and touches nothing", async () => {
  for (const method of ["GET", "PUT", "DELETE"]) {
    const result = await deliver({ req: delivery(STORE_A, { method }) });
    assert.deepEqual(effects(result), expected({ status: 405, body: { error: "method_not_allowed" }, clients: 0 }));
    assert.deepEqual(result.headers, { "X-RateLimit-Limit": "120", "X-RateLimit-Remaining": "119", "Retry-After": "60" });
  }
});

test("route: 120 requests per client per minute pass and the 121st answers 429 without touching anything", async () => {
  const ip = uniqueIp();
  const deps = dependencies();
  const responses = [];
  await withEnvironment(deps, {}, loadRoute, async (handler) => {
    for (let i = 0; i < 121; i += 1) {
      const res = response();
      await handler(delivery(STORE_A, { webhookKey: "short", headers: { "x-forwarded-for": ip } }), res);
      responses.push(res);
    }
  });
  assert.ok(responses.slice(0, 120).every((res) => res.statusCode === 404));
  assert.deepEqual({ status: responses[120].statusCode, body: responses[120].payload }, { status: 429, body: { error: "rate_limit_exceeded" } });
  assert.deepEqual(deps.calls.order, []);
});

test("route: a missing Supabase variable answers 500 server_misconfigured and touches nothing", async () => {
  for (const missing of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
    const result = await deliver({ ...SCENARIOS.processed(), env: { [missing]: undefined } });
    assert.deepEqual(effects(result), expected({ status: 500, body: { error: "server_misconfigured" }, clients: 0 }), missing);
  }
});

test("route: the global Mercado Pago variables are never read or required", async () => {
  const result = await deliver({
    ...SCENARIOS.processed(),
    env: { MERCADOPAGO_ACCESS_TOKEN: "global-token", MERCADOPAGO_WEBHOOK_SECRET: "global-secret" },
  });
  assert.deepEqual(effects(result), processedEffects(STORE_A));
  const withoutThem = await deliver(SCENARIOS.processed());
  assert.deepEqual(effects(withoutThem), processedEffects(STORE_A));
  const globalSecretDelivery = await deliver({
    req: delivery(STORE_A, { secret: "global-secret" }),
    env: { MERCADOPAGO_WEBHOOK_SECRET: "global-secret" },
  });
  assert.equal(globalSecretDelivery.status, 401);
});

test("route: the signature age window is 300 s back and 30 s ahead, boundaries included, and MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS shortens it", async () => {
  for (const offset of [-300, 30]) {
    const result = await deliver({ req: delivery(STORE_A, { ts: NOW_SECONDS + offset }) });
    assert.equal(result.status, 200, `offset ${offset}`);
    assert.equal(result.calls.receiptInserts[0].signature_ts, NOW_SECONDS + offset);
  }
  const shortened = await deliver({ req: delivery(STORE_A, { ts: NOW_SECONDS - 61 }), env: { MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS: "60" } });
  assert.equal(shortened.status, 401);
  const invalidSetting = await deliver({ req: delivery(STORE_A, { ts: NOW_SECONDS - 301 }), env: { MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS: "abc" } });
  assert.equal(invalidSetting.status, 401, "an unusable setting falls back to 300 s instead of disabling the check");
});

// --- Shared core: legacy-style context may accept unstamped attempts ---------

test("core: a store context that accepts unstamped attempts reads (id AND empresa_id AND (mp_user_id null OR the account))", async (t) => {
  const core = require(CORE_FILE);
  const context = (overrides = {}) => ({
    empresaId: STORE_A.empresaId,
    mpUserId: STORE_A.mpUserId,
    liveMode: STORE_A.liveMode,
    accessToken: STORE_A.token,
    webhookSecret: STORE_A.secret,
    previousWebhookSecret: null,
    acceptUnstampedAttempts: true,
    ...overrides,
  });
  const cases = {
    "unstamped attempt of the store": { attempts: [{ id: STORE_A.attemptId, empresa_id: STORE_A.empresaId, mp_user_id: null }], processed: true },
    "stamped with the store's account": { attempts: defaultAttempts(), processed: true },
    "stamped with another account": { attempts: [{ id: STORE_A.attemptId, empresa_id: STORE_A.empresaId, mp_user_id: 999 }], processed: false },
    "unstamped attempt of another store": { attempts: [{ id: STORE_A.attemptId, empresa_id: STORE_B.empresaId, mp_user_id: null }], processed: false },
  };
  for (const [name, { attempts, processed }] of Object.entries(cases)) {
    await t.test(name, async () => {
      const deps = dependencies({ attempts });
      const res = response();
      await withEnvironment(deps, {}, async () => core, async (loaded) => {
        await loaded.processMercadoPagoWebhook({
          req: delivery(STORE_A),
          res,
          traceId: REQUEST_ID,
          store: context(),
          policy: { devWebhookMode: false, lookupFallbackEnabled: false, maxSignatureAgeSeconds: 300 },
          createSupabaseClient: () => deps.mocks["@supabase/supabase-js"].createClient("u", "k", {}),
        });
      });
      assert.equal(res.payload.reason, processed ? "payment_processed" : "intento_de_otra_tienda");
      assert.deepEqual(deps.calls.attemptReads[0].filters, [
        ["id", STORE_A.attemptId],
        ["empresa_id", STORE_A.empresaId],
        ["or", `mp_user_id.is.null,mp_user_id.eq.${STORE_A.mpUserId}`],
      ]);
      assert.equal(deps.calls.rpc.length, processed ? 1 : 0);
    });
  }
});

test("core: a store context with an empresa but no account or mode is refused instead of running unscoped", async () => {
  const core = require(CORE_FILE);
  const deps = dependencies();
  await withEnvironment(deps, {}, async () => core, async (loaded) => {
    await assert.rejects(
      loaded.processMercadoPagoWebhook({
        req: delivery(STORE_A),
        res: response(),
        traceId: REQUEST_ID,
        store: { empresaId: STORE_A.empresaId, mpUserId: null, liveMode: null, accessToken: "t", webhookSecret: "s", previousWebhookSecret: null, acceptUnstampedAttempts: false },
        policy: { devWebhookMode: false, lookupFallbackEnabled: false, maxSignatureAgeSeconds: 300 },
        createSupabaseClient: () => { throw new Error("must not be created"); },
      }),
      /invalid_store_context/,
    );
  });
  assert.deepEqual(deps.calls.order, []);
});

// --- W6 logs ----------------------------------------------------------------

function sensitiveValues() {
  const values = [];
  for (const target of STORES) {
    const row = credentialRow(target, previousSecretOverrides(target, WINDOW_OPEN));
    values.push(
      target.token,
      target.secret,
      target.previousSecret,
      target.webhookKey,
      row.access_token_enc,
      row.webhook_secret_enc,
      row.previous_webhook_secret_enc,
    );
  }
  for (const pair of Object.values(KEY_PAIRS)) {
    values.push(pair.privateKeyPem, pair.privateKeyPem.replace(/-----[A-Z ]+-----|\s/g, ""));
  }
  return values;
}

const W6_SCENARIOS = {
  ...SCENARIOS,
  processedWithDebugLogging: () => ({ ...SCENARIOS.processed(), env: { MP_WEBHOOK_DEBUG_FULL: "true" } }),
  inactiveWithoutKeys: () => ({ ...SCENARIOS.inactive(), env: { MP_CREDENTIALS_PRIVATE_KEY_V1: undefined } }),
  inactiveInvalidSignature: () => ({ ...SCENARIOS.inactive(), req: delivery(STORE_A, { secret: "not-the-secret" }) }),
  inactiveWithPreviousSecret: () => ({ req: delivery(STORE_A, { secret: STORE_A.previousSecret }), rows: inactiveRows(previousSecretOverrides(STORE_A, WINDOW_OPEN)) }),
  lookupFailure: () => ({ ...SCENARIOS.processed(), lookupError: { message: "db down" } }),
  malformedKey: () => ({ req: delivery(STORE_A, { webhookKey: STORE_B.webhookKey.slice(1) }) }),
  receiptFailure: () => ({ ...SCENARIOS.processed(), receiptInsertError: { code: "XX000", message: "disk full" } }),
  readFailure: () => ({ ...SCENARIOS.processed(), intentoReadError: { message: "read boom" } }),
  readThrows: () => ({ ...SCENARIOS.processed(), intentoReadThrows: new Error("client exploded") }),
  updateFailure: () => ({ ...SCENARIOS.processed(), intentoUpdateError: { message: "update boom" } }),
  expiredPrevious: () => ({ req: delivery(STORE_A, { secret: STORE_A.previousSecret }), rows: rowsByKey({ A: previousSecretOverrides(STORE_A, WINDOW_CLOSED) }) }),
  previousCorrupt: () => ({ req: delivery(STORE_A), rows: rowsByKey({ A: { previous_webhook_secret_enc: "v1:garbage", previous_secret_valid_until: WINDOW_OPEN } }) }),
  methodNotAllowed: () => ({ req: delivery(STORE_A, { method: "GET" }) }),
  upstreamErrorEchoingTheToken: () => ({
    req: delivery(STORE_A),
    fetchResult: () => ({ ok: false, status: 500, async text() { return `upstream error for ${STORE_A.token}`; } }),
  }),
};

// Cases that end before a store is resolved from the key.
const BEFORE_STORE_RESOLVED = new Set(["unknownKey", "lookupFailure", "malformedKey", "methodNotAllowed"]);

test("W6 no token, secret, ciphertext, webhook_key or private key appears in any log line of any route case", async () => {
  const sensitive = sensitiveValues();
  let lines = 0;
  for (const [name, scenario] of Object.entries(W6_SCENARIOS)) {
    const result = await deliver(scenario());
    for (const { args } of result.logs) {
      lines += 1;
      const text = [util.inspect(args, { depth: 10, breakLength: Infinity }), JSON.stringify(args)].join("\n");
      for (const value of sensitive) {
        assert.ok(!text.includes(value), `${name}: log line leaks a sensitive value: ${String(args[0])}`);
      }
    }
  }
  assert.ok(lines > 60, `expected the matrix to produce log lines, got ${lines}`);
});

test("W6 the full computed signature is never logged by the per-store route, even with MP_WEBHOOK_DEBUG_FULL=true", async () => {
  const result = await deliver(W6_SCENARIOS.processedWithDebugLogging());
  assert.equal(result.status, 200);
  assert.equal(result.logs.some((entry) => entry.args[0] === "[mp-webhook] signature_compare_full"), false);
  const calculated = crypto.createHmac("sha256", STORE_A.secret).update(`id:${STORE_A.paymentId};request-id:${REQUEST_ID};ts:${NOW_SECONDS};`).digest("hex");
  for (const { args } of result.logs) assert.ok(!util.inspect(args, { depth: 10 }).includes(calculated));
});

test("W6 an upstream error body that echoes the token reaches neither the logs nor the response", async () => {
  const result = await deliver(W6_SCENARIOS.upstreamErrorEchoingTheToken());
  assert.equal(result.status, 502);
  assert.deepEqual(result.body, {
    error: "payment_lookup_failed",
    detail: `MercadoPago GET /v1/payments/${STORE_A.paymentId} failed: 500`,
  });
  for (const { args } of result.logs) assert.ok(!util.inspect(args, { depth: 10 }).includes(STORE_A.token));
});

test("W6 every log line of a resolved store carries empresa_id; lines before the store is resolved carry none", async () => {
  let checked = 0;
  for (const [name, scenario] of Object.entries(W6_SCENARIOS)) {
    const options = scenario();
    const result = await deliver(options);
    const target = STORES.find((candidate) => candidate.webhookKey === options.req.query.webhookKey);
    for (const { args } of result.logs) {
      checked += 1;
      const line = `${name}: ${String(args[0])}`;
      if (BEFORE_STORE_RESOLVED.has(name)) {
        assert.equal(args[1]?.empresaId, undefined, `${line} has no store yet`);
      } else {
        assert.equal(args[1]?.empresaId, target.empresaId, `${line} carries empresa_id`);
      }
    }
  }
  assert.ok(checked > 60);
});

test("W6 the lines that identify a rejection carry the reason and the company, never the key", async () => {
  const unknown = await deliver(SCENARIOS.unknownKey());
  assert.deepEqual(unknown.logs.map((entry) => [entry.level, entry.args[0], entry.args[1]]), [
    ["log", "[mp-webhook] store_not_found", { traceId: REQUEST_ID }],
  ]);
  const decryption = await deliver(SCENARIOS.tamperedSecret());
  assert.deepEqual(decryption.logs.map((entry) => [entry.level, entry.args[0], entry.args[1]]), [
    ["error", "[mp-webhook] credentials_unavailable", { traceId: REQUEST_ID, empresaId: STORE_A.empresaId, reason: "decryption_failed" }],
  ]);
  const missingKey = await deliver(SCENARIOS.keyMissing());
  assert.deepEqual(missingKey.logs.map((entry) => [entry.level, entry.args[0], entry.args[1]]), [
    ["error", "[mp-webhook] credentials_unavailable", { traceId: REQUEST_ID, empresaId: STORE_B.empresaId, reason: "key_missing" }],
  ]);
});

// --- W5 legacy route pinned to one store ---------------------------------------
// POST /api/webhooks/mercadopago serves preferences created before W4. It acts
// as the one store named by MP_LEGACY_WEBHOOK_EMPRESA_ID (here store A): that
// row's credentials, the same safe handling as the store route, and attempts
// without mp_user_id of that company are accepted too.

const LEGACY_ENV = { MP_LEGACY_WEBHOOK_EMPRESA_ID: STORE_A.empresaId };
const UNKNOWN_EMPRESA_ID = "99999999-9999-4999-8999-999999999999";

function legacyDelivery(target, options = {}) {
  return delivery(target, { query: { "data.id": options.paymentId ?? target.paymentId }, ...options });
}

function legacyDeliver({ env, ...options }) {
  return deliver({ routeFile: LEGACY_ROUTE_FILE, env: { ...LEGACY_ENV, ...env }, ...options });
}

const legacyRead = (empresaId = STORE_A.empresaId) => [[["empresa_id", empresaId]]];
const legacyAttemptRead = (attemptId = STORE_A.attemptId) => [[
  ["id", attemptId],
  ["empresa_id", STORE_A.empresaId],
  ["or", `mp_user_id.is.null,mp_user_id.eq.${STORE_A.mpUserId}`],
]];
const unstampedAttempt = (overrides = {}) => [{ id: STORE_A.attemptId, empresa_id: STORE_A.empresaId, mp_user_id: null, ...overrides }];

function legacyProcessed(overrides = {}) {
  return processedEffects(STORE_A, { credentialReads: legacyRead(), attemptReads: legacyAttemptRead(), ...overrides });
}

function legacyAbsorbedAfterReceipt(reason, overrides = {}) {
  return absorbedAfterReceipt(STORE_A, reason, {
    credentialReads: legacyRead(),
    attemptReads: legacyAttemptRead(),
    fetches: [fetchOf(STORE_A)],
    ...overrides,
  });
}

const legacyNotConfigured = { error: "legacy_store_not_configured" };

test("W5 an attempt of the pinned company without mp_user_id (created before the switch) is processed with that store's credentials", async () => {
  const result = await legacyDeliver({ req: legacyDelivery(STORE_A), attempts: unstampedAttempt() });
  assert.deepEqual(effects(result), legacyProcessed());
  assert.deepEqual(result.calls.order, [
    "credentials.read", "receipt.insert", "fetch", "attempt.read", "attempt.update", "rpc", "receipt.update",
  ]);
});

test("W5 an attempt stamped with the pinned store's account is processed too", async () => {
  const result = await legacyDeliver({ req: legacyDelivery(STORE_A) });
  assert.deepEqual(effects(result), legacyProcessed());
});

test("W5 the row is read by the pinned company id only and with the same columns as the store route", async () => {
  const result = await legacyDeliver({ req: legacyDelivery(STORE_A) });
  assert.deepEqual(result.calls.credentialReads, [{
    columns: "empresa_id, mp_user_id, live_mode, access_token_enc, webhook_secret_enc, previous_webhook_secret_enc, previous_secret_valid_until, key_version, estado",
    filters: [["empresa_id", STORE_A.empresaId]],
  }]);
});

test("W5 the pinned company is the one named by the variable, not a default store", async () => {
  const result = await legacyDeliver({ req: legacyDelivery(STORE_B), env: { MP_LEGACY_WEBHOOK_EMPRESA_ID: STORE_B.empresaId } });
  assert.deepEqual(effects(result), processedEffects(STORE_B, {
    credentialReads: legacyRead(STORE_B.empresaId),
    attemptReads: [[
      ["id", STORE_B.attemptId],
      ["empresa_id", STORE_B.empresaId],
      ["or", `mp_user_id.is.null,mp_user_id.eq.${STORE_B.mpUserId}`],
    ]],
  }));
});

test("W5 an attempt that does not belong to the pinned store is absorbed intento_de_otra_tienda: no update, no RPC", async (t) => {
  const cases = {
    "a payment of the pinned account carrying another store's attempt": {
      payments: paymentsWith(STORE_A, { external_reference: STORE_B.attemptId }),
      attemptId: STORE_B.attemptId,
    },
    "an unstamped attempt of another company": { attempts: unstampedAttempt({ empresa_id: STORE_B.empresaId }) },
    "an attempt of the pinned company stamped with another account": { attempts: unstampedAttempt({ mp_user_id: 999 }) },
    "no such attempt": { attempts: [] },
  };
  for (const [name, { attemptId, ...options }] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await legacyDeliver({ req: legacyDelivery(STORE_A), ...options });
      assert.deepEqual(effects(result), legacyAbsorbedAfterReceipt("intento_de_otra_tienda", {
        attemptReads: legacyAttemptRead(attemptId),
      }));
      assert.deepEqual(result.calls.order, ["credentials.read", "receipt.insert", "fetch", "attempt.read", "receipt.update"]);
    });
  }
});

test("W5 a missing variable (or a blank or malformed one) answers 503 no-store, creates no client and writes nothing", async (t) => {
  for (const [name, value] of [["missing", undefined], ["blank", ""], ["whitespace", "   "], ["not a uuid", "raeyz"]]) {
    await t.test(name, async () => {
      const result = await legacyDeliver({ req: legacyDelivery(STORE_A), env: { MP_LEGACY_WEBHOOK_EMPRESA_ID: value } });
      assert.deepEqual(effects(result), expected({ status: 503, body: legacyNotConfigured, noStore: true, clients: 0 }));
      assert.deepEqual(result.calls.order, []);
      assert.deepEqual(
        result.logs.map((entry) => [entry.level, entry.args[0], entry.args[1]]),
        [["error", "[mp-webhook] legacy_store_not_configured", { traceId: REQUEST_ID, reason: "variable_missing" }]],
      );
    });
  }
});

test("W5 a pinned company without a credentials row answers 503 no-store after one lookup and writes nothing", async () => {
  const result = await legacyDeliver({
    req: legacyDelivery(STORE_A),
    env: { MP_LEGACY_WEBHOOK_EMPRESA_ID: UNKNOWN_EMPRESA_ID },
  });
  assert.deepEqual(effects(result), expected({
    status: 503,
    body: legacyNotConfigured,
    noStore: true,
    credentialReads: legacyRead(UNKNOWN_EMPRESA_ID),
  }));
  assert.deepEqual(result.calls.order, ["credentials.read"]);
  assert.deepEqual(
    result.logs.map((entry) => [entry.level, entry.args[0], entry.args[1]]),
    [["error", "[mp-webhook] legacy_store_not_configured", { traceId: REQUEST_ID, reason: "row_missing", empresaId: UNKNOWN_EMPRESA_ID }]],
  );
});

test("W5 a failed lookup answers 503 no-store and writes nothing, so Mercado Pago retries", async () => {
  const result = await legacyDeliver({ req: legacyDelivery(STORE_A), lookupError: { message: "db down" } });
  assert.deepEqual(effects(result), expected({
    status: 503,
    body: { error: "store_lookup_failed" },
    noStore: true,
    credentialReads: legacyRead(),
  }));
  assert.deepEqual(result.calls.order, ["credentials.read"]);
});

test("W5 a missing Supabase variable answers 500 server_misconfigured and touches nothing", async () => {
  for (const missing of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
    const result = await legacyDeliver({ req: legacyDelivery(STORE_A), env: { [missing]: undefined } });
    assert.deepEqual(effects(result), expected({ status: 500, body: { error: "server_misconfigured" }, clients: 0 }), missing);
    const [line] = result.logs.filter((entry) => entry.args[0] === "[mp-webhook] server_misconfigured").map((entry) => entry.args[1]);
    assert.deepEqual(line, {
      traceId: REQUEST_ID,
      hasSupabaseUrl: missing !== "NEXT_PUBLIC_SUPABASE_URL",
      hasServiceRole: missing !== "SUPABASE_SERVICE_ROLE_KEY",
    });
  }
});

test("W5 a non-POST request answers 405 and touches nothing", async () => {
  const result = await legacyDeliver({ req: legacyDelivery(STORE_A, { method: "GET" }) });
  assert.deepEqual(effects(result), expected({ status: 405, body: { error: "method_not_allowed" }, clients: 0 }));
});

test("W5 an inactive pinned store absorbs a verified delivery with a receipt carrying empresa_id and never fetches the payment", async () => {
  const result = await legacyDeliver({ req: legacyDelivery(STORE_A), rows: inactiveRows() });
  assert.deepEqual(effects(result), expected({
    body: absorbed("tienda_inactiva"),
    credentialReads: legacyRead(),
    receiptInserts: [receiptFor(STORE_A)],
    receiptUpdates: [{ estado: "absorbido", detalle: "tienda_inactiva" }],
  }));
  assert.deepEqual(result.calls.order, ["credentials.read", "receipt.insert", "receipt.update"]);
});

test("W5 an inactive pinned store answers 401 to an invalid signature, with no receipt", async () => {
  const result = await legacyDeliver({ req: legacyDelivery(STORE_A, { secret: "not-the-secret" }), rows: inactiveRows() });
  assert.deepEqual(effects(result), expected({
    status: 401,
    body: { error: "invalid_webhook_signature" },
    credentialReads: legacyRead(),
  }));
  assert.deepEqual(result.calls.order, ["credentials.read"]);
});

test("W5 an inactive pinned store whose secrets cannot be decrypted is absorbed without a receipt or retry", async () => {
  const result = await legacyDeliver({
    req: legacyDelivery(STORE_A),
    rows: inactiveRows(),
    env: { MP_CREDENTIALS_PRIVATE_KEY_V1: undefined },
  });
  assert.deepEqual(effects(result), expected({ body: absorbed("tienda_inactiva"), credentialReads: legacyRead() }));
  assert.equal(result.headers["Cache-Control"], undefined);
  assert.deepEqual(inactiveLines(result), [credentialsUnavailableLine("key_missing")]);
});

test("W5 a decryption failure of the pinned store answers 503 no-store and nothing else is written or fetched", async (t) => {
  const sealedA = credentialRow(STORE_A);
  const cases = {
    "private key of the row's version is missing": { env: { MP_CREDENTIALS_PRIVATE_KEY_V1: undefined } },
    "wrong private key": { env: { MP_CREDENTIALS_PRIVATE_KEY_V1: KEY_PAIRS[2].privateKeyPem } },
    "tampered webhook secret": { rows: rowsByKey({ A: { webhook_secret_enc: `${sealedA.webhook_secret_enc.slice(0, -4)}AAAA` } }) },
    "tampered access token": { rows: rowsByKey({ A: { access_token_enc: `${sealedA.access_token_enc.slice(0, -4)}AAAA` } }) },
    "token sealed for another store": { rows: rowsByKey({ A: { access_token_enc: seal({ ...STORE_A, empresaId: STORE_B.empresaId }, "access_token", "x") } }) },
  };
  for (const [name, options] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await legacyDeliver({ req: legacyDelivery(STORE_A), ...options });
      assert.deepEqual(effects(result), expected({
        status: 503,
        body: { error: "credentials_unavailable" },
        noStore: true,
        credentialReads: legacyRead(),
      }));
      assert.deepEqual(result.calls.order, ["credentials.read"]);
    });
  }
});

test("W5 signatures: only the pinned store's secret verifies, and the previous one only inside its window", async () => {
  const otherStore = await legacyDeliver({ req: legacyDelivery(STORE_A, { secret: STORE_B.secret }) });
  assert.deepEqual(effects(otherStore), expected({
    status: 401,
    body: { error: "invalid_webhook_signature" },
    credentialReads: legacyRead(),
  }));
  const bDelivery = await legacyDeliver({ req: legacyDelivery(STORE_B) });
  assert.equal(bDelivery.status, 401, "a delivery signed by store B never verifies on the route pinned to A");
  assert.deepEqual(bDelivery.calls.receiptInserts, []);

  const inside = await legacyDeliver({
    req: legacyDelivery(STORE_A, { secret: STORE_A.previousSecret }),
    rows: rowsByKey({ A: previousSecretOverrides(STORE_A, WINDOW_OPEN) }),
  });
  assert.deepEqual(effects(inside), legacyProcessed());
  const after = await legacyDeliver({
    req: legacyDelivery(STORE_A, { secret: STORE_A.previousSecret }),
    rows: rowsByKey({ A: previousSecretOverrides(STORE_A, WINDOW_CLOSED) }),
  });
  assert.equal(after.status, 401);
  assert.deepEqual(after.calls.receiptInserts, []);
});

test("W5 a body or a payment of another seller account or mode is absorbed cuenta_no_coincide", async (t) => {
  const cases = {
    "body user_id of another account": { req: legacyDelivery(STORE_A, { body: bodyFor(STORE_A, { user_id: STORE_B.mpUserId }) }), fetched: false },
    "body live_mode differs": { req: legacyDelivery(STORE_A, { body: bodyFor(STORE_A, { live_mode: false }) }), fetched: false },
    "payment collector of another account": { req: legacyDelivery(STORE_A), payments: paymentsWith(STORE_A, { collector_id: STORE_B.mpUserId }), fetched: true },
    "payment live_mode differs": { req: legacyDelivery(STORE_A), payments: paymentsWith(STORE_A, { live_mode: false }), fetched: true },
  };
  for (const [name, { fetched, ...options }] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await legacyDeliver(options);
      assert.deepEqual(effects(result), expected({
        body: absorbed("cuenta_no_coincide"),
        credentialReads: legacyRead(),
        receiptInserts: [receiptFor(STORE_A)],
        receiptUpdates: [{ estado: "absorbido", detalle: "cuenta_no_coincide" }],
        fetches: fetched ? [fetchOf(STORE_A)] : [],
      }));
    });
  }
});

test("W5 a duplicate whose existing receipt cannot be found for the store is absorbed by the existing guards", async () => {
  const result = await legacyDeliver({ ...SCENARIOS.duplicate(), req: legacyDelivery(STORE_A) });
  assert.deepEqual(effects(result), expected({
    body: { ok: true, absorbed: true, reason: "duplicate_delivery", paymentId: STORE_A.paymentId },
    credentialReads: legacyRead(),
    receiptInserts: [receiptFor(STORE_A)],
    receiptReads: [duplicateReadFilters("x_request_id")],
  }));
});

test("W5 the global Mercado Pago variables are never read: not required, not used for the token, not used for the signature", async () => {
  const globals = { MERCADOPAGO_ACCESS_TOKEN: "global-token", MERCADOPAGO_WEBHOOK_SECRET: "global-secret" };
  const withGlobals = await legacyDeliver({ req: legacyDelivery(STORE_A), env: globals });
  assert.deepEqual(effects(withGlobals), legacyProcessed());
  const globalSecret = await legacyDeliver({ req: legacyDelivery(STORE_A, { secret: "global-secret" }), env: globals });
  assert.equal(globalSecret.status, 401);
  assert.deepEqual(globalSecret.calls.receiptInserts, []);
});

test("W5 logs: no token, secret, ciphertext, webhook_key or private key appears in any log line, and resolved-store lines carry empresa_id", async () => {
  const sensitive = sensitiveValues();
  const scenarios = {
    processed: () => ({ req: legacyDelivery(STORE_A), attempts: unstampedAttempt() }),
    processedWithDebugLogging: () => ({ req: legacyDelivery(STORE_A), env: { MP_WEBHOOK_DEBUG_FULL: "true" } }),
    otherStoreAttempt: () => ({ req: legacyDelivery(STORE_A), attempts: [] }),
    invalidSignature: () => ({ req: legacyDelivery(STORE_A, { secret: "not-the-secret" }) }),
    inactive: () => ({ req: legacyDelivery(STORE_A), rows: inactiveRows() }),
    inactiveWithoutKeys: () => ({ req: legacyDelivery(STORE_A), rows: inactiveRows(), env: { MP_CREDENTIALS_PRIVATE_KEY_V1: undefined } }),
    decryptionFailure: () => ({ req: legacyDelivery(STORE_A), env: { MP_CREDENTIALS_PRIVATE_KEY_V1: undefined } }),
    accountMismatch: () => ({ req: legacyDelivery(STORE_A), payments: paymentsWith(STORE_A, { collector_id: STORE_B.mpUserId }) }),
    upstreamErrorEchoingTheToken: () => ({
      req: legacyDelivery(STORE_A),
      fetchResult: () => ({ ok: false, status: 500, async text() { return `upstream error for ${STORE_A.token}`; } }),
    }),
    lookupFailure: () => ({ req: legacyDelivery(STORE_A), lookupError: { message: "db down" } }),
    rowMissing: () => ({ req: legacyDelivery(STORE_A), env: { MP_LEGACY_WEBHOOK_EMPRESA_ID: UNKNOWN_EMPRESA_ID } }),
    variableMissing: () => ({ req: legacyDelivery(STORE_A), env: { MP_LEGACY_WEBHOOK_EMPRESA_ID: undefined } }),
  };
  const withoutStore = new Set(["lookupFailure", "variableMissing"]);
  let lines = 0;
  for (const [name, scenario] of Object.entries(scenarios)) {
    const result = await legacyDeliver(scenario());
    for (const { args } of result.logs) {
      lines += 1;
      const text = [util.inspect(args, { depth: 10, breakLength: Infinity }), JSON.stringify(args)].join("\n");
      for (const value of sensitive) assert.ok(!text.includes(value), `${name}: log line leaks a sensitive value: ${String(args[0])}`);
      if (!withoutStore.has(name) && name !== "rowMissing") {
        assert.equal(args[1]?.empresaId, STORE_A.empresaId, `${name}: ${String(args[0])} carries empresa_id`);
      }
    }
    assert.equal(result.logs.some((entry) => entry.args[0] === "[mp-webhook] signature_compare_full"), false, name);
  }
  assert.ok(lines > 30, `expected the matrix to produce log lines, got ${lines}`);
});

// --- T13 retryable failures stay retryable ------------------------------------
// The receipt is recorded before the payment is fetched and the unique indexes
// on x_request_id / provider_event_id ignore its estado, so a retry after a
// 502/500/409 must find the unfinished receipt and process the delivery
// instead of being answered as a duplicate. 'recibido' and 'error' are
// unfinished; 'procesado' and 'absorbido' are terminal. The receipts table is
// shared between the deliveries of one case, as it is in the database.

const ORIGINAL_REQUEST_ID = "req-original-0001";

const ROUTES = {
  "per-store route": {
    deliver: (options) => deliver(options),
    request: () => delivery(STORE_A),
    credentialReads: () => keyRead(STORE_A),
    attemptReads: () => attemptRead(STORE_A),
  },
  "legacy route": {
    deliver: (options) => legacyDeliver(options),
    request: () => legacyDelivery(STORE_A),
    credentialReads: () => legacyRead(),
    attemptReads: () => legacyAttemptRead(),
  },
};

// How a delivery can collide with an existing receipt, and which receipt
// identifies it afterwards.
const COLLISIONS = {
  "same x-request-id": { requestId: REQUEST_ID, column: "x_request_id" },
  "same provider event id under another request id": { requestId: ORIGINAL_REQUEST_ID, column: "provider_event_id" },
};

const OUTCOME = "intento_aprobado_y_consolidado";

function storedReceipt(target, { estado, detalle = null, requestId = REQUEST_ID, empresaId = target.empresaId }) {
  return { ...receiptFor(target, { x_request_id: requestId, empresa_id: empresaId }), estado, detalle };
}

const receiptRow = (requestId, estado, detalle, empresaId = STORE_A.empresaId) => ({
  x_request_id: requestId,
  provider_event_id: String(EVENT_ID),
  empresa_id: empresaId,
  estado,
  detalle,
});

const receiptTable = (result) => result.receipts.map(({ x_request_id: requestId, estado, detalle, empresa_id: empresaId }) => (
  receiptRow(requestId, estado, detalle, empresaId)
));

// Delivery whose receipt is already recorded: processed or not, the insert is
// attempted (and rejected) exactly once and the colliding receipt is read once.
const afterDuplicate = (column) => ({
  receiptInserts: [receiptFor(STORE_A)],
  receiptReads: [duplicateReadFilters(column)],
});

const duplicateBody = { ok: true, absorbed: true, reason: "duplicate_delivery", paymentId: STORE_A.paymentId };

function duplicateEffects(route, column) {
  return expected({ body: duplicateBody, credentialReads: route.credentialReads(), ...afterDuplicate(column) });
}

// Effects of a delivery that was fetched, correlated and processed.
function routeProcessed(route, overrides = {}) {
  return processedEffects(STORE_A, { credentialReads: route.credentialReads(), attemptReads: route.attemptReads(), ...overrides });
}

// Effects of a delivery that stopped before an attempt was read.
function routeStopped(route, overrides = {}) {
  return expected({ credentialReads: route.credentialReads(), receiptInserts: [receiptFor(STORE_A)], ...overrides });
}

const DUPLICATE_ORDER = ["credentials.read", "receipt.insert", "receipt.read"];

test("T13 a duplicate of a terminal receipt is answered duplicate_delivery and nothing is fetched, read, written or processed", async (t) => {
  for (const [routeName, route] of Object.entries(ROUTES)) {
    for (const [collision, { requestId, column }] of Object.entries(COLLISIONS)) {
      for (const [estado, detalle] of [["procesado", OUTCOME], ["absorbido", "payment_status_ignored"]]) {
        await t.test(`${routeName}: ${estado}, ${collision}`, async () => {
          const receipts = [storedReceipt(STORE_A, { estado, detalle, requestId })];
          const result = await route.deliver({ req: route.request(), receipts });
          assert.deepEqual(effects(result), duplicateEffects(route, column));
          assert.deepEqual(result.calls.order, DUPLICATE_ORDER);
          assert.deepEqual(receiptTable(result), [receiptRow(requestId, estado, detalle)]);
        });
      }
    }
  }
});

test("T13 the colliding receipt is read by the colliding column, scoped to the store, selecting only what the decision needs", async () => {
  const receipts = [storedReceipt(STORE_A, { estado: "procesado", detalle: OUTCOME })];
  const result = await deliver({ req: delivery(STORE_A), receipts });
  assert.deepEqual(result.calls.receiptReads, [{
    columns: "x_request_id, estado",
    filters: [["x_request_id", REQUEST_ID], ["empresa_id", STORE_A.empresaId]],
  }]);
});

test("T13 a duplicate of an unfinished receipt (recibido or error) is processed once to completion on the existing receipt, with no second insert", async (t) => {
  for (const [routeName, route] of Object.entries(ROUTES)) {
    for (const [collision, { requestId, column }] of Object.entries(COLLISIONS)) {
      for (const [estado, detalle] of [["recibido", null], ["error", "payment_lookup_failed"]]) {
        await t.test(`${routeName}: ${estado}, ${collision}`, async () => {
          const receipts = [storedReceipt(STORE_A, { estado, detalle, requestId })];
          const result = await route.deliver({ req: route.request(), receipts });
          assert.deepEqual(effects(result), routeProcessed(route, {
            ...afterDuplicate(column),
            receiptUpdates: [{ estado: "procesado", detalle: OUTCOME }],
          }));
          assert.deepEqual(result.calls.order, [
            "credentials.read", "receipt.insert", "receipt.read", "fetch", "attempt.read", "attempt.update", "rpc", "receipt.update",
          ]);
          assert.deepEqual(
            result.calls.receiptUpdates.map(({ column: updated, value }) => [updated, value]),
            [["x_request_id", requestId]],
            "the existing receipt is the one updated, found by its own request id",
          );
          assert.deepEqual(receiptTable(result), [receiptRow(requestId, "procesado", OUTCOME)]);
        });
      }
    }
  }
});

test("T13 an unfinished receipt reprocessed and then absorbed ends terminal, keyed by the existing receipt", async (t) => {
  const cases = {
    "payment of another seller account": {
      payments: paymentsWith(STORE_A, { collector_id: STORE_B.mpUserId }),
      stopped: { body: absorbed("cuenta_no_coincide"), fetches: [fetchOf(STORE_A)], receiptUpdates: [{ estado: "absorbido", detalle: "cuenta_no_coincide" }] },
      detalle: "cuenta_no_coincide",
    },
    "payment status without internal meaning": {
      payments: paymentsWith(STORE_A, { status: "pending" }),
      processed: { body: absorbed("payment_status_ignored"), rpc: [], receiptUpdates: [{ estado: "absorbido", detalle: "payment_status_ignored" }] },
      detalle: "payment_status_ignored",
    },
  };
  for (const [routeName, route] of Object.entries(ROUTES)) {
    for (const [name, { payments, stopped, processed, detalle }] of Object.entries(cases)) {
      await t.test(`${routeName}: ${name}`, async () => {
        const receipts = [storedReceipt(STORE_A, { estado: "error", detalle: "payment_lookup_failed", requestId: ORIGINAL_REQUEST_ID })];
        const result = await route.deliver({ req: route.request(), receipts, payments });
        const shared = afterDuplicate("provider_event_id");
        assert.deepEqual(effects(result), processed
          ? routeProcessed(route, { ...shared, ...processed })
          : routeStopped(route, { ...shared, ...stopped }));
        assert.deepEqual(receiptTable(result), [receiptRow(ORIGINAL_REQUEST_ID, "absorbido", detalle)]);
      });
    }
  }
});

test("T13 a duplicate whose receipt belongs to another store or to no store is absorbed as a duplicate and never processed", async (t) => {
  const cases = {
    "receipt of another store (same request id)": {
      receipts: [storedReceipt(STORE_B, { estado: "recibido" })],
      column: "x_request_id",
      decision: { decision: "absorb_not_found", receiptEstado: null, readError: null },
    },
    "unfinished receipt of another store (same event id)": {
      receipts: [storedReceipt(STORE_B, { estado: "error", detalle: "rpc_failed", requestId: ORIGINAL_REQUEST_ID })],
      column: "provider_event_id",
      decision: { decision: "absorb_not_found", receiptEstado: null, readError: null },
    },
    "receipt from before empresa_id existed": {
      receipts: [storedReceipt(STORE_A, { estado: "recibido", empresaId: null })],
      column: "x_request_id",
      decision: { decision: "absorb_not_found", receiptEstado: null, readError: null },
    },

  };
  for (const [routeName, route] of Object.entries(ROUTES)) {
    for (const [name, { column, decision, level = "log", ...options }] of Object.entries(cases)) {
      await t.test(`${routeName}: ${name}`, async () => {
        const before = options.receipts.map((row) => ({ ...row }));
        const result = await route.deliver({ req: route.request(), ...options });
        assert.deepEqual(effects(result), duplicateEffects(route, column));
        assert.deepEqual(result.calls.order, DUPLICATE_ORDER);
        assert.deepEqual(
          result.receipts,
          before,
          "the receipt that is not this store's (or could not be read) is left exactly as it was",
        );
        assert.deepEqual(
          result.logs.filter((entry) => entry.args[0] === "[mp-webhook] receipt_duplicate").map((entry) => [entry.level, entry.args[1]]),
          [[level, { traceId: REQUEST_ID, empresaId: STORE_A.empresaId, paymentId: STORE_A.paymentId, reason: `duplicate_${column}`, ...decision }]],
        );
        assert.ok(!util.inspect(result.logs, { depth: 10 }).includes(STORE_B.empresaId), "the other store's company id is never logged");
      });
    }
  }
});

test("T13 failed deduplication reads remain retryable until one consolidation and an inert terminal duplicate", async (t) => {
  for (const [routeName, route] of Object.entries(ROUTES)) {
    for (const [collision, { requestId, column }] of Object.entries(COLLISIONS)) {
      for (const failure of [
        { receiptReadError: { message: "read boom" } },
        { receiptReadThrows: new Error("client exploded") },
      ]) {
        for (const estado of ["recibido", "error"]) {
          await t.test(`${routeName}: ${collision}, ${Object.keys(failure)[0]}, ${estado}`, async () => {
            const receipts = [storedReceipt(STORE_A, { estado, requestId })];
            const before = structuredClone(receipts);
            // Mocked ledger, not a PostgreSQL exactly-once/concurrency proof.
            const ledger = { order: "pendiente_pago", attempt: "iniciado", stock: 10, consolidations: 0 };
            const initial = { ...ledger };
            const onRpc = () => {
              ledger.order = "pagado";
              ledger.attempt = "aprobado";
              ledger.stock -= 2;
              ledger.consolidations += 1;
            };
            const send = (options = {}) => route.deliver({ req: route.request(), receipts, onRpc, ...options });
            const failed = await send(failure);
            assert.deepEqual(effects(failed), expected({
              status: 500, body: { error: "webhook_receipt_lookup_failed" },
              credentialReads: route.credentialReads(), ...afterDuplicate(column),
            }));
            assert.deepEqual(failed.calls.order, DUPLICATE_ORDER);
            assert.deepEqual(receipts, before);
            assert.deepEqual(ledger, initial);
            const log = failed.logs.find((entry) => entry.args[0] === "[mp-webhook] receipt_duplicate");
            assert.equal(log.level, "error");
            assert.equal(log.args[1].decision, "retry_read_failed");

            const retry = await send();
            assert.deepEqual(effects(retry), routeProcessed(route, {
              ...afterDuplicate(column), receiptUpdates: [{ estado: "procesado", detalle: OUTCOME }],
            }));
            assert.deepEqual(receiptTable(retry), [receiptRow(requestId, "procesado", OUTCOME)]);
            assert.deepEqual(ledger, { order: "pagado", attempt: "aprobado", stock: 8, consolidations: 1 });
            const terminal = await send();
            assert.deepEqual(effects(terminal), duplicateEffects(route, column));
            assert.deepEqual(terminal.calls.order, DUPLICATE_ORDER);
            assert.deepEqual(receiptTable(terminal), receiptTable(retry));
            assert.deepEqual(ledger, { order: "pagado", attempt: "aprobado", stock: 8, consolidations: 1 });
          });
        }
      }
    }
  }
});

test("T13 the duplicate decision is logged with the company, the reason and the receipt's estado", async () => {
  const terminal = await deliver({ req: delivery(STORE_A), receipts: [storedReceipt(STORE_A, { estado: "absorbido", detalle: "cuenta_no_coincide" })] });
  const unfinished = await deliver({ req: delivery(STORE_A), receipts: [storedReceipt(STORE_A, { estado: "error", detalle: "rpc_failed" })] });
  const line = (result) => result.logs.filter((entry) => entry.args[0] === "[mp-webhook] receipt_duplicate").map((entry) => [entry.level, entry.args[1]]);
  assert.deepEqual(line(terminal), [["log", {
    traceId: REQUEST_ID, empresaId: STORE_A.empresaId, paymentId: STORE_A.paymentId,
    reason: "duplicate_x_request_id", decision: "absorb_terminal", receiptEstado: "absorbido", readError: null,
  }]]);
  assert.deepEqual(line(unfinished), [["log", {
    traceId: REQUEST_ID, empresaId: STORE_A.empresaId, paymentId: STORE_A.paymentId,
    reason: "duplicate_x_request_id", decision: "reprocess", receiptEstado: "error", readError: null,
  }]]);
});

const lookupFailure = (status) => () => ({ ok: false, status, async text() { return "upstream"; } });
const lookupBody = (detail) => ({ error: "payment_lookup_failed", detail });
const lookupStatusBody = (status) => lookupBody(`MercadoPago GET /v1/payments/${STORE_A.paymentId} failed: ${status}`);

// Every response that tells Mercado Pago to retry. `effects` is what the first
// delivery does; `estado`/`detalle` is the receipt it leaves (never terminal).
const RETRYABLE_FAILURES = {
  "payment fetch answers 404 (a just-created payment may not be visible yet)": {
    options: { fetchResult: lookupFailure(404) },
    effects: (route) => routeStopped(route, { status: 502, body: lookupStatusBody(404), receiptUpdates: [{ estado: "error", detalle: "payment_lookup_failed" }], fetches: [fetchOf(STORE_A)] }),
    detalle: "payment_lookup_failed",
  },
  "payment fetch answers 403": {
    options: { fetchResult: lookupFailure(403) },
    effects: (route) => routeStopped(route, { status: 502, body: lookupStatusBody(403), receiptUpdates: [{ estado: "error", detalle: "payment_lookup_failed" }], fetches: [fetchOf(STORE_A)] }),
    detalle: "payment_lookup_failed",
  },
  "payment fetch answers 500": {
    options: { fetchResult: lookupFailure(500) },
    effects: (route) => routeStopped(route, { status: 502, body: lookupStatusBody(500), receiptUpdates: [{ estado: "error", detalle: "payment_lookup_failed" }], fetches: [fetchOf(STORE_A)] }),
    detalle: "payment_lookup_failed",
  },
  "payment fetch fails on the network": {
    options: { fetchResult: () => { throw new Error("network down"); } },
    effects: (route) => routeStopped(route, { status: 502, body: lookupBody("network down"), receiptUpdates: [{ estado: "error", detalle: "payment_lookup_failed" }], fetches: [fetchOf(STORE_A)] }),
    detalle: "payment_lookup_failed",
  },
  "attempt read fails": {
    options: { intentoReadError: { message: "read boom" } },
    effects: (route) => routeStopped(route, {
      status: 500,
      body: { error: "db_read_failed", detail: "read boom" },
      receiptUpdates: [{ estado: "error", detalle: "db_read_failed" }],
      attemptReads: route.attemptReads(),
      fetches: [fetchOf(STORE_A)],
    }),
    detalle: "db_read_failed",
  },
  "snapshot update fails": {
    options: { intentoUpdateError: { message: "update boom" } },
    effects: (route) => routeProcessed(route, {
      status: 500,
      body: { error: "db_update_failed", detail: "update boom" },
      receiptUpdates: [{ estado: "error", detalle: "db_update_failed" }],
      rpc: [],
    }),
    detalle: "db_update_failed",
  },
  "RPC fails": {
    options: { rpcError: { message: "rpc boom" } },
    effects: (route) => routeProcessed(route, { status: 500, body: { error: "rpc_failed", detail: "rpc boom" }, receiptUpdates: [{ estado: "error", detalle: "rpc_failed" }] }),
    detalle: "rpc_failed",
  },
  "RPC answers nothing": {
    options: { rpcData: [] },
    effects: (route) => routeProcessed(route, { status: 500, body: { error: "rpc_without_result" }, receiptUpdates: [{ estado: "error", detalle: "rpc_without_result" }] }),
    detalle: "rpc_without_result",
  },
  "RPC approves but does not consolidate (409)": {
    options: { rpcData: [rpcRow(STORE_A, "intento_aprobado_no_consolidado", false)] },
    effects: (route) => routeProcessed(route, {
      status: 409,
      body: {
        error: "payment_approved_not_consolidated",
        detail: "intento_aprobado_no_consolidado",
        consolidacion_codigo: "consolidado",
        pedido_estado_final: "pagado",
        intento_pago_consolidado_id: STORE_A.attemptId,
      },
      receiptUpdates: [{ estado: "error", detalle: "rpc_semantic_failure:intento_aprobado_no_consolidado" }],
    }),
    detalle: "rpc_semantic_failure:intento_aprobado_no_consolidado",
  },
  "RPC semantic failure (409)": {
    options: { rpcData: [rpcRow(STORE_A, "intento_inexistente", false)] },
    effects: (route) => routeProcessed(route, {
      status: 409,
      body: { error: "rpc_semantic_failure", detail: "intento_inexistente" },
      receiptUpdates: [{ estado: "error", detalle: "rpc_semantic_failure:intento_inexistente" }],
    }),
    detalle: "rpc_semantic_failure:intento_inexistente",
  },
  "unexpected exception during processing": {
    options: { intentoReadThrows: new Error("client exploded") },
    effects: (route) => routeStopped(route, {
      status: 500,
      body: { error: "webhook_processing_failed", detail: "client exploded" },
      receiptUpdates: [{ estado: "error", detalle: "webhook_processing_failed" }],
      attemptReads: route.attemptReads(),
      fetches: [fetchOf(STORE_A)],
    }),
    detalle: "webhook_processing_failed",
  },
  "the receipt itself cannot be written (no receipt exists yet)": {
    options: { receiptInsertError: { code: "XX000", message: "disk full" } },
    effects: (route) => routeStopped(route, { status: 500, body: { error: "webhook_receipt_registration_failed", detail: "disk full" } }),
    detalle: null,
  },
};

test("T13 every retryable response leaves the receipt unfinished, the retry processes the delivery once, and the next delivery is a duplicate", async (t) => {
  for (const [routeName, route] of Object.entries(ROUTES)) {
    for (const [name, failure] of Object.entries(RETRYABLE_FAILURES)) {
      await t.test(`${routeName}: ${name}`, async () => {
        const receipts = [];
        const noReceipt = failure.detalle === null;

        const first = await route.deliver({ req: route.request(), receipts, ...failure.options });
        assert.deepEqual(effects(first), failure.effects(route));
        assert.ok([409, 500, 502].includes(first.status), "the first answer asks Mercado Pago to retry");
        assert.deepEqual(receiptTable(first), noReceipt ? [] : [receiptRow(REQUEST_ID, "error", failure.detalle)]);

        const second = await route.deliver({ req: route.request(), receipts });
        assert.deepEqual(
          effects(second),
          routeProcessed(route, noReceipt ? {} : afterDuplicate("x_request_id")),
          "the retry is processed through the normal path, not answered as a duplicate",
        );
        assert.equal(second.status, 200);
        assert.deepEqual(receiptTable(second), [receiptRow(REQUEST_ID, "procesado", OUTCOME)], "one receipt, now terminal");

        const third = await route.deliver({ req: route.request(), receipts });
        assert.deepEqual(effects(third), duplicateEffects(route, "x_request_id"));
        assert.deepEqual(receiptTable(third), [receiptRow(REQUEST_ID, "procesado", OUTCOME)]);
      });
    }
  }
});

test("T13 a retry that ends absorbed leaves the receipt terminal, so the delivery after it is a duplicate even if the payment would now process", async (t) => {
  for (const [routeName, route] of Object.entries(ROUTES)) {
    await t.test(routeName, async () => {
      const receipts = [];

      const first = await route.deliver({ req: route.request(), receipts, fetchResult: lookupFailure(404) });
      assert.equal(first.status, 502);
      assert.deepEqual(receiptTable(first), [receiptRow(REQUEST_ID, "error", "payment_lookup_failed")]);

      const second = await route.deliver({ req: route.request(), receipts, payments: paymentsWith(STORE_A, { collector_id: STORE_B.mpUserId }) });
      assert.deepEqual(effects(second), routeStopped(route, {
        ...afterDuplicate("x_request_id"),
        body: absorbed("cuenta_no_coincide"),
        receiptUpdates: [{ estado: "absorbido", detalle: "cuenta_no_coincide" }],
        fetches: [fetchOf(STORE_A)],
      }));
      assert.deepEqual(receiptTable(second), [receiptRow(REQUEST_ID, "absorbido", "cuenta_no_coincide")]);

      const third = await route.deliver({ req: route.request(), receipts });
      assert.deepEqual(effects(third), duplicateEffects(route, "x_request_id"));
      assert.deepEqual(receiptTable(third), [receiptRow(REQUEST_ID, "absorbido", "cuenta_no_coincide")]);
    });
  }
});

test("T13 an inactive store still absorbs a duplicate without reading or updating any receipt", async () => {
  const receipts = [storedReceipt(STORE_A, { estado: "error", detalle: "rpc_failed" })];
  const result = await deliver({ ...SCENARIOS.inactive(), receipts });
  assert.deepEqual(effects(result), expected({
    body: absorbed("tienda_inactiva"),
    credentialReads: keyRead(STORE_A),
    receiptInserts: [receiptFor(STORE_A)],
  }));
  assert.deepEqual(receiptTable(result), [receiptRow(REQUEST_ID, "error", "rpc_failed")]);
});

test("S1/S2 both routes update only their store receipt when identifiers are shared", async (t) => {
  for (const [name, route] of Object.entries(ROUTES)) {
    for (const state of ["procesado", "error", "absorbido"]) {
      await t.test(`${name}: ${state}`, async () => {
        const foreign = storedReceipt(STORE_A, { estado: "recibido", detalle: null, empresaId: STORE_B.empresaId });
        const legacy = storedReceipt(STORE_A, { estado: "recibido", detalle: null, empresaId: null });
        const receipts = [foreign, legacy];
        const before = structuredClone(receipts);
        const result = await route.deliver({
          req: route.request(), receipts, scopedReceipts: true,
          ...(state === "error" ? { fetchResult: lookupFailure(500) } : {}),
          ...(state === "absorbido" ? { payments: paymentsWith(STORE_A, { status: "pending" }) } : {}),
        });
        assert.deepEqual(effects(result), state === "procesado" ? routeProcessed(route) : state === "error" ? routeStopped(route, {
          status: 502, body: lookupStatusBody(500), fetches: [fetchOf(STORE_A)],
          receiptUpdates: [{ estado: "error", detalle: "payment_lookup_failed" }],
        }) : routeProcessed(route, {
          body: absorbed("payment_status_ignored"),
          rpc: [],
          receiptUpdates: [{ estado: "absorbido", detalle: "payment_status_ignored" }],
        }));
        assert.deepEqual(receipts.slice(0, 2), before, "other company and NULL legacy receipts remain unchanged");
        assert.equal(receipts.length, 3);
        assert.equal(receipts[2].estado, state);
        assert.deepEqual(result.calls.receiptUpdates[0].filters, [["x_request_id", REQUEST_ID], ["empresa_id", STORE_A.empresaId]]);
      });
    }
  }
});
