import assert from "node:assert/strict";
import test from "node:test";
import { verifyMercadoPagoTestIdentity } from "../src/lib/mercadoPagoAccountIdentity.ts";

const TOKEN = "fake-token-not-a-prefix-proof";
const SELLER = 300003;
const valid = { id: SELLER, site_id: "MLU", tags: ["test_user"] };

async function withFetch(fake, run) {
  const original = globalThis.fetch;
  globalThis.fetch = fake;
  try { return await run(); } finally { globalThis.fetch = original; }
}

test("identity uses one authenticated fixed GET, no redirects, signal, and array tags", async () => {
  let calls = 0;
  await withFetch(async (url, options) => {
    calls++;
    assert.equal(url, "https://api.mercadopago.com/users/me");
    assert.equal(options.method, "GET");
    assert.deepEqual(options.headers, { Authorization: `Bearer ${TOKEN}` });
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    return { ok: true, async json() { return valid; } };
  }, async () => assert.equal(await verifyMercadoPagoTestIdentity(TOKEN, SELLER), "verified"));
  assert.equal(calls, 1);
});

test("identity rejects definitive wrong or malformed identities, never synthetic boolean", async () => {
  for (const body of [null, [], {}, { ...valid, id: SELLER + 1 }, { ...valid, id: null },
    { ...valid, site_id: "MLA" }, { ...valid, site_id: undefined },
    { ...valid, tags: [] }, { ...valid, tags: undefined, test_user: true },
    { ...valid, tags: "test_user" }]) {
    await withFetch(async () => ({ ok: true, async json() { return body; } }), async () => {
      assert.equal(await verifyMercadoPagoTestIdentity(TOKEN, SELLER), "rejected");
    });
  }
});

test("identity HTTP, transport and parsing errors return only safe retryable outcome", async () => {
  for (const fake of [
    async () => { throw new Error(TOKEN); },
    async () => ({ ok: false, status: 401, async text() { throw new Error("must not read raw body"); } }),
    async () => ({ ok: true, async json() { throw new Error(TOKEN); } }),
  ]) {
    await withFetch(fake, async () => assert.equal(await verifyMercadoPagoTestIdentity(TOKEN, SELLER), "unavailable"));
  }
});

for (const phase of ["headers", "body"]) {
  test(`identity complete request deadline aborts stalled ${phase}`, async () => {
    let signal;
    await withFetch(async (_url, options) => {
      signal = options.signal;
      if (phase === "headers") return new Promise(() => {});
      return { ok: true, json: () => new Promise(() => {}) };
    }, async () => assert.equal(await verifyMercadoPagoTestIdentity(TOKEN, SELLER), "unavailable"));
    assert.equal(signal.aborted, true);
  });
}
