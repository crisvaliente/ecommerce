import { NEUTRAL_BRAND, fallbackBrandForCompany, type BrandConfig } from "./storeBrand.ts";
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
// failure (missing/unknown host or lookup error) yields NEUTRAL_BRAND instead
// of an error page, so a broken brand can never take the storefront down. A
// brand read failure yields the code seed for that exact company if one exists
// (Raeyz), else NEUTRAL_BRAND. It never falls back to instance.config.json.
export async function resolveRequestBrand(
  request: DirectHostRequest | undefined,
  dependencies: BrandRequestDependencies,
): Promise<BrandConfig> {
  if (!request) return NEUTRAL_BRAND;

  const resolution = await resolveStorefrontTenant(request, dependencies.findByHostname);
  if (resolution.ok === false) return NEUTRAL_BRAND;

  const empresaId = resolution.tenant.empresaId;
  try {
    const brand = await dependencies.loadBrand(empresaId);
    return brand ?? fallbackBrandForCompany(empresaId);
  } catch {
    return fallbackBrandForCompany(empresaId);
  }
}
