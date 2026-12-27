import { NEUTRAL_BRAND, type BrandConfig } from "./storeBrand.ts";
import {
  resolveStorefrontTenant,
  type DirectHostRequest,
  type TenantDomainLookup,
} from "./storefrontTenant.ts";

export type BrandRequestDependencies = {
  findByHostname: TenantDomainLookup;
  loadBrand: (empresaId: string) => Promise<BrandConfig>;
};

// Resolves the brand for one request from its direct Host header, reusing the
// storefront tenant resolution (host -> empresa via empresa_dominio). Any
// failure (missing/unknown host, lookup error, brand read error) yields
// NEUTRAL_BRAND instead of an error page, so a broken brand can never take the
// storefront down. It never falls back to instance.config.json.
export async function resolveRequestBrand(
  request: DirectHostRequest | undefined,
  dependencies: BrandRequestDependencies,
): Promise<BrandConfig> {
  if (!request) return NEUTRAL_BRAND;

  const resolution = await resolveStorefrontTenant(request, dependencies.findByHostname);
  if (resolution.ok === false) return NEUTRAL_BRAND;

  try {
    const brand = await dependencies.loadBrand(resolution.tenant.empresaId);
    return brand ?? NEUTRAL_BRAND;
  } catch {
    return NEUTRAL_BRAND;
  }
}
