import assert from "node:assert/strict";
import test from "node:test";

import { runLocalSql } from "./lib/mp-credentials-sql.mjs";

const id = "a".repeat(64);
const sql = "select 'synthetic-private-value';\n";
const goodStatus = 'API_URL="http://127.0.0.1:55491"\nREST_URL="http://127.0.0.1:55491/rest/v1"\n';
function identity({ name = "/supabase_db_ecommerce", image = "public.ecr.aws/supabase/postgres:15.8.1.085", health = "healthy", port = "55476" } = {}) {
  return `${id}|${name}|${image}|${health}|${JSON.stringify({ "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: port }] })}`;
}
function harness({ status = goodStatus, inspect = identity(), result = { code: 0, stdout: "1\n", stderr: "" }, failAt = -1 } = {}) {
  const calls = [];
  const events = [];
  return {
    calls, events,
    options: {
      optIn: () => events.push("opt-in"),
      readFileImpl: async () => { events.push("read SQL"); return sql; },
      executeImpl: async (command, args, input) => {
        calls.push({ command, args, input });
        events.push(command);
        if (calls.length === failAt) throw new Error(sql);
        return calls.length === 1 ? { code: 0, stdout: status } :
          calls.length === 2 ? { code: 0, stdout: inspect } : result;
      },
    },
  };
}

test("local adapter: identity precedes SQL read and psql stdin, no query in argv", async () => {
  const h = harness();
  assert.deepEqual(await runLocalSql({ sqlFilePath: "/synthetic.sql" }, h.options), { code: 0, stdout: "1\n", stderr: "" });
  assert.deepEqual(h.events, ["opt-in", "pnpm", "docker", "read SQL", "docker"]);
  assert.deepEqual(h.calls[2], {
    command: "docker", args: ["--host", "unix:///var/run/docker.sock", "exec", "-i", id,
      "psql", "-X", "-h", "/var/run/postgresql", "-p", "5432", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose", "-At", "-f", "-"], input: sql,
  });
  assert.ok(!JSON.stringify(h.calls.map(({ command, args }) => [command, args])).includes(sql));
});

test("local adapter: opt-in failure cannot discover environment or accept SQL", async () => {
  const h = harness();
  h.options.optIn = () => { throw new Error("explicit opt-in required"); };
  const result = await runLocalSql({ sqlFilePath: "/synthetic.sql" }, h.options);
  assert.equal(result.code, 1);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.events, []);
});

test("local adapter: wrong local API/container identity fails closed before SQL", async () => {
  for (const overrides of [
    { status: goodStatus.replaceAll("127.0.0.1", "remote.invalid") },
    { status: goodStatus.replaceAll("55491", "54321") },
    { status: goodStatus.replace("/rest/v1", "/wrong") },
    { status: "" },
    ...[{ name: "/supabase_db_other" }, { image: "other" }, { health: "starting" }, { port: "54322" }].map((value) => ({ inspect: identity(value) })),
    { inspect: "invalid" },
    { failAt: 1 }, { failAt: 2 },
  ]) {
    const h = harness(overrides);
    assert.equal((await runLocalSql({ sqlFilePath: "/synthetic.sql" }, h.options)).code, 1);
    assert.ok(!h.events.includes("read SQL"), JSON.stringify(overrides));
    assert.ok(h.calls.every((call) => call.input === undefined));
  }
});

test("local adapter: only unique-constraint metadata survives private SQL errors", async () => {
  for (const constraint of ["empresa_mercadopago_pkey", "empresa_mercadopago_mp_user_id_live_mode_key"]) {
    const h = harness({ result: { code: 1, stdout: sql, stderr: `ERROR:  23505: duplicate key\nDETAIL: ${sql}\nCONSTRAINT NAME:  ${constraint}\n` } });
    assert.deepEqual(await runLocalSql({ sqlFilePath: "/synthetic.sql" }, h.options), { code: 1, stdout: "", stderr: constraint });
  }
  for (const result of [
    { code: 1, stdout: sql, stderr: sql },
    { code: 1, stdout: "", stderr: `ERROR:  23514: check\nCONSTRAINT NAME:  empresa_mercadopago_pkey\n${sql}` },
  ]) {
    const h = harness({ result });
    assert.deepEqual(await runLocalSql({ sqlFilePath: "/synthetic.sql" }, h.options), { code: 1, stdout: "", stderr: "local_sql_failed" });
  }
  const h = harness({ failAt: 3 });
  assert.deepEqual(await runLocalSql({ sqlFilePath: "/synthetic.sql" }, h.options), { code: 1, stdout: "", stderr: "local_sql_failed" });
});
