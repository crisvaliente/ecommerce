import assert from "node:assert/strict";
import test from "node:test";

import { NEUTRAL_BRAND, loadStoreBrand } from "../src/lib/storeBrand.ts";

const EMPRESA_A = "11111111-1111-4111-8111-111111111111";
const EMPRESA_B = "22222222-2222-4222-8222-222222222222";

const FULL_ROW_A = {
  nombre: "Comercio Alfa",
  descripcion: "Identidad de Alfa",
  logo_path: `empresa/${EMPRESA_A}/marca/logo.png`,
  hero_path: `empresa/${EMPRESA_A}/marca/hero.webp`,
  favicon_path: `empresa/${EMPRESA_A}/marca/favicon.ico`,
  color_bg: "#f8fafc",
  color_surface: "#ffffff",
  color_dark: "#1f2937",
  color_text: "#111827",
  color_text_inverse: "#ffffff",
  color_primary: "#334155",
  color_border: "#e2e8f0",
  color_muted: "#64748b",
  font_title: "Raleway",
  font_body: "Inter",
  version: 3,
};

function fakeClient({ row = null, error = null, throwOnRead = false } = {}) {
  const calls = { from: [], select: [], eq: [] };
  const client = {
    from(table) {
      calls.from.push(table);
      return {
        select(columns) {
          calls.select.push(columns);
          return this;
        },
        eq(column, value) {
          calls.eq.push({ column, value });
          return this;
        },
        async maybeSingle() {
          if (throwOnRead) throw new Error("connection reset");
          return { data: row, error };
        },
      };
    },
  };
  return { client, calls };
}

test("a complete row maps to the exact BrandConfig filtered by empresa_id", async () => {
  const { client, calls } = fakeClient({ row: FULL_ROW_A });

  const brand = await loadStoreBrand(client, EMPRESA_A);

  assert.deepEqual(brand, {
    name: "Comercio Alfa",
    description: "Identidad de Alfa",
    logoPath: `empresa/${EMPRESA_A}/marca/logo.png`,
    heroPath: `empresa/${EMPRESA_A}/marca/hero.webp`,
    faviconPath: `empresa/${EMPRESA_A}/marca/favicon.ico`,
    colorBg: "#f8fafc",
    colorSurface: "#ffffff",
    colorDark: "#1f2937",
    colorText: "#111827",
    colorTextInverse: "#ffffff",
    colorPrimary: "#334155",
    colorBorder: "#e2e8f0",
    colorMuted: "#64748b",
    fontTitle: "Raleway",
    fontBody: "Inter",
    version: 3,
  });
  assert.deepEqual(calls.from, ["empresa_marca"]);
  assert.deepEqual(calls.eq, [{ column: "empresa_id", value: EMPRESA_A }]);
});

test("a missing row returns NEUTRAL_BRAND", async () => {
  const { client } = fakeClient({ row: null });
  assert.equal(await loadStoreBrand(client, EMPRESA_A), NEUTRAL_BRAND);
  assert.deepEqual(await loadStoreBrand(client, EMPRESA_A), NEUTRAL_BRAND);
});

test("a read error returns NEUTRAL_BRAND without throwing", async () => {
  const errored = fakeClient({ error: { message: "permission denied" } });
  assert.equal(await loadStoreBrand(errored.client, EMPRESA_A), NEUTRAL_BRAND);

  const thrown = fakeClient({ throwOnRead: true });
  assert.equal(await loadStoreBrand(thrown.client, EMPRESA_A), NEUTRAL_BRAND);
});

test("NEUTRAL_BRAND is neutral and never carries Raeyz identity or assets", () => {
  assert.ok(NEUTRAL_BRAND.name.length > 0);
  assert.ok(!/raeyz/i.test(NEUTRAL_BRAND.name));
  assert.ok(!JSON.stringify(NEUTRAL_BRAND).toLowerCase().includes("raeyz"));
  assert.ok(!JSON.stringify(NEUTRAL_BRAND).toLowerCase().includes("#e30b13"));
  assert.equal(NEUTRAL_BRAND.logoPath, null);
  assert.equal(NEUTRAL_BRAND.heroPath, null);
  assert.equal(NEUTRAL_BRAND.faviconPath, null);
  assert.ok(NEUTRAL_BRAND.fontTitle === null || ["Inter", "Raleway"].includes(NEUTRAL_BRAND.fontTitle));
  assert.ok(NEUTRAL_BRAND.fontBody === null || ["Inter", "Raleway"].includes(NEUTRAL_BRAND.fontBody));
  for (const color of [
    NEUTRAL_BRAND.colorBg,
    NEUTRAL_BRAND.colorSurface,
    NEUTRAL_BRAND.colorDark,
    NEUTRAL_BRAND.colorText,
    NEUTRAL_BRAND.colorTextInverse,
    NEUTRAL_BRAND.colorPrimary,
    NEUTRAL_BRAND.colorBorder,
    NEUTRAL_BRAND.colorMuted,
  ]) {
    if (color !== null) assert.match(color, /^#[0-9a-fA-F]{6}$/);
  }
});

test("a path belonging to another company (or malformed) is ignored as null", async () => {
  const foreignLogo = `empresa/${EMPRESA_B}/marca/logo.png`;
  const foreignHero = `empresa/${EMPRESA_B}/marca/hero.webp`;
  const foreignFavicon = `empresa/${EMPRESA_B}/marca/favicon.ico`;
  for (const [field, value] of [
    ["logo_path", foreignLogo],
    ["hero_path", foreignHero],
    ["favicon_path", foreignFavicon],
    ["logo_path", `empresa/${EMPRESA_A}/marca/../logo.png`],
    ["logo_path", `empresa/${EMPRESA_A}/marca/nested/logo.png`],
    ["logo_path", `empresa/${EMPRESA_A}/marca/logo.png?x=1`],
    ["logo_path", `https://cdn.example.test/empresa/${EMPRESA_A}/marca/logo.png`],
    ["logo_path", `empresa/${EMPRESA_A}/marca/..`],
  ]) {
    const { client } = fakeClient({
      row: {
        ...FULL_ROW_A,
        [field]: value,
      },
    });
    const brand = await loadStoreBrand(client, EMPRESA_A);
    const key = { logo_path: "logoPath", hero_path: "heroPath", favicon_path: "faviconPath" }[field];
    assert.equal(brand[key], null, `${field}=${value} must be ignored`);
    assert.equal(brand.name, FULL_ROW_A.nombre, "other fields still load");
  }
});

test("two companies with distinct rows each load only their own brand", async () => {
  const rowA = FULL_ROW_A;
  const rowB = {
    ...FULL_ROW_A,
    nombre: "Comercio Beta",
    descripcion: "Identidad de Beta",
    logo_path: `empresa/${EMPRESA_B}/marca/logo-beta.png`,
    hero_path: `empresa/${EMPRESA_B}/marca/hero-beta.webp`,
    favicon_path: `empresa/${EMPRESA_B}/marca/favicon-beta.ico`,
    color_bg: "#010203",
    color_surface: "#040506",
    color_dark: "#070809",
    color_text: "#0a0b0c",
    color_text_inverse: "#0d0e0f",
    color_primary: "#101112",
    color_border: "#131415",
    color_muted: "#161718",
    font_title: "Inter",
    font_body: "Raleway",
    version: 7,
  };
  const rows = { [EMPRESA_A]: rowA, [EMPRESA_B]: rowB };
  const clientFor = (empresaId) => {
    const calls = { from: [], select: [], eq: [] };
    return {
      calls,
      from(table) {
        calls.from.push(table);
        return {
          select(columns) {
            calls.select.push(columns);
            return this;
          },
          eq(column, value) {
            calls.eq.push({ column, value });
            return this;
          },
          async maybeSingle() {
            return { data: rows[empresaId] ?? null, error: null };
          },
        };
      },
    };
  };

  for (const [empresaId, expected] of [
    [EMPRESA_A, rowA],
    [EMPRESA_B, rowB],
  ]) {
    const client = clientFor(empresaId);
    const brand = await loadStoreBrand(client, empresaId);
    assert.equal(brand.name, expected.nombre);
    assert.equal(brand.logoPath, expected.logo_path);
    assert.ok(!JSON.stringify(brand).includes(empresaId === EMPRESA_A ? EMPRESA_B : EMPRESA_A));
    assert.deepEqual(client.calls.eq, [{ column: "empresa_id", value: empresaId }]);
  }
});
