import { NEUTRAL_BRAND, type BrandConfig } from "./storeBrand.ts";
import type { StorefrontPresentation } from "./storefrontPresentation.ts";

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

// Client-side presentation persistence helpers, analogous to the brand ones.
// A client transition in the pages router runs _app.getInitialProps without
// ctx.req, so the host presentation cannot be resolved there; MyApp keeps the
// last presentation resolved on the server in its own React state (per App
// instance, per request on SSR, per tab on the client). There is no
// module-level or server-shared presentation state.

// Presentation known for the current render: the SSR presentation from
// _app.getInitialProps or, on a client transition, a page's presentation.
export function incomingAppPresentation(
  serverPresentation: StorefrontPresentation | undefined,
  pagePresentation: StorefrontPresentation | undefined,
): StorefrontPresentation | undefined {
  return serverPresentation ?? pagePresentation;
}

// Presentation rendered right now. An incoming defined presentation always
// wins so hydration matches the server markup exactly; otherwise the last
// client-known presentation survives navigation. null means the company has no
// explicit presentation (current storefront behavior).
export function resolveAppPresentation(
  incomingPresentation: StorefrontPresentation | undefined,
  persistedPresentation: StorefrontPresentation | undefined,
): StorefrontPresentation | null {
  return incomingPresentation ?? persistedPresentation ?? null;
}

// Next persisted presentation: only a defined incoming presentation replaces
// the previous one, so an undefined client-transition value never clears it.
export function persistAppPresentation(
  incomingPresentation: StorefrontPresentation | undefined,
  persistedPresentation: StorefrontPresentation | undefined,
): StorefrontPresentation | undefined {
  return incomingPresentation ?? persistedPresentation;
}
