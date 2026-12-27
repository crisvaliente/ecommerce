import { resolveStorefrontPresentation } from "./storefrontPresentation.ts";

// Environment override that re-enables checkout without a redeploy when the
// presentation disables it (private pre-delivery catalog in FG).
export const STOREFRONT_FG_CHECKOUT_ENABLED_ENV = "STOREFRONT_FG_CHECKOUT_ENABLED";

export function isStorefrontCheckoutEnabled(
  empresaId: string,
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): boolean {
  const presentation = resolveStorefrontPresentation(empresaId);

  if (presentation?.features?.checkoutEnabled !== false) {
    return true;
  }

  return env[STOREFRONT_FG_CHECKOUT_ENABLED_ENV] === "1";
}
