import { NEUTRAL_BRAND, type BrandConfig, type BrandFont } from "./storeBrand.ts";

// Presentation helpers for the per-company brand resolved on the server
// (ADR 0001 §3 / ADR 0004). Everything here is deterministic and side-effect
// free so the SSR <style id="brand-vars"> and the public assets can be asserted
// in unit tests without a database or network.

export const BRAND_ASSETS_BUCKET = "marca-archivos";

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

export const NEUTRAL_IMAGE_PLACEHOLDER =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="100" viewBox="0 0 80 100"></svg>',
  );

const FONT_STACKS: Record<"Inter" | "Raleway", string> = {
  Inter: '"Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  Raleway: '"Raleway", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
};

export type BrandPalette = {
  colorBg: string;
  colorSurface: string;
  colorDark: string;
  colorText: string;
  colorTextInverse: string;
  colorPrimary: string;
  colorBorder: string;
  colorMuted: string;
  fontTitle: "Inter" | "Raleway";
  fontBody: "Inter" | "Raleway";
};

function validHex(value: string | null | undefined, fallback: string): string {
  return typeof value === "string" && HEX_COLOR.test(value) ? value.toLowerCase() : fallback;
}

function rgbaFromHex(hex: string, alpha: number): string {
  const red = Number.parseInt(hex.slice(1, 3), 16);
  const green = Number.parseInt(hex.slice(3, 5), 16);
  const blue = Number.parseInt(hex.slice(5, 7), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function validFont(value: BrandFont | null | undefined, fallback: "Inter" | "Raleway"): "Inter" | "Raleway" {
  return value === "Inter" || value === "Raleway" ? value : fallback;
}

// Missing colors fall back to the neutral platform palette, never to Raeyz.
// Border and muted have no neutral "brand" source, so when a company defines
// its text color but leaves them null they are derived from that text color
// with the same alpha steps the original stylesheet used (0.18 / 0.68).
// Without a text color the neutral fallbacks are used as-is.
export function resolveBrandPalette(brand: BrandConfig): BrandPalette {
  const colorText = validHex(brand.colorText, NEUTRAL_BRAND.colorText as string);
  const colorTextSource = validHex(brand.colorText, "");

  const colorBorder = brand.colorBorder
    ? validHex(brand.colorBorder, NEUTRAL_BRAND.colorBorder as string)
    : colorTextSource
      ? rgbaFromHex(colorTextSource, 0.18)
      : (NEUTRAL_BRAND.colorBorder as string);

  const colorMuted = brand.colorMuted
    ? validHex(brand.colorMuted, NEUTRAL_BRAND.colorMuted as string)
    : colorTextSource
      ? rgbaFromHex(colorTextSource, 0.68)
      : (NEUTRAL_BRAND.colorMuted as string);

  return {
    colorBg: validHex(brand.colorBg, NEUTRAL_BRAND.colorBg as string),
    colorSurface: validHex(brand.colorSurface, NEUTRAL_BRAND.colorSurface as string),
    colorDark: validHex(brand.colorDark, NEUTRAL_BRAND.colorDark as string),
    colorText,
    colorTextInverse: validHex(brand.colorTextInverse, NEUTRAL_BRAND.colorTextInverse as string),
    colorPrimary: validHex(brand.colorPrimary, NEUTRAL_BRAND.colorPrimary as string),
    colorBorder,
    colorMuted,
    fontTitle: validFont(brand.fontTitle, validFont(NEUTRAL_BRAND.fontTitle, "Inter")),
    fontBody: validFont(brand.fontBody, validFont(NEUTRAL_BRAND.fontBody, "Inter")),
  };
}

// WCAG 2.x relative luminance for an opaque #rrggbb color. Invalid input is
// treated as black (luminance 0) so derived colors stay deterministic.
export function relativeLuminance(hex: string): number {
  if (!HEX_COLOR.test(hex)) return 0;
  const channels = [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ].map((value) => {
    const ratio = value / 255;
    return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

// WCAG 2.x contrast ratio between two opaque #rrggbb colors. Returns 1 when
// either color is not a valid hex, which means "no usable contrast".
export function contrastRatio(firstHex: string, secondHex: string): number {
  if (!HEX_COLOR.test(firstHex) || !HEX_COLOR.test(secondHex)) return 1;
  const first = relativeLuminance(firstHex);
  const second = relativeLuminance(secondHex);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

// Text color that sits on top of a filled primary surface. Picks whichever of
// the brand's two text colors contrasts more with the primary; a tie keeps the
// inverse color so dark-primaries brands (Raeyz) stay byte-identical to before.
export function resolveOnPrimaryColor(
  colorPrimary: string,
  colorText: string,
  colorTextInverse: string,
): string {
  const inverseContrast = contrastRatio(colorPrimary, colorTextInverse);
  const textContrast = contrastRatio(colorPrimary, colorText);
  return inverseContrast >= textContrast ? colorTextInverse : colorText;
}

// Text color for brand accents used as text on the page background. A pale
// primary such as FG's orange has no usable contrast on white, so the brand
// text color is used instead.
export const ACCENT_TEXT_MIN_CONTRAST = 3;

export function resolveAccentTextColor(
  colorPrimary: string,
  colorBg: string,
  colorText: string,
): string {
  return contrastRatio(colorPrimary, colorBg) >= ACCENT_TEXT_MIN_CONTRAST
    ? colorPrimary
    : colorText;
}

// Deterministic CSS text for the SSR <style id="brand-vars"> block. Variable
// order and formatting are stable so the same BrandConfig always emits the
// same bytes (no flash between server HTML and hydration).
export function renderBrandVarsCss(brand: BrandConfig): string {
  const palette = resolveBrandPalette(brand);
  const colorOnPrimary = resolveOnPrimaryColor(
    palette.colorPrimary,
    palette.colorText,
    palette.colorTextInverse,
  );
  const colorAccentText = resolveAccentTextColor(
    palette.colorPrimary,
    palette.colorBg,
    palette.colorText,
  );
  return (
    ":root{" +
    `--color-bg:${palette.colorBg};` +
    `--color-surface:${palette.colorSurface};` +
    `--color-dark:${palette.colorDark};` +
    `--color-text:${palette.colorText};` +
    `--color-text-inverse:${palette.colorTextInverse};` +
    `--color-primary:${palette.colorPrimary};` +
    `--color-border:${palette.colorBorder};` +
    `--color-muted:${palette.colorMuted};` +
    `--color-on-primary:${colorOnPrimary};` +
    `--color-accent-text:${colorAccentText};` +
    `--font-title:${FONT_STACKS[palette.fontTitle]};` +
    `--font-body:${FONT_STACKS[palette.fontBody]};` +
    "}"
  );
}

const PUBLIC_STATIC_ASSET = /^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Only known-shape public assets under /images can be referenced as static
// brand paths (used by the code seed while Storage is not provisioned).
function isPublicStaticBrandPath(path: string): boolean {
  if (!PUBLIC_STATIC_ASSET.test(path)) return false;
  if (path.includes("..") || path.includes("//")) return false;
  return true;
}

// Storage paths must keep the exact empresa/<empresaId>/marca/<filename> shape.
// Cross-company scoping is enforced earlier by loadStoreBrand (which knows the
// empresaId); here we only accept well-formed scoped Storage paths.
function isStorageBrandPath(path: string): boolean {
  if (!path.startsWith("empresa/") || path.includes("//") || path.includes("..")) return false;
  const segments = path.split("/");
  if (segments.length !== 4) return false;
  const [root, empresaId, folder, filename] = segments;
  if (root !== "empresa" || folder !== "marca") return false;
  if (!SAFE_SEGMENT.test(empresaId) || empresaId === "." || empresaId === "..") return false;
  if (!SAFE_SEGMENT.test(filename) || filename === "." || filename === "..") return false;
  return true;
}

// Public static path or public Storage URL for a validated brand asset path.
// Returns null when the path is malformed/unsupported or, for Storage paths,
// when the Supabase origin is not configured (callers then render a fallback).
export function brandAssetUrl(
  path: string | null | undefined,
  supabaseUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  if (typeof path !== "string" || path.length === 0) return null;
  if (isPublicStaticBrandPath(path)) return path;
  if (!isStorageBrandPath(path)) return null;
  if (typeof supabaseUrl !== "string" || supabaseUrl.trim().length === 0) return null;
  const origin = supabaseUrl.trim().replace(/\/+$/, "");
  return `${origin}/storage/v1/object/public/${BRAND_ASSETS_BUCKET}/${path}`;
}

export function brandLogoSrc(
  brand: BrandConfig,
  supabaseUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  return brandAssetUrl(brand.logoPath, supabaseUrl);
}

export function brandHeroSrc(
  brand: BrandConfig,
  supabaseUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  return brandAssetUrl(brand.heroPath, supabaseUrl);
}

export function brandFaviconHref(
  brand: BrandConfig,
  supabaseUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  return brandAssetUrl(brand.faviconPath, supabaseUrl);
}
