import { FG_EMPRESA_ID } from "./storeBrand.ts";
import {
  resolveStorefrontTenant,
  type DirectHostRequest,
  type TenantDomainLookup,
} from "./storefrontTenant.ts";

// Presentation layer per company (FG V2). BrandConfig stays untouched: this
// manifest only adds the visual shell data (top bar + navigation) that a
// company opts into. Any company without an entry keeps the current storefront
// behavior exactly (resolveStorefrontPresentation -> null). No CMS, no tables,
// no migrations: the registry is a frozen code manifest keyed by the exact
// empresa_id, never by host or company name.

export type StorefrontNavEntry = {
  label: string;
  href: string;
  requiresCategories?: boolean;
};

export type StorefrontPresentation = {
  variant: "fg-v2";
  topBar: { delivery: string; location: string };
  nav: readonly StorefrontNavEntry[];
  features?: { readonly checkoutEnabled: boolean };
};

// FG V2 presentation. Copy and location come from the delivered JUMP prototype.
// Navigation only lists entries with a real functional destination (no dead
// links): "/#categorias" is the categories anchor implemented on the FG home,
// the rest are existing public routes.
export const FG_V2_PRESENTATION: StorefrontPresentation = Object.freeze({
  variant: "fg-v2",
  topBar: Object.freeze({
    delivery: "Entrega a domicilio y retiro en local",
    location: "Santos Errandonea 220, local 4",
  }),
  nav: Object.freeze([
    Object.freeze({
      label: "Categorías",
      href: "/#categorias",
      requiresCategories: true,
    }),
    Object.freeze({ label: "Todos los productos", href: "/coleccion" }),
    Object.freeze({ label: "Nosotros", href: "/nosotros" }),
    Object.freeze({ label: "Contacto", href: "/contacto" }),
    Object.freeze({ label: "Mi cuenta", href: "/mi-cuenta" }),
  ]),
  features: Object.freeze({ checkoutEnabled: false }),
});

// Frozen registry keyed by the exact lowercase empresa_id. No company without
// an explicit entry has a presentation, and host/name are never used to match.
export const STOREFRONT_PRESENTATIONS: Readonly<Record<string, StorefrontPresentation>> =
  Object.freeze({
    [FG_EMPRESA_ID]: FG_V2_PRESENTATION,
  });

export type PresentationFeatures = {
  hasCategories?: boolean;
};

// Applies page-known features to the presentation before rendering. Entries
// marked `requiresCategories` are dropped unless the current page reported
// real categories (only the home SSR reads them), so no nav link points to a
// hidden section. Nothing is mutated: the raw manifest stays reusable across
// client transitions and the same input returns the same presentation.
export function applyPresentationFeatures(
  presentation: StorefrontPresentation | null,
  features: PresentationFeatures = {},
): StorefrontPresentation | null {
  if (!presentation) return null;
  const hasCategories = features.hasCategories === true;
  const nav = presentation.nav.filter(
    (entry) => !entry.requiresCategories || hasCategories,
  );
  if (nav.length === presentation.nav.length) return presentation;
  return { ...presentation, nav };
}

export function resolveStorefrontPresentation(empresaId: string): StorefrontPresentation | null {
  if (typeof empresaId !== "string") return null;
  const key = empresaId.toLowerCase();
  return Object.prototype.hasOwnProperty.call(STOREFRONT_PRESENTATIONS, key)
    ? STOREFRONT_PRESENTATIONS[key]
    : null;
}

export type PresentationRequestDependencies = {
  findByHostname: TenantDomainLookup;
};

// Resolves the presentation for one request from its direct Host header,
// reusing the storefront tenant resolution (host -> empresa via
// empresa_dominio -> code presentation registry). Unknown host, invalid host
// or lookup failure yield null, so a company without a presentation keeps the
// default storefront and no error page is produced.
export async function resolveRequestPresentation(
  request: DirectHostRequest | undefined,
  dependencies: PresentationRequestDependencies,
): Promise<StorefrontPresentation | null> {
  if (!request) return null;

  try {
    const resolution = await resolveStorefrontTenant(request, dependencies.findByHostname);
    if (resolution.ok === false) return null;
    return resolveStorefrontPresentation(resolution.tenant.empresaId);
  } catch {
    return null;
  }
}
