import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

import { generateCredentialKeyPair, sealCredential } from "../src/lib/mercadoPagoCredentials.ts";

// W1 (odd/tasks/mercadopago-per-store.md): characterization of the legacy
// webhook handler with mocked Supabase and fetch. It was written against the
// global-credentials handler (T9) and updated deliberately for W5, when the
// route became pinned to one store: its token and secret now come from that
// store's sealed credentials (the same values as before), and its account and
// attempt checks are those of a store route.

const require = createRequire(import.meta.url);
const Module = require("node:module");
const ts = require("typescript");

const WEBHOOK_FILE = new URL("../src/pages/api/webhooks/mercadopago/index.ts", import.meta.url);
const API_SECURITY_FILE = new URL("../src/lib/apiSecurity.ts", import.meta.url).pathname;

const LEGACY_EMPRESA_ID = "11111111-1111-4111-8111-111111111111";
const MP_USER_ID = 100001;
const ACCOUNT_FIELDS = { live_mode: true, user_id: MP_USER_ID };
const KEY_PAIR = generateCredentialKeyPair();
const WEBHOOK_SECRET = "webhook-secret-test";
const ACCESS_TOKEN = "access-token-test";
const NOW_SECONDS = 1_800_000_000;
const PAYMENT_ID = "123456789";
const INTENTO_ID = "55555555-5555-4555-8555-555555555555";
const REQUEST_ID = "req-0001";
const PAYMENT_URL = `https://api.mercadopago.com/v1/payments/${PAYMENT_ID}`;

const seal = (field, plaintext) => sealCredential({
  publicKeyPem: KEY_PAIR.publicKeyPem,
  plaintext,
  empresaId: LEGACY_EMPRESA_ID,
  field,
  keyVersion: 1,
});
const STORE_ROW = {
  empresa_id: LEGACY_EMPRESA_ID,
  mp_user_id: MP_USER_ID,
  live_mode: true,
  access_token_enc: seal("access_token", ACCESS_TOKEN),
  webhook_secret_enc: seal("webhook_secret", WEBHOOK_SECRET),
  previous_webhook_secret_enc: null,
  previous_secret_valid_until: null,
  key_version: 1,
  estado: "activo",
};

const BASE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
  MP_LEGACY_WEBHOOK_EMPRESA_ID: LEGACY_EMPRESA_ID,
  MP_CREDENTIALS_PRIVATE_KEY_V1: KEY_PAIR.privateKeyPem,
  NODE_ENV: "test",
};
const OPTIONAL_ENV_KEYS = [
  "MERCADOPAGO_ACCESS_TOKEN",
  "MERCADOPAGO_WEBHOOK_SECRET",
  "MP_WEBHOOK_DEV_MODE",
  "MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK",
  "MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS",
  "MP_WEBHOOK_DEBUG_FULL",
];

const RPC_APPROVED = {
  ok: true,
  codigo_resultado: "intento_aprobado_y_consolidado",
  intento_pago_id: INTENTO_ID,
  pedido_id: "44444444-4444-4444-8444-444444444444",
  estado_anterior: "iniciado",
  estado_actual: "aprobado",
  consolidacion_ejecutada: true,
  consolidacion_ok: true,
  consolidacion_codigo: "consolidado",
  pedido_estado_final: "pagado",
  intento_pago_consolidado_id: INTENTO_ID,
};

let ipCounter = 0;

function uniqueIp() {
  ipCounter += 1;
  return `10.1.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`;
}

function sign({ secret = WEBHOOK_SECRET, dataId = PAYMENT_ID, requestId = REQUEST_ID, ts = NOW_SECONDS } = {}) {
  const parts = [];
  if (dataId) parts.push(`id:${dataId}`);
  parts.push(`request-id:${requestId}`, `ts:${ts}`);
  const v1 = crypto.createHmac("sha256", secret).update(`${parts.join(";")};`).digest("hex");
  return `ts=${ts},v1=${v1}`;
}

function request({ method = "POST", query = { "data.id": PAYMENT_ID }, body, headers, ip } = {}) {
  return {
    method,
    query,
    body: body === undefined
      ? { type: "payment", action: "payment.updated", id: 987654, ...ACCOUNT_FIELDS, data: { id: PAYMENT_ID } }
      : body,
    headers: headers === undefined
      ? { "x-signature": sign(), "x-request-id": REQUEST_ID, "x-forwarded-for": ip ?? uniqueIp() }
      : { "x-forwarded-for": ip ?? uniqueIp(), ...headers },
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

function approvedPayment(overrides = {}) {
  return {
    id: Number(PAYMENT_ID),
    status: "approved",
    status_detail: "accredited",
    external_reference: INTENTO_ID,
    collector_id: MP_USER_ID,
    live_mode: true,
    ...overrides,
  };
}

function dependencies({
  payment = approvedPayment(),
  fetchResult = null,
  receiptInsertError = null,
  intentoRow = { id: INTENTO_ID },
  intentoReadError = null,
  intentoUpdateError = null,
  rpcData = [RPC_APPROVED],
  rpcError = null,
  storeRow = STORE_ROW,
} = {}) {
  const calls = {
    clients: [],
    order: [],
    credentialReads: [],
    receiptInserts: [],
    receiptUpdates: [],
    intentoReads: [],
    intentoFilters: [],
    intentoUpdates: [],
    intentoUpdateFilters: [],
    rpc: [],
    fetches: [],
  };

  const client = {
    from(table) {
      // The pinned store's row is read before anything else; it is recorded
      // apart from `order`, which tracks writes, RPC and Mercado Pago calls.
      if (table === "empresa_mercadopago") {
        const filters = [];
        const builder = {
          eq(column, value) { filters.push([column, value]); return builder; },
          async maybeSingle() {
            calls.credentialReads.push(filters);
            return { data: storeRow, error: null };
          },
        };
        return { select() { return builder; } };
      }
      if (table === "webhook_recepcion_mp") {
        return {
          async insert(payload) {
            calls.order.push("receipt.insert");
            calls.receiptInserts.push(payload);
            return { error: receiptInsertError };
          },
          update(values) {
            return {
              async eq(column, value) {
                calls.order.push("receipt.update");
                calls.receiptUpdates.push({ values, column, value });
                return { error: null };
              },
            };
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
                calls.order.push("intento.read");
                calls.intentoReads.push({ columns, column: filters[0][0], value: filters[0][1] });
                calls.intentoFilters.push(filters);
                return { data: intentoReadError ? null : intentoRow, error: intentoReadError };
              },
            };
            return builder;
          },
          update(values) {
            const filters = [];
            const builder = {
              eq(column, value) { filters.push([column, value]); return builder; },
              then(resolve) {
                calls.order.push("intento.update");
                calls.intentoUpdates.push({ values, column: filters[0][0], value: filters[0][1] });
                calls.intentoUpdateFilters.push(filters);
                resolve({ error: intentoUpdateError });
              },
            };
            return builder;
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    async rpc(name, params) {
      calls.order.push("rpc");
      calls.rpc.push({ name, params });
      return { data: rpcError ? null : rpcData, error: rpcError };
    },
  };

  async function mockedFetch(url, options) {
    calls.order.push("fetch");
    calls.fetches.push({ url, options });
    if (fetchResult) return fetchResult();
    return { ok: true, status: 200, async json() { return payment; }, async text() { return JSON.stringify(payment); } };
  }

  return {
    calls,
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

// Module-level constants of the handler (token, secret, dev mode, lookup
// fallback) are read at load time, so env is set before compiling and restored
// only after the async handler settles.
async function withHandler({ mocks, mockedFetch }, { env = {} } = {}, run) {
  const source = await readFile(WEBHOOK_FILE, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: "index.ts",
  }).outputText;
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
    const loaded = new Module(WEBHOOK_FILE.pathname);
    loaded.filename = WEBHOOK_FILE.pathname;
    loaded.paths = Module._nodeModulePaths(process.cwd());
    loaded._compile(compiled, WEBHOOK_FILE.pathname);
    return await run(loaded.exports.default, logs);
  } finally {
    Module._load = originalLoad;
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    Object.assign(console, originalConsole);
    process.env = originalEnv;
  }
}

async function deliver({ req = request(), env, ...dependencyOptions } = {}) {
  const deps = dependencies(dependencyOptions);
  const res = response();
  const logs = await withHandler(deps, { env }, async (handler, captured) => {
    await handler(req, res);
    return captured;
  });
  return { status: res.statusCode, body: res.payload, headers: res.headers, calls: deps.calls, logs };
}

function logged(result, message) {
  return result.logs.filter((entry) => entry.args[0] === message).map((entry) => entry.args[1]);
}

// The pinned store's row is read (one client, one read) before any delivery is
// judged, so its secret can verify the signature; nothing else is touched.
function assertNothingTouched(result, { storeResolved = true } = {}) {
  assert.equal(result.calls.clients.length, storeResolved ? 1 : 0, "the Supabase client is created only to resolve the pinned store");
  assert.equal(result.calls.credentialReads.length, storeResolved ? 1 : 0, "the pinned store is read once");
  assert.deepEqual(result.calls.order, [], "no receipt, DB write, RPC or Mercado Pago call happens");
}

const INVALID_SIGNATURE = { status: 401, body: { error: "invalid_webhook_signature" } };

function outcome(result) {
  return { status: result.status, body: result.body };
}

// --- Method, rate limit, configuration ------------------------------------

test("W1 method: a non-POST request answers 405 with rate-limit headers and touches nothing", async () => {
  for (const method of ["GET", "PUT", "DELETE"]) {
    const result = await deliver({ req: request({ method }) });
    assert.deepEqual(outcome(result), { status: 405, body: { error: "method_not_allowed" } }, method);
    assert.deepEqual(result.headers, { "X-RateLimit-Limit": "120", "X-RateLimit-Remaining": "119", "Retry-After": "60" });
    assertNothingTouched(result, { storeResolved: false });
  }
});

test("W1 rate limit: 120 requests per client per minute pass, the 121st answers 429 and touches nothing", async () => {
  const ip = uniqueIp();
  const deps = dependencies();
  const responses = [];
  await withHandler(deps, {}, async (handler) => {
    for (let i = 0; i < 121; i += 1) {
      const res = response();
      await handler(request({ body: { type: "merchant_order" }, headers: {}, ip }), res);
      responses.push(res);
    }
  });
  for (const res of responses.slice(0, 120)) {
    assert.deepEqual({ status: res.statusCode, body: res.payload }, {
      status: 200,
      body: { ok: true, absorbed: true, reason: "not_payment_event" },
    });
  }
  assert.deepEqual(responses[0].headers, { "X-RateLimit-Limit": "120", "X-RateLimit-Remaining": "119", "Retry-After": "60" });
  assert.equal(responses[119].headers["X-RateLimit-Remaining"], "0");
  assert.deepEqual({ status: responses[120].statusCode, body: responses[120].payload }, {
    status: 429,
    body: { error: "rate_limit_exceeded" },
  });
  assert.deepEqual(responses[120].headers, { "X-RateLimit-Limit": "120", "X-RateLimit-Remaining": "0", "Retry-After": "60" });
  assert.equal(deps.calls.clients.length, 120, "only the 120 accepted requests resolve the pinned store");
  assert.equal(deps.calls.credentialReads.length, 120);
  assert.deepEqual(deps.calls.order, []);
});

test("W1 rate limit: the budget is per client address", async () => {
  const deps = dependencies();
  await withHandler(deps, {}, async (handler) => {
    const ipA = uniqueIp();
    const ipB = uniqueIp();
    for (let i = 0; i < 120; i += 1) await handler(request({ body: { type: "other" }, headers: {}, ip: ipA }), response());
    const exhausted = response();
    await handler(request({ body: { type: "other" }, headers: {}, ip: ipA }), exhausted);
    const other = response();
    await handler(request({ body: { type: "other" }, headers: {}, ip: ipB }), other);
    assert.equal(exhausted.statusCode, 429);
    assert.equal(other.statusCode, 200);
    assert.equal(other.headers["X-RateLimit-Remaining"], "119");
  });
});

test("W1 configuration: a missing Supabase variable answers 500 server_misconfigured and touches nothing", async () => {
  for (const missing of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
    const result = await deliver({ env: { [missing]: undefined } });
    assert.deepEqual(outcome(result), { status: 500, body: { error: "server_misconfigured" } }, missing);
    assertNothingTouched(result, { storeResolved: false });
    const [line] = logged(result, "[mp-webhook] server_misconfigured");
    assert.equal(line.hasSupabaseUrl, missing !== "NEXT_PUBLIC_SUPABASE_URL");
    assert.equal(line.hasServiceRole, missing !== "SUPABASE_SERVICE_ROLE_KEY");
  }
});

test("W5 configuration: the global Mercado Pago variables are gone; a missing pinned store answers 503 no-store and touches nothing", async () => {
  const withoutGlobals = await deliver();
  assert.equal(withoutGlobals.status, 200, "the route needs neither MERCADOPAGO_ACCESS_TOKEN nor MERCADOPAGO_WEBHOOK_SECRET");

  const missing = await deliver({ env: { MP_LEGACY_WEBHOOK_EMPRESA_ID: undefined } });
  assert.deepEqual(outcome(missing), { status: 503, body: { error: "legacy_store_not_configured" } });
  assert.equal(missing.headers["Cache-Control"], "no-store");
  assertNothingTouched(missing, { storeResolved: false });

  const noRow = await deliver({ storeRow: null });
  assert.deepEqual(outcome(noRow), { status: 503, body: { error: "legacy_store_not_configured" } });
  assert.equal(noRow.headers["Cache-Control"], "no-store");
  assert.equal(noRow.calls.credentialReads.length, 1);
  assert.deepEqual(noRow.calls.order, []);
});

test("W1 event type: a non-payment notification is absorbed before the signature is checked", async () => {
  for (const req of [
    request({ body: { type: "merchant_order", data: { id: "1" } }, headers: {} }),
    request({ body: {}, query: { topic: "plan" }, headers: {} }),
    request({ body: {}, query: {}, headers: {} }),
  ]) {
    const result = await deliver({ req });
    assert.deepEqual(outcome(result), { status: 200, body: { ok: true, absorbed: true, reason: "not_payment_event" } });
    assertNothingTouched(result);
  }
});

test("W1 event type: the type may come from the query string (topic) and is then processed", async () => {
  const result = await deliver({
    req: request({ body: { action: "payment.updated", id: 987654, ...ACCOUNT_FIELDS }, query: { topic: "payment", "data.id": PAYMENT_ID } }),
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.reason, "payment_processed");
  assert.equal(result.calls.rpc.length, 1);
  assert.equal(result.calls.receiptInserts[0].topic, "payment");
});

// --- Signature -------------------------------------------------------------

test("W1 signature: every invalid signature answers 401 and touches nothing", async (t) => {
  const cases = {
    "no x-signature header": { headers: { "x-request-id": REQUEST_ID }, reason: "missing_inputs" },
    "no x-request-id header": { headers: { "x-signature": sign() }, reason: "missing_inputs" },
    "signature without v1": { headers: { "x-signature": `ts=${NOW_SECONDS}`, "x-request-id": REQUEST_ID }, reason: "missing_inputs" },
    "non numeric ts": { headers: { "x-signature": sign({ ts: "abc" }), "x-request-id": REQUEST_ID }, reason: "invalid_ts" },
    "zero ts": { headers: { "x-signature": sign({ ts: "0" }), "x-request-id": REQUEST_ID }, reason: "invalid_ts" },
    "stale ts (301 s old)": { headers: { "x-signature": sign({ ts: NOW_SECONDS - 301 }), "x-request-id": REQUEST_ID }, reason: "stale_ts" },
    "very old ts": { headers: { "x-signature": sign({ ts: NOW_SECONDS - 86_400 }), "x-request-id": REQUEST_ID }, reason: "stale_ts" },
    "future ts (31 s ahead)": { headers: { "x-signature": sign({ ts: NOW_SECONDS + 31 }), "x-request-id": REQUEST_ID }, reason: "future_ts" },
    "signed with another secret": { headers: { "x-signature": sign({ secret: "other-secret" }), "x-request-id": REQUEST_ID }, reason: "invalid_signature" },
    "signed for another payment id": { headers: { "x-signature": sign({ dataId: "999" }), "x-request-id": REQUEST_ID }, reason: "invalid_signature" },
    "signed for another request id": { headers: { "x-signature": sign({ requestId: "req-other" }), "x-request-id": REQUEST_ID }, reason: "invalid_signature" },
    "signed without the payment id": { headers: { "x-signature": sign({ dataId: null }), "x-request-id": REQUEST_ID }, reason: "invalid_signature" },
    "v1 that is not hex": { headers: { "x-signature": `ts=${NOW_SECONDS},v1=zzzz`, "x-request-id": REQUEST_ID }, reason: "invalid_signature" },
    "v1 of the wrong length": { headers: { "x-signature": `ts=${NOW_SECONDS},v1=abcd`, "x-request-id": REQUEST_ID }, reason: "invalid_signature" },
  };
  for (const [name, { headers, reason }] of Object.entries(cases)) {
    await t.test(name, async () => {
      const result = await deliver({ req: request({ headers }) });
      assert.deepEqual(outcome(result), INVALID_SIGNATURE);
      assertNothingTouched(result);
      assert.equal(logged(result, "[mp-webhook] signature")[0].signatureReason, reason);
      assert.equal(logged(result, "[mp-webhook] signature")[0].signatureOk, false);
    });
  }
});

test("W1 signature: only the query data.id is signed; a body-only id fails the signature", async () => {
  const result = await deliver({
    req: request({
      query: {},
      body: { type: "payment", id: 987654, data: { id: PAYMENT_ID } },
      headers: { "x-signature": sign({ dataId: PAYMENT_ID }), "x-request-id": REQUEST_ID },
    }),
  });
  assert.deepEqual(outcome(result), INVALID_SIGNATURE);
  assertNothingTouched(result);
});

test("W1 signature: the age window is 300 s back and 30 s ahead, boundaries included", async () => {
  for (const ts of [NOW_SECONDS - 300, NOW_SECONDS + 30]) {
    const result = await deliver({
      req: request({ headers: { "x-signature": sign({ ts }), "x-request-id": REQUEST_ID } }),
    });
    assert.equal(result.status, 200, `ts offset ${ts - NOW_SECONDS}`);
    assert.equal(result.body.reason, "payment_processed");
    assert.equal(result.calls.rpc.length, 1);
    assert.equal(result.calls.receiptInserts[0].signature_ts, ts);
  }
});

test("W1 signature: MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS shortens the window", async () => {
  const result = await deliver({
    env: { MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS: "60" },
    req: request({ headers: { "x-signature": sign({ ts: NOW_SECONDS - 61 }), "x-request-id": REQUEST_ID } }),
  });
  assert.deepEqual(outcome(result), INVALID_SIGNATURE);
  assertNothingTouched(result);
});

test("W1 payment id: a validly signed notification without a payment id is absorbed and touches nothing", async () => {
  const result = await deliver({
    req: request({
      query: {},
      body: { type: "payment", id: 987654 },
      headers: { "x-signature": sign({ dataId: null }), "x-request-id": REQUEST_ID },
    }),
  });
  assert.deepEqual(outcome(result), { status: 200, body: { ok: true, absorbed: true, reason: "missing_payment_id" } });
  assertNothingTouched(result);
});

// --- Receipt and duplicates --------------------------------------------------

test("W1 duplicate delivery: a unique violation on the receipt is absorbed before any payment fetch, DB write or RPC", async (t) => {
  for (const [name, message] of [
    ["same x-request-id", 'duplicate key value violates unique constraint "ux_mp_webhook_recepcion_x_request_id"'],
    ["same provider event id", 'duplicate key value violates unique constraint "ux_mp_webhook_recepcion_provider_event_id"'],
  ]) {
    await t.test(name, async () => {
      const result = await deliver({ receiptInsertError: { code: "23505", message } });
      assert.deepEqual(outcome(result), {
        status: 200,
        body: { ok: true, absorbed: true, reason: "duplicate_delivery", paymentId: PAYMENT_ID },
      });
      assert.deepEqual(result.calls.order, ["receipt.insert"]);
      assert.equal(result.calls.fetches.length, 0);
      assert.equal(result.calls.rpc.length, 0);
      assert.equal(result.calls.intentoUpdates.length, 0);
      assert.equal(result.calls.receiptUpdates.length, 0);
      const [registration] = logged(result, "[mp-webhook] receipt_registration");
      assert.equal(registration.registration.reason, name === "same x-request-id" ? "duplicate_x_request_id" : "duplicate_provider_event_id");
    });
  }
});

test("W1 receipt: a non-unique receipt failure answers 500 and neither fetches nor processes the payment", async () => {
  const result = await deliver({ receiptInsertError: { code: "XX000", message: "connection reset" } });
  assert.deepEqual(outcome(result), {
    status: 500,
    body: { error: "webhook_receipt_registration_failed", detail: "connection reset" },
  });
  assert.deepEqual(result.calls.order, ["receipt.insert"]);
});

test("W1 receipt: the receipt is registered once, before the fetch, with the verified delivery data", async () => {
  const result = await deliver();
  assert.deepEqual(result.calls.receiptInserts, [{
    provider_event_id: "987654",
    x_request_id: REQUEST_ID,
    payment_id: PAYMENT_ID,
    topic: "payment",
    action: "payment.updated",
    signature_ts: NOW_SECONDS,
    trace_id: REQUEST_ID,
    verification_mode: "signature",
    empresa_id: LEGACY_EMPRESA_ID,
  }]);
  assert.deepEqual(result.calls.order, ["receipt.insert", "fetch", "intento.read", "intento.update", "rpc", "receipt.update"]);
});

test("W1 receipt: a body without id or action registers null event id and action", async () => {
  const result = await deliver({
    req: request({ body: { type: "payment", ...ACCOUNT_FIELDS, data: { id: PAYMENT_ID } } }),
  });
  assert.equal(result.status, 200);
  assert.equal(result.calls.receiptInserts[0].provider_event_id, null);
  assert.equal(result.calls.receiptInserts[0].action, null);
  assert.equal(result.calls.intentoUpdates[0].values.ultimo_evento_tipo, "payment.webhook");
});

// --- Payment fetch -----------------------------------------------------------

test("W1 fetch: the payment is fetched once with the pinned store's token", async () => {
  const result = await deliver();
  assert.deepEqual(result.calls.fetches, [{
    url: PAYMENT_URL,
    options: {
      method: "GET",
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, "Content-Type": "application/json" },
    },
  }]);
  assert.deepEqual(result.calls.clients, [{
    url: BASE_ENV.NEXT_PUBLIC_SUPABASE_URL,
    key: BASE_ENV.SUPABASE_SERVICE_ROLE_KEY,
    options: { auth: { persistSession: false } },
  }]);
});

test("W1 fetch: a Mercado Pago error answers 502 (without the upstream body), marks the receipt as error and reads no attempt", async () => {
  const result = await deliver({
    fetchResult: () => ({ ok: false, status: 500, async text() { return "upstream down" }, async json() { return {}; } }),
  });
  assert.deepEqual(outcome(result), {
    status: 502,
    body: { error: "payment_lookup_failed", detail: `MercadoPago GET /v1/payments/${PAYMENT_ID} failed: 500` },
  });
  assert.deepEqual(result.calls.order, ["receipt.insert", "fetch", "receipt.update"]);
  assert.equal(result.calls.receiptUpdates[0].values.estado, "error");
  assert.equal(result.calls.receiptUpdates[0].values.detalle, "payment_lookup_failed");
  assert.deepEqual(
    { column: result.calls.receiptUpdates[0].column, value: result.calls.receiptUpdates[0].value },
    { column: "x_request_id", value: REQUEST_ID }
  );
  assert.equal(result.calls.rpc.length, 0);
});

test("W5 fetch: a payment Mercado Pago cannot show to the pinned store's token (404/403) is absorbed, reads no attempt", async (t) => {
  for (const status of [404, 403]) {
    await t.test(String(status), async () => {
      const result = await deliver({
        fetchResult: () => ({ ok: false, status, async text() { return "not found" }, async json() { return {}; } }),
      });
      assert.deepEqual(outcome(result), { status: 200, body: { ok: true, absorbed: true, reason: "payment_lookup_failed" } });
      assert.deepEqual(result.calls.order, ["receipt.insert", "fetch", "receipt.update"]);
      assert.equal(result.calls.receiptUpdates[0].values.estado, "absorbido");
      assert.equal(result.calls.receiptUpdates[0].values.detalle, "payment_lookup_failed");
      assert.equal(result.calls.rpc.length, 0);
    });
  }
});

test("W1 fetch: a network failure answers 502 with the error message and no attempt read", async () => {
  const result = await deliver({
    fetchResult: () => { throw new Error("socket hang up"); },
  });
  assert.deepEqual(outcome(result), { status: 502, body: { error: "payment_lookup_failed", detail: "socket hang up" } });
  assert.deepEqual(result.calls.order, ["receipt.insert", "fetch", "receipt.update"]);
  assert.equal(result.calls.receiptUpdates[0].values.detalle, "payment_lookup_failed");
});

// --- Absorbed payments -------------------------------------------------------

test("W1 absorbed: a payment without external_reference (e.g. a Point in-store sale) changes nothing", async (t) => {
  for (const [name, externalReference] of [["null", null], ["missing", undefined], ["blank", "   "]]) {
    await t.test(name, async () => {
      const payment = approvedPayment({ external_reference: externalReference });
      const result = await deliver({ payment });
      assert.deepEqual(outcome(result), {
        status: 200,
        body: { ok: true, absorbed: true, reason: "payment_without_external_reference" },
      });
      assert.deepEqual(result.calls.order, ["receipt.insert", "fetch", "receipt.update"]);
      assert.equal(result.calls.receiptUpdates[0].values.estado, "absorbido");
      assert.equal(result.calls.receiptUpdates[0].values.detalle, "payment_without_external_reference");
      assert.equal(result.calls.intentoReads.length, 0);
      assert.equal(result.calls.intentoUpdates.length, 0);
      assert.equal(result.calls.rpc.length, 0);
    });
  }
});

test("W1 absorbed: an unknown payment attempt is not an attempt of the pinned store and changes nothing", async () => {
  const result = await deliver({ intentoRow: null });
  assert.deepEqual(outcome(result), {
    status: 200,
    body: { ok: true, absorbed: true, reason: "intento_de_otra_tienda" },
  });
  assert.deepEqual(result.calls.order, ["receipt.insert", "fetch", "intento.read", "receipt.update"]);
  assert.deepEqual(result.calls.intentoReads, [{ columns: "id", column: "id", value: INTENTO_ID }]);
  assert.equal(result.calls.receiptUpdates[0].values.estado, "absorbido");
  assert.equal(result.calls.receiptUpdates[0].values.detalle, "intento_de_otra_tienda");
  assert.equal(result.calls.intentoUpdates.length, 0);
  assert.equal(result.calls.rpc.length, 0);
});

test("W5 absorbed: the attempt is looked up by the external reference AND the pinned company, unstamped or stamped with its account", async () => {
  const result = await deliver({ payment: approvedPayment({ external_reference: `  ${INTENTO_ID}  ` }) });
  assert.equal(result.status, 200);
  assert.deepEqual(result.calls.intentoReads, [{ columns: "id", column: "id", value: INTENTO_ID }]);
  assert.deepEqual(result.calls.intentoFilters, [[
    ["id", INTENTO_ID],
    ["empresa_id", LEGACY_EMPRESA_ID],
    ["or", `mp_user_id.is.null,mp_user_id.eq.${MP_USER_ID}`],
  ]]);
  assert.deepEqual(result.calls.intentoUpdates.map((update) => ({ column: update.column, value: update.value })), [
    { column: "id", value: INTENTO_ID },
  ]);
  assert.deepEqual(result.calls.intentoUpdateFilters, [[["id", INTENTO_ID], ["empresa_id", LEGACY_EMPRESA_ID]]]);
  assert.deepEqual(result.calls.credentialReads, [[["empresa_id", LEGACY_EMPRESA_ID]]]);
});

test("W1 absorbed: a status without internal meaning stores the snapshot but never calls the RPC", async (t) => {
  for (const status of ["pending", "in_process", "refunded", "charged_back", "in_mediation", null]) {
    await t.test(String(status), async () => {
      const payment = approvedPayment({ status });
      const result = await deliver({ payment });
      assert.deepEqual(outcome(result), {
        status: 200,
        body: { ok: true, absorbed: true, reason: "payment_status_ignored" },
      });
      assert.deepEqual(result.calls.order, ["receipt.insert", "fetch", "intento.read", "intento.update", "receipt.update"]);
      assert.equal(result.calls.intentoUpdates[0].values.ultimo_evento_payload, payment);
      assert.equal(result.calls.receiptUpdates[0].values.estado, "absorbido");
      assert.equal(result.calls.receiptUpdates[0].values.detalle, "payment_status_ignored");
      assert.equal(result.calls.rpc.length, 0);
    });
  }
});

// --- Processing --------------------------------------------------------------

test("W1 approved: the RPC runs exactly once with the attempt id and the internal state, and the snapshot is stored", async () => {
  const payment = approvedPayment();
  const result = await deliver({ payment });
  assert.deepEqual(outcome(result), {
    status: 200,
    body: {
      ok: true,
      absorbed: true,
      reason: "payment_processed",
      payment_id: PAYMENT_ID,
      intento_pago_id: INTENTO_ID,
      mp_status: "approved",
      signature_verified: true,
      fallback_used: false,
      verification_mode: "signature",
      rpc: RPC_APPROVED,
    },
  });
  assert.deepEqual(result.calls.rpc, [{
    name: "procesar_notificacion_intento_pago",
    params: { p_intento_pago_id: INTENTO_ID, p_estado_objetivo: "aprobado" },
  }]);
  assert.equal(result.calls.intentoUpdates.length, 1);
  const [snapshot] = result.calls.intentoUpdates;
  assert.deepEqual({ column: snapshot.column, value: snapshot.value }, { column: "id", value: INTENTO_ID });
  assert.deepEqual(Object.keys(snapshot.values).sort(), ["external_id", "notificado_en", "ultimo_evento_payload", "ultimo_evento_tipo"]);
  assert.equal(snapshot.values.external_id, PAYMENT_ID);
  assert.equal(snapshot.values.ultimo_evento_tipo, "payment.updated");
  assert.equal(snapshot.values.ultimo_evento_payload, payment);
  assert.match(snapshot.values.notificado_en, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(result.calls.receiptUpdates.length, 1);
  assert.equal(result.calls.receiptUpdates[0].values.estado, "procesado");
  assert.equal(result.calls.receiptUpdates[0].values.detalle, "intento_aprobado_y_consolidado");
  assert.deepEqual(
    { column: result.calls.receiptUpdates[0].column, value: result.calls.receiptUpdates[0].value },
    { column: "x_request_id", value: REQUEST_ID }
  );
  assert.equal(result.calls.fetches.length, 1);
  assert.equal(result.calls.receiptInserts.length, 1);
});

test("W1 approved: the same behavior holds with NODE_ENV=production", async () => {
  const result = await deliver({ env: { NODE_ENV: "production" } });
  assert.equal(result.status, 200);
  assert.equal(result.body.verification_mode, "signature");
  assert.equal(result.body.signature_verified, true);
  assert.equal(result.body.fallback_used, false);
  assert.equal(result.calls.rpc.length, 1);
  assert.equal(result.calls.fetches.length, 1);
});

test("W1 status mapping: approved, rejected and cancelled map to the internal state, case-insensitively, one RPC each", async (t) => {
  for (const [mpStatus, target] of [
    ["approved", "aprobado"],
    ["APPROVED", "aprobado"],
    ["rejected", "rechazado"],
    ["cancelled", "cancelado"],
  ]) {
    await t.test(mpStatus, async () => {
      const result = await deliver({ payment: approvedPayment({ status: mpStatus }) });
      assert.equal(result.status, 200);
      assert.equal(result.body.mp_status, mpStatus);
      assert.deepEqual(result.calls.rpc, [{
        name: "procesar_notificacion_intento_pago",
        params: { p_intento_pago_id: INTENTO_ID, p_estado_objetivo: target },
      }]);
    });
  }
});

test("W1 idempotent replay: an RPC answering sin_cambios_idempotente is a success and is recorded as processed", async () => {
  const rpcRow = { ...RPC_APPROVED, codigo_resultado: "sin_cambios_idempotente", consolidacion_ejecutada: false };
  const result = await deliver({ rpcData: [rpcRow] });
  assert.equal(result.status, 200);
  assert.equal(result.body.reason, "payment_processed");
  assert.deepEqual(result.body.rpc, rpcRow);
  assert.equal(result.calls.rpc.length, 1);
  assert.equal(result.calls.receiptUpdates[0].values.detalle, "sin_cambios_idempotente");
});

test("W1 RPC failures: each is a distinct response and marks the receipt as error", async (t) => {
  const cases = [
    {
      name: "database error",
      options: { rpcError: { message: "deadlock detected" } },
      expected: { status: 500, body: { error: "rpc_failed", detail: "deadlock detected" } },
      detalle: "rpc_failed",
    },
    {
      name: "no row",
      options: { rpcData: [] },
      expected: { status: 500, body: { error: "rpc_without_result" } },
      detalle: "rpc_without_result",
    },
    {
      name: "semantic failure",
      options: { rpcData: [{ ...RPC_APPROVED, ok: false, codigo_resultado: "estado_invalido" }] },
      expected: { status: 409, body: { error: "rpc_semantic_failure", detail: "estado_invalido" } },
      detalle: "rpc_semantic_failure:estado_invalido",
    },
    {
      name: "approved but not consolidated",
      options: {
        rpcData: [{
          ...RPC_APPROVED,
          ok: false,
          codigo_resultado: "intento_aprobado_no_consolidado",
          consolidacion_codigo: "stock_insuficiente",
          pedido_estado_final: "pendiente",
          intento_pago_consolidado_id: null,
        }],
      },
      expected: {
        status: 409,
        body: {
          error: "payment_approved_not_consolidated",
          detail: "intento_aprobado_no_consolidado",
          consolidacion_codigo: "stock_insuficiente",
          pedido_estado_final: "pendiente",
          intento_pago_consolidado_id: null,
        },
      },
      detalle: "rpc_semantic_failure:intento_aprobado_no_consolidado",
    },
  ];
  for (const { name, options, expected, detalle } of cases) {
    await t.test(name, async () => {
      const result = await deliver(options);
      assert.deepEqual(outcome(result), expected);
      assert.equal(result.calls.rpc.length, 1);
      assert.equal(result.calls.receiptUpdates.length, 1);
      assert.equal(result.calls.receiptUpdates[0].values.estado, "error");
      assert.equal(result.calls.receiptUpdates[0].values.detalle, detalle);
    });
  }
});

test("W1 database failures: reading or updating the attempt answers 500 and never reaches the RPC", async () => {
  const read = await deliver({ intentoReadError: { message: "read failed" } });
  assert.deepEqual(outcome(read), { status: 500, body: { error: "db_read_failed", detail: "read failed" } });
  assert.deepEqual(read.calls.order, ["receipt.insert", "fetch", "intento.read", "receipt.update"]);
  assert.equal(read.calls.receiptUpdates[0].values.detalle, "db_read_failed");
  assert.equal(read.calls.receiptUpdates[0].values.estado, "error");

  const update = await deliver({ intentoUpdateError: { message: "update failed" } });
  assert.deepEqual(outcome(update), { status: 500, body: { error: "db_update_failed", detail: "update failed" } });
  assert.deepEqual(update.calls.order, ["receipt.insert", "fetch", "intento.read", "intento.update", "receipt.update"]);
  assert.equal(update.calls.receiptUpdates[0].values.detalle, "db_update_failed");
  assert.equal(update.calls.rpc.length, 0);
});

test("W1 unexpected errors: an exception in processing answers 500 webhook_processing_failed", async () => {
  const deps = dependencies();
  const storeLookupClient = deps.mocks["@supabase/supabase-js"].createClient();
  deps.mocks["@supabase/supabase-js"].createClient = () => ({
    from(table) {
      if (table === "empresa_mercadopago") return storeLookupClient.from(table);
      return {
        async insert() { throw new Error("boom"); },
        update() { return { async eq() { return { error: null }; } }; },
      };
    },
  });
  const res = response();
  await withHandler(deps, {}, (handler) => handler(request(), res));
  assert.deepEqual({ status: res.statusCode, body: res.payload }, {
    status: 500,
    body: { error: "webhook_processing_failed", detail: "boom" },
  });
});

// --- Production gating -------------------------------------------------------

const DEV_BYPASS_REQUEST = (headers = { "x-dev-webhook-bypass": "1" }) => request({
  headers,
  body: {
    type: "payment",
    action: "payment.updated",
    id: 987654,
    ...ACCOUNT_FIELDS,
    data: { id: PAYMENT_ID },
    dev_mock_payment: {
      id: PAYMENT_ID,
      status: "approved",
      status_detail: "accredited",
      external_reference: INTENTO_ID,
      collector_id: MP_USER_ID,
      live_mode: true,
    },
  },
});

test("W1 dev bypass: outside production, with MP_WEBHOOK_DEV_MODE=1 and the header, the mock payment is processed without signature, receipt or fetch", async () => {
  const result = await deliver({ req: DEV_BYPASS_REQUEST(), env: { MP_WEBHOOK_DEV_MODE: "1" } });
  assert.deepEqual(outcome(result), {
    status: 200,
    body: {
      ok: true,
      absorbed: true,
      reason: "payment_processed",
      payment_id: PAYMENT_ID,
      intento_pago_id: INTENTO_ID,
      mp_status: "approved",
      signature_verified: false,
      fallback_used: false,
      verification_mode: "dev_bypass",
      rpc: RPC_APPROVED,
    },
  });
  assert.deepEqual(result.calls.order, ["intento.read", "intento.update", "rpc"]);
  assert.equal(result.calls.fetches.length, 0);
  assert.equal(result.calls.receiptInserts.length, 0);
  assert.equal(result.calls.receiptUpdates.length, 0);
});

test("W1 dev bypass: the header alone, or the mode alone, is not enough", async () => {
  const withoutMode = await deliver({
    req: DEV_BYPASS_REQUEST(),
  });
  assert.deepEqual(outcome(withoutMode), INVALID_SIGNATURE);
  assertNothingTouched(withoutMode);

  const withoutHeader = await deliver({
    req: DEV_BYPASS_REQUEST({}),
    env: { MP_WEBHOOK_DEV_MODE: "1" },
  });
  assert.deepEqual(outcome(withoutHeader), INVALID_SIGNATURE);
  assertNothingTouched(withoutHeader);

  const wrongHeader = await deliver({
    req: DEV_BYPASS_REQUEST({ "x-dev-webhook-bypass": "true" }),
    env: { MP_WEBHOOK_DEV_MODE: "1" },
  });
  assert.deepEqual(outcome(wrongHeader), INVALID_SIGNATURE);
  assertNothingTouched(wrongHeader);
});

test("W1 production: the dev bypass is off even with MP_WEBHOOK_DEV_MODE=1, the header and a mock payment", async () => {
  const result = await deliver({
    req: DEV_BYPASS_REQUEST(),
    env: { NODE_ENV: "production", MP_WEBHOOK_DEV_MODE: "1" },
  });
  assert.deepEqual(outcome(result), INVALID_SIGNATURE);
  assertNothingTouched(result);
  const [signatureLog] = logged(result, "[mp-webhook] signature");
  assert.equal(signatureLog.devBypass, false);
  assert.equal(signatureLog.signatureReason, "missing_inputs");
});

test("W1 production: a validly signed delivery ignores the dev mock payment and fetches the real one", async () => {
  const req = DEV_BYPASS_REQUEST();
  req.headers["x-signature"] = sign();
  req.headers["x-request-id"] = REQUEST_ID;
  req.body.dev_mock_payment.external_reference = "99999999-9999-4999-8999-999999999999";
  const result = await deliver({ req, env: { NODE_ENV: "production", MP_WEBHOOK_DEV_MODE: "1" } });
  assert.equal(result.status, 200);
  assert.equal(result.body.verification_mode, "signature");
  assert.equal(result.body.intento_pago_id, INTENTO_ID);
  assert.equal(result.calls.fetches.length, 1);
  assert.deepEqual(result.calls.rpc, [{
    name: "procesar_notificacion_intento_pago",
    params: { p_intento_pago_id: INTENTO_ID, p_estado_objetivo: "aprobado" },
  }]);
});

const BAD_SIGNATURE_REQUEST = () => request({
  headers: { "x-signature": sign({ secret: "wrong-secret" }), "x-request-id": REQUEST_ID },
});

test("W1 lookup fallback: outside production, with MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK=1 and a payment id, an invalid signature still processes via lookup without a receipt", async () => {
  const result = await deliver({ req: BAD_SIGNATURE_REQUEST(), env: { MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK: "1" } });
  assert.deepEqual(outcome(result), {
    status: 200,
    body: {
      ok: true,
      absorbed: true,
      reason: "payment_processed",
      payment_id: PAYMENT_ID,
      intento_pago_id: INTENTO_ID,
      mp_status: "approved",
      signature_verified: false,
      fallback_used: true,
      verification_mode: "lookup_fallback",
      rpc: RPC_APPROVED,
    },
  });
  assert.equal(result.calls.fetches.length, 1);
  assert.equal(result.calls.rpc.length, 1);
  assert.equal(result.calls.receiptInserts.length, 0);
});

test("W1 lookup fallback: without a payment id the invalid signature is still a 401", async () => {
  const result = await deliver({
    req: request({
      query: {},
      body: { type: "payment" },
      headers: { "x-signature": sign({ secret: "wrong-secret", dataId: null }), "x-request-id": REQUEST_ID },
    }),
    env: { MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK: "1" },
  });
  assert.deepEqual(outcome(result), INVALID_SIGNATURE);
  assertNothingTouched(result);
});

test("W1 lookup fallback: it is off unless MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK=1", async () => {
  for (const value of [undefined, "0", "true"]) {
    const result = await deliver({ req: BAD_SIGNATURE_REQUEST(), env: { MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK: value } });
    assert.deepEqual(outcome(result), INVALID_SIGNATURE, String(value));
    assertNothingTouched(result);
  }
});

test("W1 production: the lookup fallback is off even with MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK=1", async () => {
  const result = await deliver({
    req: BAD_SIGNATURE_REQUEST(),
    env: { NODE_ENV: "production", MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK: "1" },
  });
  assert.deepEqual(outcome(result), INVALID_SIGNATURE);
  assertNothingTouched(result);
  const [signatureLog] = logged(result, "[mp-webhook] signature");
  assert.equal(signatureLog.lookupFallbackEnabled, false);
  assert.equal(signatureLog.shouldAttemptLookupFallback, false);
});

// --- Logs --------------------------------------------------------------------

test("W1 logs: neither the access token nor the webhook secret appears in any log line", async () => {
  const processed = await deliver();
  const rejected = await deliver({ req: BAD_SIGNATURE_REQUEST() });
  const lookupFailed = await deliver({
    fetchResult: () => ({ ok: false, status: 500, async text() { return "upstream"; }, async json() { return {}; } }),
  });
  for (const result of [processed, rejected, lookupFailed]) {
    assert.ok(result.logs.length > 0);
    const text = JSON.stringify(result.logs);
    assert.ok(!text.includes(ACCESS_TOKEN), "access token is not logged");
    assert.ok(!text.includes(WEBHOOK_SECRET), "webhook secret is not logged");
  }
});
