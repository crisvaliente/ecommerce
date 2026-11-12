import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import {
  compareEnvironment,
  parseDiagnosticEnvironment,
  runDiagnostic,
} from "./diagnose-local-supabase.mjs";

const expected = {
  API_URL: "http://127.0.0.1:55491",
  SERVICE_ROLE_KEY: "synthetic-service-sentinel",
  ANON_KEY: "synthetic-anon-sentinel",
};
const matching = {
  NEXT_PUBLIC_SUPABASE_URL: expected.API_URL,
  SUPABASE_SERVICE_ROLE_KEY: expected.SERVICE_ROLE_KEY,
};
const allMatch = {
  url_local: true,
  clave_presente: true,
  clave_local: true,
  es_anon: false,
};
const absent = {
  url_local: false,
  clave_presente: false,
  clave_local: false,
  es_anon: false,
};
const failureMessage = "No se pudo completar el diagnóstico local.\n";

// Static import above must not bootstrap anything: no guard, file read or CLI main.
test("import exposes functions without starting the diagnostic", () => {
  assert.equal(typeof runDiagnostic, "function");
  assert.equal(typeof parseDiagnosticEnvironment, "function");
});

for (const [label, values, reference, result] of [
  ["local match", matching, expected, allMatch],
  ["mismatch", { NEXT_PUBLIC_SUPABASE_URL: "https://synthetic.invalid", SUPABASE_SERVICE_ROLE_KEY: "wrong-sentinel" }, expected,
    { ...allMatch, url_local: false, clave_local: false }],
  ["trailing slash", { ...matching, NEXT_PUBLIC_SUPABASE_URL: `${expected.API_URL}/` }, expected, allMatch],
  ["missing values", {}, expected, absent],
  ["empty values", { NEXT_PUBLIC_SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "" }, expected, absent],
  ["anon as service", { ...matching, SUPABASE_SERVICE_ROLE_KEY: expected.ANON_KEY }, expected,
    { ...allMatch, clave_local: false, es_anon: true }],
  ["missing references", {}, {}, absent],
  ["missing service reference", matching, { API_URL: expected.API_URL, ANON_KEY: expected.ANON_KEY },
    { ...allMatch, clave_local: false }],
  ["missing anon reference", matching, { API_URL: expected.API_URL, SERVICE_ROLE_KEY: expected.SERVICE_ROLE_KEY }, allMatch],
]) {
  test(`pure comparison: ${label}`, () => {
    assert.deepEqual(compareEnvironment(values, reference), result);
  });

  test(`runner: ${label} emits only booleans and exits successfully`, async () => {
    const stdout = [];
    const stderr = [];
    const calls = [];
    const code = await runDiagnostic({
      discover: () => { calls.push("discover"); return { env: reference }; },
      readFile: (path, encoding) => {
        assert.equal(path, new URL("../.env.local", import.meta.url).pathname);
        assert.equal(encoding, "utf8");
        calls.push("read");
        return "synthetic contents only";
      },
      parse: (contents) => {
        assert.equal(contents, "synthetic contents only");
        return { archivo: values, proceso_diagnostico: {} };
      },
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
    });
    assert.equal(code, 0);
    assert.deepEqual(calls, ["discover", "read"]);
    assert.deepEqual(stdout, [JSON.stringify({ archivo: result, proceso_diagnostico: absent }) + "\n"]);
    assert.deepEqual(stderr, []);
    for (const secret of [expected.SERVICE_ROLE_KEY, expected.ANON_KEY, expected.API_URL, "wrong-sentinel"]) {
      assert.equal(stdout.join("").includes(secret), false);
    }
  });
}

for (const stage of ["discover", "readFile", "parse"]) {
  test(`${stage} failure conceals exception and exits 1`, async () => {
    const stdout = [];
    const stderr = [];
    const providers = {
      discover: () => ({ env: expected }),
      readFile: () => "synthetic",
      parse: () => ({ archivo: matching, proceso_diagnostico: matching }),
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
    };
    providers[stage] = () => { throw new Error("PRIVATE_SENTINEL credential URL stack"); };
    assert.equal(await runDiagnostic(providers), 1);
    assert.deepEqual(stdout, []);
    assert.deepEqual(stderr, [failureMessage]);
    assert.equal([...stdout, ...stderr].join("").includes("PRIVATE_SENTINEL"), false);
  });
}

test("real Next processEnv adapter uses only in-memory contents and respects inheritance", () => {
  const originalEnv = process.env;
  const require = createRequire(import.meta.url);
  const nextRequire = createRequire(require.resolve("next/package.json"));
  const envModule = nextRequire.resolve("@next/env");
  const previousCache = require.cache[envModule];
  process.env = { SUPABASE_SERVICE_ROLE_KEY: "inherited-sentinel" };
  try {
    const parsed = parseDiagnosticEnvironment([
      `NEXT_PUBLIC_SUPABASE_URL="${expected.API_URL}/"`,
      "SYNTHETIC_BASE=synthetic",
      'SUPABASE_SERVICE_ROLE_KEY="${SYNTHETIC_BASE}-service-sentinel"',
    ].join("\n"));
    assert.deepEqual(compareEnvironment(parsed.archivo, expected), allMatch);
    assert.deepEqual(compareEnvironment(parsed.proceso_diagnostico, expected), {
      ...allMatch, clave_local: false,
    });
    assert.equal(parsed.archivo.SUPABASE_SERVICE_ROLE_KEY, expected.SERVICE_ROLE_KEY);
    assert.equal(parsed.proceso_diagnostico.SUPABASE_SERVICE_ROLE_KEY, "inherited-sentinel");
    assert.deepEqual(process.env, { SUPABASE_SERVICE_ROLE_KEY: "inherited-sentinel" });
    assert.equal(require.cache[envModule], previousCache);
  } finally {
    process.env = originalEnv;
    if (previousCache) require.cache[envModule] = previousCache;
    else delete require.cache[envModule];
  }
});

test("runner compares file and inherited diagnostic values separately with the real adapter", async () => {
  const originalEnv = process.env;
  const stdout = [];
  const stderr = [];
  process.env = { ...matching };
  try {
    const code = await runDiagnostic({
      discover: () => ({ env: expected }),
      readFile: () => [
        `NEXT_PUBLIC_SUPABASE_URL=${expected.API_URL}/`,
        `SUPABASE_SERVICE_ROLE_KEY=${expected.ANON_KEY}`,
      ].join("\n"),
      parse: parseDiagnosticEnvironment,
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
    });
    assert.equal(code, 0);
    assert.deepEqual(stdout, [JSON.stringify({
      archivo: { ...allMatch, clave_local: false, es_anon: true },
      proceso_diagnostico: allMatch,
    }) + "\n"]);
    assert.deepEqual(stderr, []);
    assert.deepEqual(process.env, matching);
  } finally {
    process.env = originalEnv;
  }
});

test("real Next expansion failure is generic and silent", async () => {
  const stdout = [];
  const stderr = [];
  assert.equal(await runDiagnostic({
    discover: () => ({ env: expected }),
    readFile: () => "SUPABASE_SERVICE_ROLE_KEY=${SUPABASE_SERVICE_ROLE_KEY}",
    parse: (contents) => parseDiagnosticEnvironment(contents),
    stdout: (text) => stdout.push(text),
    stderr: (text) => stderr.push(text),
  }), 1);
  assert.deepEqual(stdout, []);
  assert.deepEqual(stderr, [failureMessage]);
});
