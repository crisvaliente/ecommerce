import type { CategoriaStorefront, ProductoStorefront } from "./storefrontCatalog.ts";
import { STOREFRONT_HOMES } from "../storefront/homes.ts";

export type HeroBlock = {
  kind: "hero";
  title?: string;
  accent?: string;
  subtitle?: string;
  ctaLabel?: string;
  ctaHref?: string;
  image?: string;
};

export type CategoriesBlock = {
  kind: "categories";
  title?: string;
  limit?: number;
};

export type FeaturedBlock = {
  kind: "featured";
  title?: string;
  limit?: number;
  productoIds?: readonly string[];
};

export type CatalogCtaBlock = {
  kind: "catalogCta";
  label: string;
  href?: string;
};

export type HomeBlock = HeroBlock | CategoriesBlock | FeaturedBlock | CatalogCtaBlock;

export type StorefrontHome = {
  blocks: HomeBlock[];
};

// Neutral storefront shown for any company without an explicit manifest entry.
// The hero intentionally carries no override: RayzSection fills it with the
// host brand defaults (NEUTRAL_BRAND when the company has no brand row).
export const DEFAULT_NEUTRAL_HOME: StorefrontHome = {
  blocks: [
    { kind: "hero" },
    { kind: "catalogCta", label: "Ver catálogo", href: "/coleccion" },
  ],
};

export function isInternalHref(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (!value.startsWith("/") || value.startsWith("//")) return false;
  if (/[\s\\\x00-\x1f\x7f]/.test(value)) return false;
  return true;
}

function normalizeText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeLimit(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return undefined;
  return value;
}

function sanitizeBlock(block: HomeBlock): HomeBlock | null {
  if (!block || typeof block !== "object") return null;

  switch (block.kind) {
    case "hero": {
      const next: HeroBlock = { kind: "hero" };
      const title = normalizeText(block.title);
      const accent = normalizeText(block.accent);
      const subtitle = normalizeText(block.subtitle);
      const ctaLabel = normalizeText(block.ctaLabel);
      const image = normalizeText(block.image);
      if (title !== undefined) next.title = title;
      if (accent !== undefined) next.accent = accent;
      if (subtitle !== undefined) next.subtitle = subtitle;
      if (ctaLabel !== undefined) next.ctaLabel = ctaLabel;
      if (isInternalHref(block.ctaHref)) next.ctaHref = block.ctaHref;
      if (image !== undefined) next.image = image;
      return next;
    }
    case "categories": {
      const next: CategoriesBlock = { kind: "categories" };
      const title = normalizeText(block.title);
      const limit = normalizeLimit(block.limit);
      if (title !== undefined) next.title = title;
      if (limit !== undefined) next.limit = limit;
      return next;
    }
    case "featured": {
      const next: FeaturedBlock = { kind: "featured" };
      const title = normalizeText(block.title);
      const limit = normalizeLimit(block.limit);
      if (title !== undefined) next.title = title;
      if (limit !== undefined) next.limit = limit;
      if (Array.isArray(block.productoIds)) {
        next.productoIds = block.productoIds.filter(
          (id): id is string => typeof id === "string" && id.length > 0,
        );
      }
      return next;
    }
    case "catalogCta": {
      const label = normalizeText(block.label) ?? "Ver catálogo";
      const next: CatalogCtaBlock = { kind: "catalogCta", label };
      if (isInternalHref(block.href)) next.href = block.href;
      return next;
    }
    default:
      return null;
  }
}

export function sanitizeStorefrontHome(home: StorefrontHome | null | undefined): StorefrontHome {
  if (!home || !Array.isArray(home.blocks)) return { blocks: [] };
  return {
    blocks: home.blocks
      .map((block) => sanitizeBlock(block))
      .filter((block): block is HomeBlock => block !== null),
  };
}

export function resolveStorefrontHome(empresaId: string | null | undefined): StorefrontHome {
  if (typeof empresaId !== "string") return DEFAULT_NEUTRAL_HOME;
  const manifestHome = STOREFRONT_HOMES.get(empresaId);
  if (!manifestHome) return DEFAULT_NEUTRAL_HOME;
  return sanitizeStorefrontHome(manifestHome);
}

function productStock(product: ProductoStorefront): number {
  if (typeof productoValue(product, "stock_efectivo") === "number") {
    const stock = productoValue(product, "stock_efectivo") as number;
    if (Number.isFinite(stock)) return stock;
  }
  const fallback = productoValue(product, "stock");
  return typeof fallback === "number" && Number.isFinite(fallback) ? fallback : 0;
}

function productoValue(product: unknown, key: string): unknown {
  if (!product || typeof product !== "object") return undefined;
  return (product as Record<string, unknown>)[key];
}

export function isFeaturedProductAvailable(product: ProductoStorefront): boolean {
  if (!product || typeof product !== "object") return false;
  const estado = productoValue(product, "estado");
  if (estado !== undefined && estado !== "published") return false;
  return productStock(product) > 0;
}

export type HeroTitleParts = {
  lead: string;
  accent: string;
  tail: string;
};

// Splits a hero title around an optional accent phrase so the presentation can
// wrap only that real segment in <em>. When the phrase is absent or empty the
// whole title stays plain (never a fabricated accent).
export function splitHeroTitle(title: string, accent: string | undefined): HeroTitleParts {
  const safeTitle = typeof title === "string" ? title : "";
  const phrase = typeof accent === "string" ? accent : "";
  if (!phrase) return { lead: safeTitle, accent: "", tail: "" };
  const index = safeTitle.indexOf(phrase);
  if (index < 0) return { lead: safeTitle, accent: "", tail: "" };
  return {
    lead: safeTitle.slice(0, index),
    accent: phrase,
    tail: safeTitle.slice(index + phrase.length),
  };
}

export type FeaturedSortMode = "featured" | "price-asc" | "price-desc";

// Client-side ordering of already-selected featured products by real price.
// Never mutates the input; "featured" preserves the server/selection order.
export function sortFeaturedProducts(
  productos: readonly ProductoStorefront[],
  mode: FeaturedSortMode,
): ProductoStorefront[] {
  if (!Array.isArray(productos)) return [];
  const copy = [...productos];
  if (mode === "price-asc") copy.sort((a, b) => a.precio - b.precio);
  else if (mode === "price-desc") copy.sort((a, b) => b.precio - a.precio);
  return copy;
}

export function selectFeaturedProducts(
  empresaId: string,
  productos: readonly ProductoStorefront[],
  block: Pick<FeaturedBlock, "productoIds" | "limit"> = {},
): ProductoStorefront[] {
  if (!Array.isArray(productos)) return [];

  const scoped = productos.filter((producto) => {
    if (!producto || typeof producto !== "object") return false;
    const productEmpresaId = productoValue(producto, "empresa_id");
    return productEmpresaId === undefined || productEmpresaId === empresaId;
  });

  const limit = normalizeLimit(block?.limit);
  const max = limit === undefined ? scoped.length : limit;
  if (max === 0) return [];

  if (Array.isArray(block?.productoIds)) {
    const byId = new Map<string, ProductoStorefront>();
    for (const producto of scoped) {
      if (typeof producto.producto_id === "string" && !byId.has(producto.producto_id)) {
        byId.set(producto.producto_id, producto);
      }
    }

    const selected: ProductoStorefront[] = [];
    const seen = new Set<string>();
    for (const productoId of block.productoIds) {
      if (selected.length >= max) break;
      if (typeof productoId !== "string" || seen.has(productoId)) continue;
      seen.add(productoId);
      const producto = byId.get(productoId);
      if (!producto || !isFeaturedProductAvailable(producto)) continue;
      selected.push(producto);
    }
    return selected;
  }

  return scoped.filter((producto) => isFeaturedProductAvailable(producto)).slice(0, max);
}

export function selectCategories(
  empresaId: string,
  categorias: readonly CategoriaStorefront[],
  block: Pick<CategoriesBlock, "limit"> = {},
): CategoriaStorefront[] {
  if (!Array.isArray(categorias)) return [];

  const scoped = categorias.filter((categoria) => {
    if (!categoria || typeof categoria !== "object") return false;
    if (typeof categoria.nombre !== "string" || categoria.nombre.trim().length === 0) return false;
    const categoryEmpresaId = productoValue(categoria, "empresa_id");
    return categoryEmpresaId === undefined || categoryEmpresaId === empresaId;
  });

  const limit = normalizeLimit(block?.limit);
  return limit === undefined ? scoped : scoped.slice(0, limit);
}
