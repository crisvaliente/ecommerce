import type { SupabaseClient } from "@supabase/supabase-js";

// Resolves one company's visual identity from public.empresa_marca (ADR 0001
// §3 and ADR 0004). Without a stored row, or if the read fails, the caller gets
// the neutral platform identity; never the Raeyz brand from instance.config.
// Asset paths are re-validated here so a row from company A can never point at
// another company's Storage objects.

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
  if (filename === "." || filename === "..") return null;
  return value;
}

function allowedFont(value: string | null): BrandFont {
  return value === "Inter" || value === "Raleway" ? value : null;
}

export async function loadStoreBrand(
  client: Pick<SupabaseClient, "from">,
  empresaId: string,
): Promise<BrandConfig> {
  try {
    const { data, error } = await client
      .from("empresa_marca")
      .select(SELECT_COLUMNS)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    if (error || !data) return NEUTRAL_BRAND;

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
    return NEUTRAL_BRAND;
  }
}
