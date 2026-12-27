import type { SupabaseClient } from "@supabase/supabase-js";

// Resolves one company's visual identity from public.empresa_marca (ADR 0001
// §3 and ADR 0004). A stored row always wins. Without a row (or if the read
// fails) the caller gets the code seed for that exact company when one exists
// (currently Raeyz and FG, so their storefronts keep their identity without
// a DB migration or Storage bucket), otherwise the neutral platform identity.
// It never falls back to instance.config.json, another company's brand, or a
// seed matched by host/name. Asset paths are re-validated here so a row from
// company A can never point at another company's Storage objects.

export type BrandFont = "Inter" | "Raleway" | null;

export type BrandConfig = {
  name: string;
  description: string | null;
  logoPath: string | null;
  heroPath: string | null;
  faviconPath: string | null;
  colorBg: string | null;
  colorSurface: string | null;
  colorDark: string | null;
  colorText: string | null;
  colorTextInverse: string | null;
  colorPrimary: string | null;
  colorBorder: string | null;
  colorMuted: string | null;
  fontTitle: BrandFont;
  fontBody: BrandFont;
  version: number;
};

export const NEUTRAL_BRAND: BrandConfig = Object.freeze({
  name: "Tienda",
  description: null,
  logoPath: null,
  heroPath: null,
  faviconPath: null,
  colorBg: "#f8fafc",
  colorSurface: "#ffffff",
  colorDark: "#1f2937",
  colorText: "#111827",
  colorTextInverse: "#ffffff",
  colorPrimary: "#334155",
  colorBorder: "#e2e8f0",
  colorMuted: "#64748b",
  fontTitle: "Inter",
  fontBody: "Inter",
  version: 0,
});

// Exact company id of Raeyz. Source of truth: public.empresa / empresa_dominio
// (local environment maps raeyz.tiendaro.com -> this company named "Raeyz").
// If another environment provisions a different empresa_id, a row in
// public.empresa_marca (or updating this manifest) is required; host/name are
// never used to match the seed.
export const RAEYZ_EMPRESA_ID = "669feff4-52e4-4d84-9728-1336d6eb3fed";

// Minimal code seed preserving Raeyz's current identity until its row is loaded
// into public.empresa_marca. Static assets live in public/images, so no Storage
// bucket is needed. border/muted stay null and are derived from colorText by
// brandUi (0.18 / 0.68), matching the current stylesheet exactly.
export const RAEYZ_BRAND_SEED: BrandConfig = Object.freeze({
  name: "Raeyz",
  description: "Raeyz ecommerce storefront",
  logoPath: "/images/logo.PNG",
  heroPath: "/images/obra.png",
  faviconPath: "/images/favicon.ico",
  colorBg: "#e7e2d3",
  colorSurface: "#f8f5ec",
  colorDark: "#0d0d0e",
  colorText: "#0d0d0e",
  colorTextInverse: "#fcfaf4",
  colorPrimary: "#e30b13",
  colorBorder: null,
  colorMuted: null,
  fontTitle: "Raleway",
  fontBody: "Inter",
  version: 1,
});

// Exact company id of FG Herramientas. Source of truth: public.empresa /
// empresa_dominio (local environment maps fg.localhost and fg.tiendaro.com ->
// this company). Host/name are never used to match the seed.
export const FG_EMPRESA_ID = "34f72f79-8a9c-44a9-aa4f-a881a354f3a2";

// Minimal code seed carrying FG's delivered V2 identity until its row is loaded
// into public.empresa_marca. Static assets live in public/images, so no Storage
// bucket is needed. border/muted stay null and are derived from colorText by
// brandUi (0.18 / 0.68). Text on primary and accent text are derived per
// contrast by brandUi: on-primary resolves to colorText (#171717 over #ffad14)
// and accent text to colorText (#ffad14 on white does not reach 3:1).
export const FG_BRAND_SEED: BrandConfig = Object.freeze({
  name: "FG | La Casa de la Herramienta",
  description:
    "Encontrá herramientas eléctricas y manuales, equipos de jardín, pintura y accesorios en FG. Consultá por entrega a domicilio o retiro en el local.",
  logoPath: "/images/fg-logo.png",
  heroPath: "/images/fg-hero.webp",
  faviconPath: "/images/fg-favicon.ico",
  colorBg: "#ffffff",
  colorSurface: "#ffffff",
  colorDark: "#171717",
  colorText: "#171717",
  colorTextInverse: "#ffffff",
  colorPrimary: "#ffad14",
  colorBorder: null,
  colorMuted: null,
  fontTitle: "Inter",
  fontBody: "Inter",
  version: 1,
});

export const COMPANY_BRAND_SEEDS: Readonly<Record<string, BrandConfig>> = Object.freeze({
  [RAEYZ_EMPRESA_ID]: RAEYZ_BRAND_SEED,
  [FG_EMPRESA_ID]: FG_BRAND_SEED,
});

export function seedBrandForCompany(empresaId: string): BrandConfig | null {
  if (typeof empresaId !== "string") return null;
  const key = empresaId.toLowerCase();
  return Object.prototype.hasOwnProperty.call(COMPANY_BRAND_SEEDS, key)
    ? COMPANY_BRAND_SEEDS[key]
    : null;
}

export function fallbackBrandForCompany(empresaId: string): BrandConfig {
  return seedBrandForCompany(empresaId) ?? NEUTRAL_BRAND;
}

type EmpresaMarcaRow = {
  nombre: string;
  descripcion: string | null;
  logo_path: string | null;
  hero_path: string | null;
  favicon_path: string | null;
  color_bg: string | null;
  color_surface: string | null;
  color_dark: string | null;
  color_text: string | null;
  color_text_inverse: string | null;
  color_primary: string | null;
  color_border: string | null;
  color_muted: string | null;
  font_title: string | null;
  font_body: string | null;
  version: number | string;
};

const SELECT_COLUMNS = [
  "nombre",
  "descripcion",
  "logo_path",
  "hero_path",
  "favicon_path",
  "color_bg",
  "color_surface",
  "color_dark",
  "color_text",
  "color_text_inverse",
  "color_primary",
  "color_border",
  "color_muted",
  "font_title",
  "font_body",
  "version",
].join(", ");

const SAFE_FILENAME = /^[A-Za-z0-9._-]+$/;

function scopedBrandPath(empresaId: string, value: string | null): string | null {
  if (typeof value !== "string") return null;
  const prefix = `empresa/${empresaId}/marca/`;
  if (!value.startsWith(prefix)) return null;
  const filename = value.slice(prefix.length);
  if (!SAFE_FILENAME.test(filename)) return null;
  if (filename === "." || filename === ".." || filename.includes("..")) return null;
  return value;
}

function allowedFont(value: string | null): BrandFont {
  return value === "Inter" || value === "Raleway" ? value : null;
}

export async function loadStoreBrand(
  client: Pick<SupabaseClient, "from">,
  empresaId: string,
): Promise<BrandConfig> {
  const fallback = fallbackBrandForCompany(empresaId);
  try {
    const { data, error } = await client
      .from("empresa_marca")
      .select(SELECT_COLUMNS)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    if (error || !data) return fallback;

    const row = data as unknown as EmpresaMarcaRow;
    const version = Number(row.version);
    return {
      name: row.nombre || NEUTRAL_BRAND.name,
      description: row.descripcion ?? null,
      logoPath: scopedBrandPath(empresaId, row.logo_path),
      heroPath: scopedBrandPath(empresaId, row.hero_path),
      faviconPath: scopedBrandPath(empresaId, row.favicon_path),
      colorBg: row.color_bg ?? null,
      colorSurface: row.color_surface ?? null,
      colorDark: row.color_dark ?? null,
      colorText: row.color_text ?? null,
      colorTextInverse: row.color_text_inverse ?? null,
      colorPrimary: row.color_primary ?? null,
      colorBorder: row.color_border ?? null,
      colorMuted: row.color_muted ?? null,
      fontTitle: allowedFont(row.font_title),
      fontBody: allowedFont(row.font_body),
      version: Number.isFinite(version) ? version : NEUTRAL_BRAND.version,
    };
  } catch {
    return fallback;
  }
}
