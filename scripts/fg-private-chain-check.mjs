#!/usr/bin/env node
// Disposable, networkless validation of the full Supabase migration chain for a
// brand-new FG database, plus verification queries and the fg-private seed test.
//
// It never touches the local Supabase stack (supabase_*_ecommerce on 55476) or
// any remote service: everything runs inside one temporary PostgreSQL container
// started from the local Supabase Postgres image, with --network none, tmpfs
// data directory (no host/volume mounts) and --rm, and it is removed at the end.
//
// The image pre-initialises the real Supabase platform surface (roles anon,
// authenticated, service_role, authenticator, postgres; schemas auth with
// auth.users/auth.uid()/auth.email(), storage with buckets/objects, extensions,
// graphql, vault; publication supabase_realtime), so the chain is applied
// against real auth/storage objects instead of hand-written stubs. This is still
// an educational/local validation: Supabase Cloud additionally runs the platform
// services (GoTrue, Storage API, PostgREST, pg_meta) on top of these schemas.
//
// Usage:
//   node scripts/fg-private-chain-check.mjs [--skip-seed] [--omit-test-reconciliation]
//     --skip-seed                   apply the chain and run the verification queries only
//     --omit-test-reconciliation    skip 20261210040000_mp_test_late_reconciliation.sql
//                                   to prove the chain has no dependency on it
//
// Exit code 0 only when every applied migration, every verification check and
// the seed test pass.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";

const IMAGE =
  "public.ecr.aws/supabase/postgres:15.8.1.085@sha256:af083ef64d0408c8f098ee6f5c364a59b26f36fbc0f3a334a62c5c1d57362e9b";
const FG_EMPRESA_ID = "34f72f79-8a9c-44a9-aa4f-a881a354f3a2";
const FG_HOSTNAME = "fg.tiendaro.com";
const TEST_OWNER_EMAIL = "fg-owner-test@example.invalid";
const TEST_OWNER_UID = "11111111-1111-4111-8111-111111111111";

const args = new Set(process.argv.slice(2));
const unknownArgs = [...args].filter(
  (arg) => !["--skip-seed", "--omit-test-reconciliation"].includes(arg),
);
if (unknownArgs.length > 0) {
  throw new Error(`Unknown arguments: ${unknownArgs.join(", ")}`);
}
const OMITTED_MIGRATION = args.has("--omit-test-reconciliation")
  ? "20261210040000_mp_test_late_reconciliation.sql"
  : null;

const env = { PATH: process.env.PATH, DOCKER_HOST: "unix:///var/run/docker.sock" };
const docker = (...dockerArgs) =>
  execFileSync("docker", ["--host", env.DOCKER_HOST, ...dockerArgs], {
    encoding: "utf8",
    timeout: 120000,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const migrationsDir = new URL("../supabase/migrations/", import.meta.url);
const migrationFiles = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort();

const failures = [];
const fail = (label, detail) => {
  failures.push(`${label}: ${detail}`);
  console.log(`FAIL  ${label} -- ${detail}`);
};
const pass = (label, detail = "") => console.log(`ok    ${label}${detail ? " -- " + detail : ""}`);

const container = "fg-chain-disposable-" + randomUUID();

function psql(input, { db = "postgres", vars = {}, quiet = false, user = "postgres" } = {}) {
  const varArgs = Object.entries(vars).flatMap(([key, value]) => ["-v", `${key}=${value}`]);
  const psqlArgs = [
    "--host", env.DOCKER_HOST, "exec", "-i", "-e", "PGPASSWORD=postgres", container,
    "psql", "-X", "-U", user, "-d", db, "-At",
    "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
    ...varArgs,
  ];
  const run = (extraArgs) =>
    execFileSync("docker", [...psqlArgs, ...extraArgs], {
      input,
      encoding: "utf8",
      timeout: 120000,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
  try {
    return { code: 0, stdout: quiet ? "" : run(["-q"]).trim(), stderr: "" };
  } catch (error) {
    return {
      code: error.status ?? 1,
      stdout: String(error.stdout ?? "").trim(),
      stderr: String(error.stderr ?? error.message).trim(),
    };
  }
}

const rows = (sql) => {
  const result = psql(sql);
  if (result.code !== 0) throw new Error(`query failed: ${sql}\n${result.stderr}`);
  return result.stdout === "" ? [] : result.stdout.split("\n");
};
const one = (sql) => {
  const out = rows(sql);
  return out.length === 0 ? null : out[0];
};
const expectOne = (label, sql, expected) => {
  const observed = one(sql);
  if (observed === expected) pass(label, String(observed));
  else fail(label, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}`);
};

function verify(label, sql) {
  const result = psql(sql);
  if (result.code === 0) pass(label);
  else fail(label, result.stderr.split("\n")[0]);
}

try {
  console.log(`[fg-chain] container ${container}`);
  docker(
    "run", "--rm", "-d", "--name", container, "--network", "none", "--pull", "never",
    "--tmpfs", "/var/lib/postgresql/data:rw,mode=1777",
    "-e", "POSTGRES_PASSWORD=postgres",
    "-e", "POSTGRES_DB=postgres",
    IMAGE,
  );
  let ready = false;
  for (let attempt = 0; attempt < 480; attempt += 1) {
    const logs = execFileSync("docker", ["--host", env.DOCKER_HOST, "logs", container], {
      encoding: "utf8", timeout: 30000, env, stdio: ["pipe", "pipe", "pipe"],
    });
    if (logs.includes("ready for start up")) {
      ready = true;
      break;
    }
    const running = docker("inspect", "--format", "{{.State.Running}}", container).trim();
    if (running === "false") break;
    execFileSync("sleep", ["0.25"]);
  }
  if (!ready) throw new Error("disposable container did not finish initialisation");

  const identity = JSON.parse(
    docker("inspect", "--format", "{{json .}}", container),
  );
  if (identity.HostConfig.NetworkMode !== "none") throw new Error("network must be none");
  if ((identity.HostConfig.PortBindings && Object.keys(identity.HostConfig.PortBindings).length) || 0) {
    throw new Error("no port bindings allowed");
  }
  if (!identity.Mounts.every((mount) => mount.Type === "tmpfs")) {
    throw new Error("only tmpfs mounts allowed");
  }
  pass("isolation", "network=none, tmpfs only, no port bindings");

  const platform = rows(`
    select
      (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role','postgres','authenticator'))::text
      || '|' || (select coalesce(array_agg(nspname order by nspname)::text, '') from pg_namespace
                 where nspname in ('auth','storage','extensions','graphql','vault'))
      || '|' || coalesce(to_regclass('auth.users')::text, '')::text
      || '|' || coalesce(to_regclass('storage.buckets')::text, '')::text
      || '|' || coalesce(to_regclass('storage.objects')::text, '')::text
      || '|' || coalesce((select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname = 'auth' and proname = 'uid'), '')
  `)[0];
  if (platform !== "5|{auth,extensions,graphql,storage,vault}|auth.users|storage.buckets|storage.objects|uid") {
    throw new Error(`platform surface incomplete: ${platform}`);
  }
  pass("platform surface", platform);

  // Documented platform shim. The image ships the pre-Storage-API storage schema
  // (docker-entrypoint-initdb.d/init-scripts/00000000000002-storage-schema.sql),
  // while Supabase Cloud already has the columns Storage API records in its own
  // migrations (storage.buckets is owned by supabase_storage_admin, so the shim
  // runs as the platform superuser supabase_admin). App migrations only need
  // buckets.public. Nothing else from storage is stubbed: auth.users, auth.uid(),
  // storage.objects, roles and extensions are the real platform objects.
  const shim = psql(
    `
    alter table storage.buckets
      add column if not exists public boolean not null default false;
    alter table storage.buckets
      add column if not exists file_size_limit bigint;
    alter table storage.buckets
      add column if not exists allowed_mime_types text[];
    `,
    { user: "supabase_admin" },
  );
  if (shim.code !== 0) throw new Error(`storage shim failed: ${shim.stderr}`);
  console.log("ok    platform shim -- storage.buckets.public/file_size_limit/allowed_mime_types added (present natively on Supabase Cloud)");

  {
    let applied = 0;
    let appliedCount = 0;
    for (const file of migrationFiles) {
      if (file === OMITTED_MIGRATION) {
        console.log(`skip  migration ${file} (omitted by --omit-test-reconciliation)`);
        continue;
      }
      appliedCount += 1;
      const body = read("supabase/migrations/" + file);
      const result = psql(body);
      if (result.code === 0) {
        applied += 1;
        console.log(`ok    migration ${file}`);
      } else {
        fail(`migration ${file}`, result.stderr.split("\n").slice(0, 3).join(" | "));
        break;
      }
    }
    console.log(`[fg-chain] migrations applied: ${applied}/${appliedCount}`);
  }

  if (OMITTED_MIGRATION) {
    console.log("\n=== Omission probe: 20261210040000_mp_test_late_reconciliation.sql ===");
    expectOne(
      "mp_test_recovery_proof absent when omitted",
      `select coalesce((select 'public.' || c.relname from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relname = 'mp_test_recovery_proof'), 'missing')`,
      "missing",
    );
    expectOne(
      "reconciliar_pago_test_local absent when omitted",
      `select coalesce(to_regprocedure('public.reconciliar_pago_test_local(uuid,uuid,uuid,uuid,text,text,bigint,numeric,text,text,boolean)')::text, 'missing')`,
      "missing",
    );
    expectOne(
      "consolidar_pago_pedido keeps no proof dependency when omitted",
      `select (case when prosrc like '%mp_test_recovery_proof%' then 'depends_on_proof' else 'clean' end)
       from pg_proc where oid = 'public.consolidar_pago_pedido(uuid)'::regprocedure`,
      "clean",
    );
  }

  console.log("\n=== Verification: schema ===");
  for (const table of [
    "empresa", "empresa_dominio", "usuario", "producto", "categoria",
    "producto_variante", "imagen_producto", "producto_categoria",
    "producto_stock_resumen", "pedido", "pedido_item", "intento_pago",
    "empresa_mercadopago", "webhook_recepcion_mp", "checkout_pedido_idempotencia",
    "empresa_marca", "membresia", "direccion_usuario",
  ]) {
    expectOne(
      `relation public.${table}`,
      `select coalesce((select 'public.' || c.relname from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relname = '${table}'), 'missing')`,
      `public.${table}`,
    );
  }

  console.log("\n=== Verification: storage bucket ===");
  expectOne(
    "bucket producto-imagenes private",
    "select id || ':' || public::text from storage.buckets where id = 'producto-imagenes'",
    "producto-imagenes:false",
  );

  console.log("\n=== Verification: RLS ===");
  const rlsMissing = rows(`
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
      and c.relname in ('empresa','empresa_dominio','usuario','producto','categoria',
                        'producto_variante','imagen_producto','producto_categoria',
                        'pedido','pedido_item','intento_pago','empresa_mercadopago',
                        'webhook_recepcion_mp','checkout_pedido_idempotencia','empresa_marca')
    order by 1
  `);
  if (rlsMissing.length === 0) pass("RLS enabled on every transactional/catalog table");
  else fail("RLS enabled", `missing on ${rlsMissing.join(",")}`);

  console.log("\n=== Verification: least-privilege ACL ===");
  // The Supabase image (like Supabase Cloud) grants ALL by default on new tables in
  // schema public to anon/authenticated/service_role. What matters is effective
  // access, so anon is probed by actually switching role inside a rolled-back tx.
  const anonReadable = [];
  for (const table of rows(
    `select distinct table_name from information_schema.role_table_grants
     where table_schema = 'public' and grantee = 'anon' order by 1`,
  )) {
    const probe = psql(`
      begin;
      set local role anon;
      select count(*) from public.${table};
      rollback;
    `);
    if (probe.code === 0) anonReadable.push(`${table}=${probe.stdout.split("\n").pop()}`);
  }
  if (anonReadable.every((entry) => entry.endsWith("=0"))) {
    pass("anon reads 0 rows from every public table", anonReadable.join(",") || "no anon grants");
  } else {
    fail("anon effective read access", anonReadable.join(","));
  }
  expectOne(
    "anon has no EXECUTE on any public function",
    `select coalesce(string_agg(p.proname, ',' order by p.proname), 'none')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
       and p.proname in ('crear_pedido_con_items','crear_pedido_con_items_idempotente',
                         'crear_intento_pago','consolidar_pago_pedido',
                         'procesar_notificacion_intento_pago','ensure_personal_org',
                         'handle_new_auth_user','reconciliar_pago_test_local')`,
    "none",
  );
  expectOne(
    "authenticated has no write grants on usuario/empresa/membresia/pedido/pedido_item/intento_pago",
    `select coalesce(string_agg(table_name || ':' || privilege_type, ',' order by table_name, privilege_type), 'none')
     from information_schema.role_table_grants
     where table_schema = 'public' and grantee = 'authenticated'
       and table_name in ('usuario','empresa','membresia','pedido','pedido_item','intento_pago')
       and privilege_type <> 'SELECT'`,
    "none",
  );
  expectOne(
    "service_role cannot mutate empresa_mercadopago / empresa_marca / checkout_pedido_idempotencia",
    `select coalesce(string_agg(table_name || ':' || privilege_type, ',' order by table_name, privilege_type), 'none')
     from information_schema.role_table_grants
     where table_schema = 'public' and grantee = 'service_role'
       and table_name in ('empresa_mercadopago','empresa_marca','checkout_pedido_idempotencia')
       and privilege_type <> 'SELECT'`,
    "none",
  );
  expectOne(
    "service_role can only SELECT/INSERT empresa_dominio (bootstrap inserts the hostname)",
    `select coalesce(string_agg(privilege_type, ',' order by privilege_type), 'none')
     from information_schema.role_table_grants
     where table_schema = 'public' and grantee = 'service_role' and table_name = 'empresa_dominio'`,
    "INSERT,SELECT",
  );
  expectOne(
    "authenticated cannot execute server-only transactional RPCs",
    `select coalesce(string_agg(p.proname, ',' order by p.proname), 'none')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')
       and p.proname in ('crear_pedido_con_items','crear_pedido_con_items_idempotente',
                         'crear_intento_pago','consolidar_pago_pedido',
                         'procesar_notificacion_intento_pago','ensure_personal_org',
                         'handle_new_auth_user','reconciliar_pago_test_local')`,
    "none",
  );
  expectOne(
    "service_role can execute checkout/consolidation RPCs",
    `select string_agg(p.proname, ',' order by p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and has_function_privilege('service_role', p.oid, 'execute')
       and p.proname in ('crear_pedido_con_items','crear_pedido_con_items_idempotente',
                         'crear_intento_pago','consolidar_pago_pedido',
                         'procesar_notificacion_intento_pago')`,
    "consolidar_pago_pedido,crear_intento_pago,crear_pedido_con_items,crear_pedido_con_items_idempotente,procesar_notificacion_intento_pago",
  );

  console.log("\n=== Verification: auth trigger ===");
  expectOne(
    "on_auth_user_created trigger bound to public.handle_new_auth_user()",
    `select tgname || ':' || tgfoid::regprocedure::text || ':' || tgenabled::text
     from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'on_auth_user_created'`,
    "on_auth_user_created:handle_new_auth_user():O",
  );

  if (!args.has("--skip-seed")) {
    console.log("\n=== Seed test (disposable owner auth user) ===");
    verify(
      "insert test auth user (trigger creates cliente profile)",
      `insert into auth.users (id, email, raw_user_meta_data)
       values ('${TEST_OWNER_UID}', '${TEST_OWNER_EMAIL}', '{"name":"FG Owner Test"}'::jsonb);`,
    );
    expectOne(
      "trigger created fresh cliente profile",
      `select rol || ':' || coalesce(empresa_id::text, 'null') || ':' || onboarding::text
       from public.usuario where supabase_uid = '${TEST_OWNER_UID}'`,
      "cliente:null:true",
    );

    const seed = read("scripts/fg-private-seed.sql");
    for (const run of ["first", "second (idempotency)"]) {
      const result = psql(seed, { vars: { owner_email: TEST_OWNER_EMAIL } });
      if (result.code === 0) console.log(`ok    seed ${run}`);
      else fail(`seed ${run}`, result.stderr.split("\n").slice(0, 3).join(" | "));
    }

    expectOne(
      "empresa FG by exact uuid",
      `select id || ':' || slug from public.empresa where id = '${FG_EMPRESA_ID}'`,
      `${FG_EMPRESA_ID}:fg`,
    );
    expectOne(
      "empresa_dominio fg.tiendaro.com -> FG",
      `select hostname || ':' || empresa_id::text from public.empresa_dominio where hostname = '${FG_HOSTNAME}'`,
      `${FG_HOSTNAME}:${FG_EMPRESA_ID}`,
    );
    expectOne(
      "owner profile is FG admin, onboarding done",
      `select rol || ':' || empresa_id::text || ':' || onboarding::text || ':' || correo
       from public.usuario where supabase_uid = '${TEST_OWNER_UID}'`,
      `admin:${FG_EMPRESA_ID}:false:${TEST_OWNER_EMAIL}`,
    );
    expectOne(
      "no other admin/staff profile and no other empresa for the owner",
      `select
         (select count(*) from public.usuario where empresa_id = '${FG_EMPRESA_ID}' and rol in ('admin','staff'))::text
         || '|' || (select count(*) from public.usuario where supabase_uid = '${TEST_OWNER_UID}')::text
         || '|' || (select count(*) from public.empresa where id = '${FG_EMPRESA_ID}')::text`,
      "1|1|1",
    );
    expectOne(
      "no empresa_mercadopago row (payments disabled by default)",
      `select count(*)::text from public.empresa_mercadopago where empresa_id = '${FG_EMPRESA_ID}'`,
      "0",
    );
    const missingEmail = psql(seed);
    if (missingEmail.code !== 0) pass("seed fails closed without :owner_email", missingEmail.stderr.split("\n")[0]);
    else fail("seed fails closed without :owner_email", "seed succeeded without owner_email");
  }

  console.log("\n=== Snapshot: FORCE ROW LEVEL SECURITY ===");
  for (const line of rows(`
    select c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relforcerowsecurity
    order by 1
  `)) console.log(line);

  console.log("\n=== Snapshot: public functions callable by anon ===");
  for (const line of rows(`
    select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
    order by 1
  `)) console.log(line);

  console.log("\n=== Snapshot: columns of seeded tables ===");
  for (const line of rows(`
    select table_name || '.' || column_name || ' ' || data_type || ' null=' || is_nullable
           || ' default=' || coalesce(column_default, '-')
    from information_schema.columns
    where table_schema = 'public' and table_name in ('empresa','empresa_dominio','usuario')
    order by table_name, ordinal_position
  `)) console.log(line);

  console.log("\n=== Snapshot: public policies ===");
  for (const line of rows(`
    select schemaname || '.' || tablename || ' | ' || policyname || ' | ' || cmd || ' | ' ||
           array_to_string(roles, ',') || ' | ' || coalesce(qual, '-') || ' | ' || coalesce(with_check, '-')
    from pg_policies where schemaname = 'public'
    order by tablename, policyname
  `)) console.log(line);

  console.log("\n=== Snapshot: table grants ===");
  for (const line of rows(`
    select table_name || ' | ' || grantee || ' | ' || string_agg(privilege_type, ',' order by privilege_type)
    from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon','authenticated','service_role','PUBLIC')
    group by table_name, grantee
    order by table_name, grantee
  `)) console.log(line);

  console.log("\n=== Snapshot: pg_policies counts ===");
  for (const line of rows(`
    select schemaname || '.' || tablename || '=' || count(*)
    from pg_policies where schemaname in ('public','storage')
    group by schemaname, tablename order by 1
  `)) console.log(line);

  console.log("\n=== Snapshot: SECURITY DEFINER functions (public) ===");
  for (const line of rows(`
    select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
    order by 1
  `)) console.log(line);
} finally {
  try {
    docker("rm", "-f", container);
    console.log(`\n[fg-chain] container removed: ${container}`);
  } catch (error) {
    console.log(`\n[fg-chain] could not remove container ${container}: ${error}`);
    failures.push("container cleanup failed");
  }
}

if (failures.length > 0) {
  console.log(`\nFAILURES (${failures.length}):`);
  for (const failure of failures) console.log(" - " + failure);
  process.exit(1);
}
console.log("\nALL CHECKS PASSED");
