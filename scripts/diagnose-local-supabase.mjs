import { readFile as readLocalFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const failureMessage = "No se pudo completar el diagnóstico local.\n";
const localEnvPath = fileURLToPath(new URL("../.env.local", import.meta.url));
const present = (value) => typeof value === "string" && value.length > 0;
const normalizeUrl = (value) => present(value) ? value.replace(/\/+$/, "") : "";

export function compareEnvironment(values, expected) {
  const key = values.SUPABASE_SERVICE_ROLE_KEY;
  return {
    url_local: present(values.NEXT_PUBLIC_SUPABASE_URL) && present(expected.API_URL)
      && normalizeUrl(values.NEXT_PUBLIC_SUPABASE_URL) === normalizeUrl(expected.API_URL),
    clave_presente: present(key),
    clave_local: present(key) && present(expected.SERVICE_ROLE_KEY) && key === expected.SERVICE_ROLE_KEY,
    es_anon: present(key) && present(expected.ANON_KEY) && key === expected.ANON_KEY,
  };
}

// processEnv accepts supplied contents; unlike loadEnvConfig, it reads no envfiles.
// Fresh module state prevents Next's cached initialEnv from contaminating either pass.
export function parseDiagnosticEnvironment(contents) {
  const require = createRequire(import.meta.url);
  const nextRequire = createRequire(require.resolve("next/package.json"));
  const modulePath = nextRequire.resolve("@next/env");
  const previousCache = require.cache[modulePath];
  const inheritedEnv = process.env;
  const parse = (environment) => {
    process.env = { ...environment };
    delete require.cache[modulePath];
    const { processEnv } = nextRequire("@next/env");
    const files = [{ path: ".env.local", contents }];
    let failed = false;
    const [effective] = processEnv(files, undefined, {
      error: () => { failed = true; },
    }, true);
    if (failed || !files[0].env) throw new Error("diagnostic_parse_failed");
    return { file: files[0].env, effective: { ...effective } };
  };
  try {
    // dotenv expansion observes inherited values, so compare the file in isolation
    // before computing this diagnostic process's effective configuration.
    const archivo = parse({}).file;
    const proceso_diagnostico = parse(inheritedEnv).effective;
    return { archivo, proceso_diagnostico };
  } finally {
    process.env = inheritedEnv;
    if (previousCache) require.cache[modulePath] = previousCache;
    else delete require.cache[modulePath];
  }
}

async function discoverLocalSupabase() {
  const { loadGuardedLocalSupabase } = await import("./lib/local-auth-fixtures.mjs");
  return loadGuardedLocalSupabase();
}

export async function runDiagnostic({
  discover = discoverLocalSupabase,
  readFile = readLocalFile,
  parse = parseDiagnosticEnvironment,
  stdout = (text) => process.stdout.write(text),
  stderr = (text) => process.stderr.write(text),
} = {}) {
  try {
    const { env: expected } = await discover();
    const contents = await readFile(localEnvPath, "utf8");
    const { archivo, proceso_diagnostico } = await parse(contents);
    stdout(JSON.stringify({
      archivo: compareEnvironment(archivo, expected),
      proceso_diagnostico: compareEnvironment(proceso_diagnostico, expected),
    }) + "\n");
    return 0;
  } catch {
    stderr(failureMessage);
    return 1;
  }
}

// Imports (including synthetic tests) never invoke the default providers.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runDiagnostic();
}
