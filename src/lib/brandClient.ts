import { NEUTRAL_BRAND, type BrandConfig } from "./storeBrand.ts";

// Client-side brand persistence helpers. During a client transition in the
// pages router, _app.getInitialProps runs without ctx.req, so it cannot resolve
// the host brand. These pure helpers let MyApp keep the last brand resolved on
// the server (from _app.getInitialProps or a page's getServerSideProps) in its
// own React state. There is no module-level or server-side shared state: every
// SSR request renders an independent App instance.

// Brand known for the current render: the SSR brand from _app.getInitialProps
// or, on a client transition, the page's getServerSideProps brand.
export function incomingAppBrand(
  serverBrand: BrandConfig | undefined,
  pageBrand: BrandConfig | undefined,
): BrandConfig | undefined {
  return serverBrand ?? pageBrand;
}

// Brand rendered right now. An incoming defined brand always wins so initial
// hydration matches the server markup exactly and page transitions use fresh
// data; otherwise the last client-known brand survives navigation.
export function resolveAppBrand(
  incomingBrand: BrandConfig | undefined,
  persistedBrand: BrandConfig | undefined,
): BrandConfig {
  return incomingBrand ?? persistedBrand ?? NEUTRAL_BRAND;
}

// Next persisted brand: only a defined incoming brand replaces the previous
// one, so an undefined client-transition brand never resets it to neutral.
export function persistAppBrand(
  incomingBrand: BrandConfig | undefined,
  persistedBrand: BrandConfig | undefined,
): BrandConfig | undefined {
  return incomingBrand ?? persistedBrand;
}
