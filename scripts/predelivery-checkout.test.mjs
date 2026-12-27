import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

import { isStorefrontCheckoutEnabled } from "../src/lib/checkoutAvailability.ts";
import { FG_V2_PRESENTATION, resolveStorefrontPresentation } from "../src/lib/storefrontPresentation.ts";
import { checkoutOrderError, checkoutPaymentError } from "../src/lib/buyerCheckout.ts";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const ts = require("typescript");

const EMPRESA_FG = "34f72f79-8a9c-44a9-aa4f-a881a354f3a2";
const EMPRESA_RAEYZ = "669feff4-52e4-4d84-9728-1336d6eb3fed";
const EMPRESA_OTHER = "11111111-1111-4111-8111-111111111111";
const FG_HOST = "fg.localhost";

const PEDIDO_FILE = new URL("../src/pages/api/ecommerce/pedido.ts", import.meta.url);
const INTENTO_FILE = new URL("../src/pages/api/ecommerce/intento-pago.ts", import.meta.url);
const STORE_REQUEST_FILE = new URL("../src/lib/storeRequest.ts", import.meta.url).pathname;
const API_SECURITY_FILE = new URL("../src/lib/apiSecurity.ts", import.meta.url).pathname;
const MERCADOPAGO_PREFERENCE_FILE = new URL("../src/lib/mercadoPagoPreference.ts", import.meta.url).pathname;

const DIRECCION_ID = "33333333-3333-4333-8333-333333333333";
const PEDIDO_ID = "44444444-4444-4444-8444-444444444444";
const IDEMPOTENCY_KEY = "55555555-5555-4555-8555-555555555555";
const ITEMS = [{ producto_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cantidad: 1 }];
const DISABLED_MESSAGE = "Las compras online todavía no están habilitadas en esta tienda. Volvé pronto.";
const PREFERENCE = {
  id: "pref-1",
  init_point: "https://www.mercadopago.com/checkout/v1/redirect?pref_id=pref-1",
};

function request({ host = FG_HOST, headers = {}, body } = {}) {
  return {
    method: "POST",
    headers: { host, authorization: "Bearer buyer-token", ...headers },
    rawHeaders: ["Host", host],
    body,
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

function enterpriseLookupSupabase({ calls, empresaId }) {
  return {
    from(table) {
      assert.equal(table, "empresa_dominio");
      let hostname = null;
      return {
        select() { return this; },
        eq(column, value) { hostname = value; return this; },
        async maybeSingle() {
          calls.lookups.push(hostname);
          return hostname === FG_HOST
            ? { data: { empresa_id: empresaId }, error: null }
            : { data: null, error: null };
        },
      };
    },
    async rpc(name, params) {
      calls.rpc.push({ name, params });
      return { data: [{ pedido_id: PEDIDO_ID, reutilizado: false }], error: null };
    },
  };
}

async function loadHandler(file, mocks, env = {}) {
  const source = await readFile(file, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: file.pathname,
  }).outputText;
  const originalLoad = Module._load;
  const originalEnv = { ...process.env };
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-test-key",
    SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
    APP_BASE_URL: "https://fg.example",
    ...env,
  });
  if (!("STOREFRONT_FG_CHECKOUT_ENABLED" in env)) {
    delete process.env.STOREFRONT_FG_CHECKOUT_ENABLED;
  }
  Module._load = function (id, parent, isMain) {
    if (id in mocks) return mocks[id];
    return originalLoad.call(this, id, parent, isMain);
  };
  try {
    const loaded = new Module(file.pathname);
    loaded.filename = file.pathname;
    loaded.paths = Module._nodeModulePaths(process.cwd());
    loaded._compile(compiled, file.pathname);
    return loaded.exports.default;
  } finally {
    Module._load = originalLoad;
    process.env = originalEnv;
  }
}

async function createFgOrder() {
  const calls = { lookups: [], rpc: [], createClient: [], authCalls: [] };
  const authClient = {
    auth: {
      getUser: async () => {
        calls.authCalls.push("getUser");
        return { data: { user: { id: "auth-user" } }, error: null };
      },
    },
    from() {
      calls.authCalls.push("from");
      return {
        select() { return this; },
        eq() { return this; },
        single: async () => ({ data: { id: "usuario-1" }, error: null }),
      };
    },
  };
  const supabaseServer = enterpriseLookupSupabase({ calls, empresaId: EMPRESA_FG });
  const mocks = {
    "@supabase/supabase-js": {
      createClient: () => {
        calls.createClient.push(true);
        return authClient;
      },
    },
    "../../../lib/supabaseServer": { supabaseServer },
    "../../../lib/storeRequest": require(STORE_REQUEST_FILE),
    "../../../lib/checkoutIdempotency": {
      parseIdempotencyKey: (value) => value,
      createCheckoutRequestFingerprint: () => "f".repeat(64),
    },
    "../../../lib/apiSecurity": {
      ...require(API_SECURITY_FILE),
      checkRateLimit: () => ({ ok: true, limit: 20, remaining: 19, retryAfterSeconds: 60 }),
      applyRateLimitHeaders() {},
    },
  };
  const handler = await loadHandler(PEDIDO_FILE, mocks);
  const res = response();
  await handler(
    request({
      host: FG_HOST,
      headers: {
        origin: `https://${FG_HOST}`,
        "idempotency-key": IDEMPOTENCY_KEY,
      },
      body: { empresa_id: EMPRESA_FG, direccion_envio_id: DIRECCION_ID, items: ITEMS },
    }),
    res,
  );
  return { status: res.statusCode, body: res.payload, headers: res.headers, calls };
}

async function startFgPayment() {
  const calls = {
    lookups: [],
    rpc: [],
    createClient: [],
    credentials: [],
    preferences: [],
    authCalls: [],
  };
  const supabaseServer = enterpriseLookupSupabase({ calls, empresaId: EMPRESA_FG });
  const client = {
    auth: {
      getUser: async () => {
        calls.authCalls.push("getUser");
        return { data: { user: { id: "auth-user" } }, error: null };
      },
    },
    from() {
      calls.authCalls.push("from");
      return {
        select() { return this; },
        eq() { return this; },
        is() { return this; },
        in() { return this; },
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: { id: "usuario-1" }, error: null }),
      };
    },
    async rpc(name, params) {
      calls.rpc.push({ name, params });
      return { data: null, error: null };
    },
  };
  const preferenceModule = require(MERCADOPAGO_PREFERENCE_FILE);
  const mocks = {
    "@supabase/supabase-js": {
      createClient: () => {
        calls.createClient.push(true);
        return client;
      },
    },
    "../../../lib/supabaseServer": { supabaseServer },
    "../../../lib/storeRequest": require(STORE_REQUEST_FILE),
    "../../../lib/storePaymentCredentials": {
      loadStoreMercadoPagoCredentials: async () => {
        calls.credentials.push(true);
        return { ok: false, status: 503, error: "pagos_no_disponibles" };
      },
    },
    "../../../lib/mercadoPagoPreference": {
      ...preferenceModule,
      async createMercadoPagoPreference(params) {
        calls.preferences.push(params);
        return PREFERENCE;
      },
      async reconcileMercadoPagoPreference(params) {
        calls.preferences.push(params);
        return PREFERENCE;
      },
      async recoverMercadoPagoPreference(params) {
        calls.preferences.push(params);
        return PREFERENCE;
      },
    },
    "../../../lib/apiSecurity": {
      ...require(API_SECURITY_FILE),
      checkRateLimit: () => ({ ok: true, limit: 10, remaining: 9, retryAfterSeconds: 60 }),
      applyRateLimitHeaders() {},
    },
  };
  const handler = await loadHandler(INTENTO_FILE, mocks);
  const res = response();
  await handler(request({ host: FG_HOST, body: { pedido_id: PEDIDO_ID } }), res);
  return { status: res.statusCode, body: res.payload, headers: res.headers, calls };
}

test("checkout availability truth table: only FG is disabled unless env override is '1'", () => {
  assert.equal(isStorefrontCheckoutEnabled(EMPRESA_FG, {}), false);
  assert.equal(isStorefrontCheckoutEnabled(EMPRESA_FG, { STOREFRONT_FG_CHECKOUT_ENABLED: "1" }), true);

  for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
    assert.equal(
      isStorefrontCheckoutEnabled(EMPRESA_FG, { STOREFRONT_FG_CHECKOUT_ENABLED: value }),
      false,
      `override value ${JSON.stringify(value)} must not enable checkout`,
    );
  }

  assert.equal(isStorefrontCheckoutEnabled(EMPRESA_FG.toUpperCase(), {}), false);
  assert.equal(isStorefrontCheckoutEnabled(EMPRESA_RAEYZ, {}), true);
  assert.equal(isStorefrontCheckoutEnabled(EMPRESA_RAEYZ, { STOREFRONT_FG_CHECKOUT_ENABLED: "0" }), true);
  assert.equal(isStorefrontCheckoutEnabled(EMPRESA_OTHER, {}), true);
  assert.equal(isStorefrontCheckoutEnabled("", {}), true);
  assert.equal(isStorefrontCheckoutEnabled("not-an-id", {}), true);

  const previous = process.env.STOREFRONT_FG_CHECKOUT_ENABLED;
  try {
    delete process.env.STOREFRONT_FG_CHECKOUT_ENABLED;
    assert.equal(isStorefrontCheckoutEnabled(EMPRESA_FG), false, "default env keeps checkout disabled");
    process.env.STOREFRONT_FG_CHECKOUT_ENABLED = "1";
    assert.equal(isStorefrontCheckoutEnabled(EMPRESA_FG), true, "env override re-enables checkout");
    assert.equal(isStorefrontCheckoutEnabled(EMPRESA_RAEYZ), true);
  } finally {
    if (previous === undefined) delete process.env.STOREFRONT_FG_CHECKOUT_ENABLED;
    else process.env.STOREFRONT_FG_CHECKOUT_ENABLED = previous;
  }
});

test("FG presentation freezes features.checkoutEnabled as false without affecting other stores", () => {
  assert.equal(FG_V2_PRESENTATION.features.checkoutEnabled, false);
  assert.ok(Object.isFrozen(FG_V2_PRESENTATION));
  assert.ok(Object.isFrozen(FG_V2_PRESENTATION.features));
  assert.equal(resolveStorefrontPresentation(EMPRESA_FG), FG_V2_PRESENTATION);
  assert.equal(resolveStorefrontPresentation(EMPRESA_RAEYZ), null);
  assert.equal(resolveStorefrontPresentation(EMPRESA_OTHER), null);
});

test("buyer checkout maps compra_deshabilitada to a clear non-actionable message", () => {
  assert.deepEqual(checkoutOrderError("compra_deshabilitada"), {
    message: DISABLED_MESSAGE,
    action: null,
  });
  assert.deepEqual(checkoutPaymentError("compra_deshabilitada"), {
    message: DISABLED_MESSAGE,
    action: null,
  });
});

test("FG pedido answers 409 compra_deshabilitada before auth, RPC or any side effect", async () => {
  const result = await createFgOrder();
  assert.deepEqual(
    { status: result.status, body: result.body, cache: result.headers["Cache-Control"] },
    { status: 409, body: { error: "compra_deshabilitada" }, cache: "no-store" },
  );
  assert.deepEqual(result.calls.lookups, [FG_HOST]);
  assert.deepEqual(result.calls.createClient, [], "auth/service clients are never created");
  assert.deepEqual(result.calls.authCalls, []);
  assert.deepEqual(result.calls.rpc, [], "order RPC is never called");
});

test("FG intento-pago answers 409 compra_deshabilitada before credentials, attempt or preference", async () => {
  const result = await startFgPayment();
  assert.deepEqual(
    { status: result.status, body: result.body, cache: result.headers["Cache-Control"] },
    { status: 409, body: { error: "compra_deshabilitada" }, cache: "no-store" },
  );
  assert.deepEqual(result.calls.lookups, [FG_HOST]);
  assert.deepEqual(result.calls.createClient, [], "auth/service clients are never created");
  assert.deepEqual(result.calls.authCalls, []);
  assert.deepEqual(result.calls.credentials, [], "MP credentials are never loaded");
  assert.deepEqual(result.calls.rpc, [], "payment attempt RPC is never called");
  assert.deepEqual(result.calls.preferences, [], "MP preference is never created");
});
