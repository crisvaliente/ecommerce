import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { NEUTRAL_BRAND, loadStoreBrand } from "../src/lib/storeBrand.ts";

// Disposable, networkless PostgreSQL container only. Never touches the local
// Supabase stack (supabase_*_ecommerce on port 55476) or any remote service.
const image = "public.ecr.aws/supabase/postgres:15.8.1.085@sha256:af083ef64d0408c8f098ee6f5c364a59b26f36fbc0f3a334a62c5c1d57362e9b";
const env = { PATH: process.env.PATH, DOCKER_HOST: "unix:///var/run/docker.sock" };
const docker = (...args) => execFileSync("docker", ["--host", env.DOCKER_HOST, ...args], {
  encoding: "utf8", timeout: 30000, env, stdio: ["pipe", "pipe", "pipe"],
});
const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const literal = (value) => value === null ? "null" : "'" + String(value).replaceAll("'", "''") + "'";
const identifier = (value) => {
  assert.match(value, /^[a-z_][a-z_0-9]*$/);
  return '"' + value + '"';
};

const id = (prefix, tenant = 1) => `${prefix}0000000-0000-4000-8000-00000000000${tenant}`;

function brandClient(execute) {
  const calls = { reads: 0 };
  return {
    calls,
    from(table) {
      assert.equal(table, "empresa_marca");
      let columns = "*";
      const filters = [];
      const query = {
        select(value) {
          columns = value.split(",").map((part) => identifier(part.trim())).join(",");
          return query;
        },
        eq(column, value) {
          filters.push(`${identifier(column)}=${literal(value)}`);
          return query;
        },
        maybeSingle() {
          return query.then((result) => {
            if (result.error) return result;
            assert.ok(result.data.length <= 1, "maybeSingle cardinality");
            return { data: result.data[0] ?? null, error: null };
          });
        },
        then(resolve, reject) {
          try {
            calls.reads++;
            const where = filters.length ? " where " + filters.join(" and ") : "";
            const sql = `select ${columns} from ${identifier(table)}${where}`;
            return Promise.resolve(execute(sql)).then(resolve, reject);
          } catch (error) {
            return Promise.reject(error).then(resolve, reject);
          }
        },
      };
      return query;
    },
  };
}

test("disposable PostgreSQL empresa_marca constraints, RLS and resolver", async (t) => {
  const name = "store-brand-disposable-" + randomUUID();
  const container = docker("run", "--rm", "-d", "--name", name, "--network", "none", "--pull", "never",
    "--tmpfs", "/var/lib/postgresql/data:rw,mode=1777", "--user", "postgres", "--entrypoint", "sh", image,
    "-c", "initdb -D /var/lib/postgresql/data/db --auth=trust >/dev/null && exec postgres -D /var/lib/postgresql/data/db -c listen_addresses= -c unix_socket_directories=/var/run/postgresql").trim();
  const args = (db) => ["--host", env.DOCKER_HOST, "exec", "-i", container, "psql", "-X", "-q", "-U", "postgres", "-d", db, "-At", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"];
  const raw = (db, input) => {
    try {
      return {
        code: 0,
        stdout: execFileSync("docker", args(db), { input, encoding: "utf8", timeout: 30000, env, stdio: ["pipe", "pipe", "pipe"] }),
        stderr: "",
      };
    } catch (error) {
      return { code: error.status ?? 1, stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? error.message) };
    }
  };
  const sql = (db, input) => {
    const result = raw(db, input);
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  const expectSqlError = (db, input, code) => {
    const result = raw(db, input);
    assert.notEqual(result.code, 0, `expected SQL failure:\n${input}`);
    assert.match(result.stderr, new RegExp(code), result.stderr);
    return result;
  };

  let sequence = 0;
  const fixture = () => {
    const db = "case_" + (++sequence);
    sql("postgres", `create database ${db} template brand_template;`);
    const execute = (query) => {
      const result = raw(db, `set role service_role; with result as (${query}) select coalesce(jsonb_agg(result),'[]') from result;`);
      return result.code === 0
        ? { data: JSON.parse(result.stdout), error: null }
        : { data: null, error: { message: result.stderr } };
    };
    return {
      db,
      run: (input) => sql(db, input),
      raw: (input) => raw(db, input),
      execute,
      client: () => brandClient(execute),
    };
  };

  try {
    docker("exec", container, "sh", "-c", "for i in $(seq 1 100); do pg_isready -U postgres >/dev/null 2>&1 && exit 0; sleep 0.1; done; exit 1");
    const identity = JSON.parse(docker("inspect", "--format", "{{json .}}", container));
    assert.equal(identity.HostConfig.NetworkMode, "none");
    assert.equal((identity.HostConfig.PortBindings && Object.keys(identity.HostConfig.PortBindings).length) || 0, 0);
    assert.ok(identity.Mounts.every((mount) => mount.Type === "tmpfs"), "no host/volume mounts");

    sql("postgres", "create database brand_template;");
    sql("brand_template", `
      create role anon;
      create role authenticated;
      create role service_role;
      create table public.empresa (id uuid primary key);
      grant usage on schema public to anon, authenticated, service_role;
    `);
    // Minimal, real migration prerequisites + the migration under test.
    for (const migration of [
      "20260903120000_multi_tenant_gate_2_empresa_dominio.sql",
      "20261211120000_empresa_marca.sql",
    ]) {
      sql("brand_template", read("supabase/migrations/" + migration));
    }
    sql("brand_template", "alter role service_role bypassrls;");

    const colorColumns = [
      "color_bg", "color_surface", "color_dark", "color_text",
      "color_text_inverse", "color_primary", "color_border", "color_muted",
    ];
    const pathColumns = ["logo_path", "hero_path", "favicon_path"];

    await t.test("no business defaults and least-privilege RLS/grants", () => {
      const f = fixture();
      assert.equal(f.run("select relrowsecurity::text || ':' || relforcerowsecurity::text from pg_class where oid='public.empresa_marca'::regclass"), "true:true");
      assert.equal(f.run("select string_agg(grantee || ':' || privilege_type, ',' order by grantee, privilege_type) from information_schema.role_table_grants where table_schema='public' and table_name='empresa_marca' and grantee in ('anon','authenticated','service_role')"), "service_role:SELECT");
      assert.equal(f.run("select count(*) from pg_policies where schemaname='public' and tablename='empresa_marca'"), "0");
      for (const role of ["anon", "authenticated"]) {
        assert.equal(f.run(`select has_table_privilege('${role}','public.empresa_marca','select')::text`), "false");
        assert.equal(f.run(`select has_table_privilege('${role}','public.empresa_marca','insert')::text`), "false");
      }
      assert.equal(f.run("select has_table_privilege('service_role','public.empresa_marca','select')::text"), "true");
      assert.equal(f.run("select has_table_privilege('service_role','public.empresa_marca','insert')::text"), "false");
      assert.equal(f.run("select has_table_privilege('service_role','public.empresa_marca','update')::text"), "false");
      assert.equal(f.run("select has_table_privilege('service_role','public.empresa_marca','delete')::text"), "false");

      const businessColumns = [
        "nombre", "descripcion", ...pathColumns, ...colorColumns, "font_title", "font_body",
      ];
      assert.equal(f.run(`select count(*) from information_schema.columns where table_schema='public' and table_name='empresa_marca' and column_name in (${businessColumns.map(literal).join(",")}) and column_default is not null`), "0");

      f.run(`insert into public.empresa (id) values (${literal(id(1))});`);
      f.run(`insert into public.empresa_marca (empresa_id, nombre) values (${literal(id(1))}, 'Marca sin personalizar');`);
      const row = JSON.parse(f.run(`select json_build_object(
        'nombre', nombre,
        'descripcion', descripcion,
        'logo_path', logo_path,
        'hero_path', hero_path,
        'favicon_path', favicon_path,
        'color_bg', color_bg,
        'color_surface', color_surface,
        'color_dark', color_dark,
        'color_text', color_text,
        'color_text_inverse', color_text_inverse,
        'color_primary', color_primary,
        'color_border', color_border,
        'color_muted', color_muted,
        'font_title', font_title,
        'font_body', font_body,
        'version', version,
        'actualizado_en_present', actualizado_en is not null
      ) from public.empresa_marca where empresa_id = ${literal(id(1))};`));
      assert.equal(row.nombre, "Marca sin personalizar");
      assert.equal(row.descripcion, null);
      for (const column of [...pathColumns, ...colorColumns, "font_title", "font_body"]) {
        assert.equal(row[column], null, `${column} must have no default`);
      }
      assert.equal(row.version, 1);
      assert.equal(row.actualizado_en_present, true);
      assert.ok(!JSON.stringify(row).toLowerCase().includes("raeyz"));
      assert.ok(!JSON.stringify(row).toLowerCase().includes("#e30b13"));
    });

    await t.test("constraints reject invalid hex, fonts, lengths, cross-company paths and cascade on delete", () => {
      const f = fixture();
      const companyA = id(1);
      const companyB = id(1, 2);
      f.run(`insert into public.empresa (id) values (${literal(companyA)}), (${literal(companyB)});`);

      f.run(`insert into public.empresa_marca (
        empresa_id, nombre, descripcion, logo_path, hero_path, favicon_path,
        color_bg, color_surface, color_dark, color_text, color_text_inverse,
        color_primary, color_border, color_muted, font_title, font_body, version
      ) values (
        ${literal(companyA)}, 'Comercio A', 'Descripcion A',
        ${literal(`empresa/${companyA}/marca/logo.png`)},
        ${literal(`empresa/${companyA}/marca/hero_v2.webp`)},
        ${literal(`empresa/${companyA}/marca/favicon.ico`)},
        '#f8fafc', '#ffffff', '#1f2937', '#111827', '#ffffff',
        '#334155', '#e2e8f0', '#64748b', 'Raleway', 'Inter', 2
      );`);

      for (const column of colorColumns) {
        for (const bad of ["#12345", "#gggggg", "e30b13", "#e30b13ff", "red"]) {
          expectSqlError(f.db, `update public.empresa_marca set ${column} = ${literal(bad)} where empresa_id = ${literal(companyA)};`, "23514");
        }
      }
      for (const [column, bad] of [["font_title", "Roboto"], ["font_body", "Comic Sans"], ["font_title", "inter"]]) {
        expectSqlError(f.db, `update public.empresa_marca set ${column} = ${literal(bad)} where empresa_id = ${literal(companyA)};`, "23514");
      }
      expectSqlError(f.db, `update public.empresa_marca set nombre = '' where empresa_id = ${literal(companyA)};`, "23514");
      expectSqlError(f.db, `update public.empresa_marca set nombre = ${literal("x".repeat(256))} where empresa_id = ${literal(companyA)};`, "23514");
      expectSqlError(f.db, `update public.empresa_marca set descripcion = ${literal("x".repeat(1001))} where empresa_id = ${literal(companyA)};`, "23514");

      for (const column of pathColumns) {
        for (const bad of [
          `empresa/${companyB}/marca/logo.png`,
          `empresa/${companyA}/marca/../logo.png`,
          `empresa/${companyA}/marca/..`,
          `empresa/${companyA}/marca/nested/logo.png`,
          `empresa/${companyA}/marca/logo.png?x=1`,
          `empresa/${companyA}/marca/bad name.png`,
          "https://cdn.example.test/empresa/logo.png",
        ]) {
          expectSqlError(f.db, `update public.empresa_marca set ${column} = ${literal(bad)} where empresa_id = ${literal(companyA)};`, "23514");
        }
      }
      expectSqlError(f.db, `insert into public.empresa_marca (empresa_id, nombre) values (${literal(id(9, 9))}, 'Sin empresa');`, "23503");

      f.run(`insert into public.empresa_marca (empresa_id, nombre, logo_path) values (
        ${literal(companyB)}, 'Comercio cascade', ${literal(`empresa/${companyB}/marca/logo.png`)}
      );`);
      assert.equal(f.run(`select count(*) from public.empresa_marca where empresa_id = ${literal(companyB)};`), "1");
      f.run(`delete from public.empresa where id = ${literal(companyB)};`);
      assert.equal(f.run(`select count(*) from public.empresa_marca where empresa_id = ${literal(companyB)};`), "0");
    });

    await t.test("only service_role can read; anon/authenticated have no access", () => {
      const f = fixture();
      const companyA = id(1);
      const companyB = id(1, 2);
      f.run(`insert into public.empresa (id) values (${literal(companyA)}), (${literal(companyB)});`);
      f.run(`insert into public.empresa_marca (empresa_id, nombre) values
        (${literal(companyA)}, 'Comercio A'),
        (${literal(companyB)}, 'Comercio B');`);

      for (const role of ["anon", "authenticated"]) {
        const result = f.raw(`set role ${role}; select count(*) from public.empresa_marca;`);
        assert.notEqual(result.code, 0);
        assert.match(result.stderr, /permission denied/i);
        assert.match(result.stderr, /42501/);
      }
      assert.equal(f.run("set role service_role; select count(*) from public.empresa_marca;").split("\n").at(-1), "2");
      const insertDenied = f.raw(`set role service_role; insert into public.empresa_marca (empresa_id, nombre) values (${literal(companyA)}, 'x');`);
      assert.notEqual(insertDenied.code, 0);
      assert.match(insertDenied.stderr, /permission denied/i);

      // Even a leaked SELECT grant cannot bypass forced RLS without policies.
      const rlsCheck = f.run(`
        begin;
        grant select on table public.empresa_marca to anon;
        set local role anon;
        select 'rows=' || count(*) from public.empresa_marca;
        rollback;
      `).split("\n").at(-1);
      assert.equal(rlsCheck, "rows=0");
      assert.equal(f.run("select has_table_privilege('anon','public.empresa_marca','select')::text"), "false");
    });

    await t.test("two companies with different brands load only their own row and missing rows are neutral", async () => {
      const f = fixture();
      const companyA = id(1);
      const companyB = id(1, 2);
      const companyEmpty = id(1, 3);
      f.run(`insert into public.empresa (id) values
        (${literal(companyA)}), (${literal(companyB)}), (${literal(companyEmpty)});`);

      const brandA = {
        nombre: "Comercio Alfa",
        descripcion: "Alfa",
        logo_path: `empresa/${companyA}/marca/logo-alfa.png`,
        hero_path: `empresa/${companyA}/marca/hero-alfa.webp`,
        favicon_path: `empresa/${companyA}/marca/favicon-alfa.ico`,
        color_bg: "#010101", color_surface: "#020202", color_dark: "#030303", color_text: "#040404",
        color_text_inverse: "#050505", color_primary: "#060606", color_border: "#070707", color_muted: "#080808",
        font_title: "Raleway", font_body: "Inter", version: 4,
      };
      const brandB = {
        nombre: "Comercio Beta",
        descripcion: "Beta",
        logo_path: `empresa/${companyB}/marca/logo-beta.png`,
        hero_path: `empresa/${companyB}/marca/hero-beta.webp`,
        favicon_path: `empresa/${companyB}/marca/favicon-beta.ico`,
        color_bg: "#111111", color_surface: "#121212", color_dark: "#131313", color_text: "#141414",
        color_text_inverse: "#151515", color_primary: "#161616", color_border: "#171717", color_muted: "#181818",
        font_title: "Inter", font_body: "Raleway", version: 9,
      };
      for (const [company, brand] of [[companyA, brandA], [companyB, brandB]]) {
        f.run(`insert into public.empresa_marca (
          empresa_id, nombre, descripcion, logo_path, hero_path, favicon_path,
          color_bg, color_surface, color_dark, color_text, color_text_inverse,
          color_primary, color_border, color_muted, font_title, font_body, version
        ) values (
          ${literal(company)}, ${literal(brand.nombre)}, ${literal(brand.descripcion)},
          ${literal(brand.logo_path)}, ${literal(brand.hero_path)}, ${literal(brand.favicon_path)},
          ${literal(brand.color_bg)}, ${literal(brand.color_surface)}, ${literal(brand.color_dark)},
          ${literal(brand.color_text)}, ${literal(brand.color_text_inverse)}, ${literal(brand.color_primary)},
          ${literal(brand.color_border)}, ${literal(brand.color_muted)},
          ${literal(brand.font_title)}, ${literal(brand.font_body)}, ${brand.version}
        );`);
      }

      const expectedConfig = (brand) => ({
        name: brand.nombre,
        description: brand.descripcion,
        logoPath: brand.logo_path,
        heroPath: brand.hero_path,
        faviconPath: brand.favicon_path,
        colorBg: brand.color_bg,
        colorSurface: brand.color_surface,
        colorDark: brand.color_dark,
        colorText: brand.color_text,
        colorTextInverse: brand.color_text_inverse,
        colorPrimary: brand.color_primary,
        colorBorder: brand.color_border,
        colorMuted: brand.color_muted,
        fontTitle: brand.font_title,
        fontBody: brand.font_body,
        version: brand.version,
      });

      const loadedA = await loadStoreBrand(f.client(), companyA);
      const loadedB = await loadStoreBrand(f.client(), companyB);
      assert.deepEqual(loadedA, expectedConfig(brandA));
      assert.deepEqual(loadedB, expectedConfig(brandB));
      assert.ok(!JSON.stringify(loadedA).includes(companyB));
      assert.ok(!JSON.stringify(loadedB).includes(companyA));

      const neutral = await loadStoreBrand(f.client(), companyEmpty);
      assert.equal(neutral, NEUTRAL_BRAND);

      // A direct SQL attempt to wire A's row to B's asset fails at the DB layer.
      expectSqlError(f.db, `update public.empresa_marca set logo_path = ${literal(`empresa/${companyB}/marca/logo-beta.png`)} where empresa_id = ${literal(companyA)};`, "23514");
      assert.equal((await loadStoreBrand(f.client(), companyA)).logoPath, brandA.logo_path);
    });
  } finally {
    assert.equal(docker("stop", "--timeout", "1", container).trim(), container);
    let remaining = container;
    for (let n = 0; n < 30; n++) {
      remaining = docker("ps", "-a", "--no-trunc", "--filter", `id=${container}`, "--format", "{{.ID}}").trim();
      if (!remaining) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(remaining, "", "created --rm container removed within bounded cleanup wait");
  }
});
