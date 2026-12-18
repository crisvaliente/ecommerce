import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createCleanupRegistry,
  createTrackedAuthProfile,
  createTrackedCompany,
  loadGuardedLocalSupabase,
  runTrackedSetup,
  trackedInsert,
} from "./lib/local-auth-fixtures.mjs";

// Public PostgREST receipt isolation, NOT handler/RPC delivery concurrency.
// ALLOW_LOCAL_SUPABASE_MUTATIONS=1 node --test scripts/mercadopago-webhook-db.test.mjs
const { service } = loadGuardedLocalSupabase();
const receiptColumns = "id,empresa_id,x_request_id,provider_event_id,estado,verification_mode";

async function withFixture(t, exercise) {
  const registry = createCleanupRegistry();
  const resources = [];
  const remember = (table, id) => { resources.push({ table, id }); return id; };
  // Register before writes, including raced inserts and RPC-generated orders.
  const trackDelete = (table, id, priority) => {
    remember(table, id);
    registry.register(`${table}:${id}`, async () => {
      if (table === "webhook_recepcion_mp") {
        // This audit table grants service_role INSERT/SELECT/UPDATE, not DELETE.
        // Like the credentials DB harness, use guarded local postgres for fixture cleanup only.
        assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
        execFileSync("docker", [
          "exec", "supabase_db_ecommerce", "psql", "-v", "ON_ERROR_STOP=1",
          "-U", "postgres", "-d", "postgres", "-Atc",
          `delete from public.webhook_recepcion_mp where id = '${id}'::uuid`,
        ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      } else {
        const { error } = await service.from(table).delete().eq("id", id);
        assert.ifError(error);
      }
    }, priority);
  };
  try {
    const companies = await runTrackedSetup(registry, async () => {
      const ids = [];
      for (const label of ["a", "b"]) {
        ids.push(remember("empresa", await createTrackedCompany(service, registry, `mp-webhook-${label}`)));
      }
      return ids;
    });
    await exercise({ companies, registry, remember, trackDelete });
  } finally {
    await registry.cleanup();
    for (const table of new Set(resources.map((row) => row.table))) {
      const ids = resources.filter((row) => row.table === table).map((row) => row.id);
      const { count, error } = await service.from(table).select("id", { count: "exact", head: true }).in("id", ids);
      assert.ifError(error);
      assert.equal(count, 0, `${table}: all fixture IDs must be gone`);
      t.diagnostic(`cleanup ${table}: ${ids.length} tracked IDs, 0 remaining`);
    }
  }
}

function receipt(f, empresaId, overrides = {}) {
  const row = {
    id: randomUUID(),
    empresa_id: empresaId,
    x_request_id: randomUUID(),
    provider_event_id: randomUUID(),
    payment_id: `fixture-${randomUUID()}`,
    signature_ts: Math.floor(Date.now() / 1000),
    trace_id: randomUUID(),
    verification_mode: "signature",
    ...overrides,
  };
  f.trackDelete("webhook_recepcion_mp", row.id, 700);
  return row;
}

function expectedReceipt(row) {
  return {
    id: row.id, empresa_id: row.empresa_id, x_request_id: row.x_request_id,
    provider_event_id: row.provider_event_id, estado: "recibido", verification_mode: "signature",
  };
}

async function persistAndCheck(t, rows, winners, index = null) {
  // allSettled is essential: never start cleanup while a raced request is outstanding.
  const settled = await Promise.allSettled(rows.map((row) =>
    service.from("webhook_recepcion_mp").insert(row).select(receiptColumns).single()
  ));
  const results = settled.map((result) => {
    assert.equal(result.status, "fulfilled", "PostgREST must return a structured result");
    return result.value;
  });
  const successes = results.filter(({ error }) => error === null);
  assert.equal(successes.length, winners);
  for (const [i, result] of results.entries()) {
    if (result.error) {
      assert.equal(result.status, 409);
      assert.equal(result.error.code, "23505");
      assert.ok(result.error.message.includes(index), "expected unique index must reject the loser");
      assert.equal(result.data, null);
    } else {
      assert.equal(result.status, 201);
      assert.deepEqual(result.data, expectedReceipt(rows[i]));
    }
  }
  const { data, count, error } = await service.from("webhook_recepcion_mp")
    .select(receiptColumns, { count: "exact" }).in("id", rows.map((row) => row.id));
  assert.ifError(error);
  assert.equal(count, winners);
  const byId = (a, b) => a.id.localeCompare(b.id);
  assert.deepEqual(data.sort(byId), successes.map((result) => result.data).sort(byId));
  t.diagnostic(`receipts: ${rows.length} inserts, ${winners} persisted, ${rows.length - winners} duplicates (23505), state recibido`);
}

test("W3.5: company receipt and nullable legacy receipt round-trip", async (t) => {
  await withFixture(t, async (f) => {
    await persistAndCheck(t, [receipt(f, f.companies[0]), receipt(f, null, { provider_event_id: null })], 2);
  });
});

for (const [column, index] of [
  ["x_request_id", "ux_mp_webhook_recepcion_x_request_id"],
  ["provider_event_id", "ux_mp_webhook_recepcion_provider_event_id"],
]) {
  test(`W3.5: concurrent same ${column}, distinct other keys has exactly one winner`, async (t) => {
    await withFixture(t, async (f) => {
      const shared = randomUUID();
      await persistAndCheck(t, Array.from({ length: 8 }, () => receipt(f, f.companies[0], { [column]: shared })), 1, `${index}_empresa`);
    });
  });
  test(`S2: concurrent legacy NULL-company ${column} has one winner`, async (t) => {
    await withFixture(t, async (f) => {
      const shared = randomUUID();
      await persistAndCheck(t, Array.from({ length: 8 }, () => receipt(f, null, { [column]: shared })), 1, `${index}_legacy`);
    });
  });
  test(`S1: ${column} can coexist across companies and legacy scope`, async (t) => {
    await withFixture(t, async (f) => {
      const shared = randomUUID();
      await persistAndCheck(t, [...f.companies, null].map((id) => receipt(f, id, { [column]: shared })), 3);
    });
  });
}

test("W3.5: concurrent distinct delivery and event keys both persist", async (t) => {
  await withFixture(t, async (f) => {
    await persistAndCheck(t, [receipt(f, f.companies[0]), receipt(f, f.companies[0])], 2);
  });
});

test("W3.8/W7: real company AND account filters; legacy OR accepts only own-company null/own", async (t) => {
  await withFixture(t, async (f) => {
    const identity = await createTrackedAuthProfile(service, f.registry, { label: "mp-webhook-buyer" });
    f.remember("usuario", identity.profileId);
    const address = await trackedInsert(service, f.registry, "direccion_usuario", {
      usuario_id: identity.profileId, direccion: "Webhook fixture", ciudad: "Montevideo",
      pais: "Uruguay", codigo_postal: "11000", tipo_direccion: "hogar",
    });
    f.remember("direccion_usuario", address.id);
    const accounts = [910000001, 910000002];
    const attempts = [];
    for (const [companyIndex, empresaId] of f.companies.entries()) {
      const product = await trackedInsert(service, f.registry, "producto", {
        id: randomUUID(), nombre: "Webhook filter fixture", descripcion: "Local test only",
        precio: 1250, stock: 100, empresa_id: empresaId, estado: "published", usa_variantes: false,
      });
      f.remember("producto", product.id);
      // The other company's account also appears here: matching account alone must not suffice.
      for (const account of [null, accounts[companyIndex], accounts[1 - companyIndex]]) {
        const order = await service.rpc("crear_pedido_con_items_idempotente", {
          p_usuario_id: identity.profileId, p_empresa_id: empresaId, p_direccion_envio_id: address.id,
          p_items: [{ producto_id: product.id, variante_id: null, cantidad: 1 }],
          p_idempotency_key: randomUUID(), p_request_fingerprint: "a".repeat(64),
        });
        assert.ifError(order.error);
        // Track the returned ID before any subsequent assertion or attempt write.
        for (const row of order.data ?? []) f.trackDelete("pedido", row.pedido_id, 500);
        assert.equal(order.data.length, 1);
        const attempt = await service.rpc("crear_intento_pago", {
          p_usuario_id: identity.profileId, p_pedido_id: order.data[0].pedido_id, p_canal_pago: "mercadopago",
        });
        assert.ifError(attempt.error);
        for (const row of attempt.data ?? []) f.trackDelete("intento_pago", row.intento_pago_id, 600);
        assert.equal(attempt.data.length, 1);
        assert.equal(attempt.data[0].ok, true);
        assert.equal(attempt.data[0].codigo_resultado, "creado");
        const id = attempt.data[0].intento_pago_id;
        const stamped = await service.from("intento_pago").update({ mp_user_id: account })
          .eq("id", id).select("id,empresa_id,mp_user_id,estado").single();
        assert.ifError(stamped.error);
        assert.deepEqual(stamped.data, { id, empresa_id: empresaId, mp_user_id: account, estado: "iniciado" });
        attempts.push(stamped.data);
      }
    }
    for (const [i, empresaId] of f.companies.entries()) {
      for (const attempt of attempts) {
        const ownCompany = attempt.empresa_id === empresaId;
        const ownAccount = attempt.mp_user_id === accounts[i];
        const perStore = await service.from("intento_pago").select("id,empresa_id,mp_user_id,estado")
          .eq("id", attempt.id).eq("empresa_id", empresaId).eq("mp_user_id", accounts[i]).maybeSingle();
        assert.ifError(perStore.error);
        assert.deepEqual(perStore.data, ownCompany && ownAccount ? attempt : null);
        const legacy = await service.from("intento_pago").select("id,empresa_id,mp_user_id,estado")
          .eq("id", attempt.id).eq("empresa_id", empresaId)
          .or(`mp_user_id.is.null,mp_user_id.eq.${accounts[i]}`).maybeSingle();
        assert.ifError(legacy.error);
        assert.deepEqual(legacy.data, ownCompany && (ownAccount || attempt.mp_user_id === null) ? attempt : null);
      }
    }
    const persisted = await service.from("intento_pago").select("id,empresa_id,mp_user_id,estado", { count: "exact" })
      .in("id", attempts.map(({ id }) => id));
    assert.ifError(persisted.error);
    assert.equal(persisted.count, 6);
    const byId = (a, b) => a.id.localeCompare(b.id);
    assert.deepEqual(persisted.data.sort(byId), attempts.sort(byId));
    t.diagnostic("filters: 6 unchanged iniciado attempts; 24 scoped lookups; each company accepts 1 per-store / 2 legacy");
  });
});
