// src/pages/_app.tsx
import React, { useEffect, useState } from "react";
import App, { type AppContext, type AppProps } from "next/app";
import Head from "next/head";
import { useRouter } from "next/router";

import Header from "../components/common/Header";
import Footer from "../components/common/Footer";
import { CartProvider } from "../components/ui/CartContext";
import { AuthProvider } from "../context/AuthContext";
import PanelRouteGate from "../components/layout/PanelRouteGate";
import { BrandProvider } from "../lib/brandContext";
import { PresentationProvider } from "../lib/presentationContext";
import { resolveRequestBrand } from "../lib/brandRequest";
import {
  applyPresentationFeatures,
  resolveRequestPresentation,
  type StorefrontPresentation,
} from "../lib/storefrontPresentation";
import { brandFaviconHref, renderBrandVarsCss } from "../lib/brandUi";
import { loadStoreBrand, type BrandConfig } from "../lib/storeBrand";
import { createStoreDomainLookup } from "../lib/storeRequest";
import {
  incomingAppBrand,
  incomingAppPresentation,
  persistAppBrand,
  persistAppPresentation,
  resolveAppBrand,
  resolveAppPresentation,
} from "../lib/brandClient";
import "../styles/globals.css";

type MyAppProps = AppProps & {
  brand?: BrandConfig;
  presentation?: StorefrontPresentation | null;
};

// The brand and the company presentation are resolved per request from the
// direct Host header (host -> empresa via empresa_dominio -> empresa_marca /
// presentation registry). App.getInitialProps is the minimal mechanism that
// reaches every public page, including those without their own
// getServerSideProps (/, /checkout/resultado, /mi-cuenta, ...).
// Consequence: defining getInitialProps in _app disables Next.js Automatic
// Static Optimization, so every page is rendered on the server per request.
// That is required anyway because both depend on the request host.
MyApp.getInitialProps = async (appContext: AppContext) => {
  const appProps = await App.getInitialProps(appContext);
  const req = appContext.ctx.req;

  // Client transitions run getInitialProps without ctx.req. Do not resolve (or
  // fetch) brand/presentation there and omit both props so they cannot
  // overwrite the values MyApp keeps in client state from the last SSR render.
  if (!req || typeof window !== "undefined") return appProps;

  // The server-only branch above is compiled out of the client bundle, so
  // supabaseServer (SUPABASE_SERVICE_ROLE_KEY) is excluded from client chunks.
  const { supabaseServer } = await import("../lib/supabaseServer");
  // Both resolutions share one host -> empresa lookup. The memo lives in this
  // request's closure only (no module-level state), so each SSR request still
  // resolves its own tenant from its own Host header.
  const lookup = createStoreDomainLookup(supabaseServer);
  let tenantLookup: ReturnType<typeof lookup> | undefined;
  const findByHostname = (hostname: string) => {
    tenantLookup ??= lookup(hostname);
    return tenantLookup;
  };
  const [brand, presentation] = await Promise.all([
    resolveRequestBrand(req, {
      findByHostname,
      loadBrand: (empresaId) => loadStoreBrand(supabaseServer, empresaId),
    }),
    resolveRequestPresentation(req, { findByHostname }),
  ]);

  return { ...appProps, brand, presentation };
};

function MyApp({ Component, pageProps, brand, presentation }: MyAppProps) {
  const router = useRouter();
  const isPanelRoute = router.pathname === "/panel" || router.pathname.startsWith("/panel/");
  const incomingBrand = incomingAppBrand(brand, pageProps?.brand);
  // Persisted per App instance (per request on SSR, per tab on the client), so
  // no brand state is ever shared between server requests.
  const [persistedBrand, setPersistedBrand] = useState<BrandConfig | undefined>(incomingBrand);
  const resolvedBrand = resolveAppBrand(incomingBrand, persistedBrand);
  const incomingPresentation = incomingAppPresentation(
    presentation ?? undefined,
    pageProps?.presentation,
  );
  // Same per-instance persistence for the presentation (no server-shared
  // state): a client transition without req keeps the last SSR presentation.
  const [persistedPresentation, setPersistedPresentation] = useState<
    StorefrontPresentation | undefined
  >(incomingPresentation);
  const resolvedPresentation = resolveAppPresentation(incomingPresentation, persistedPresentation);
  // Page-driven presentation features are applied per render (never persisted),
  // so the raw presentation survives client transitions and the Categorías nav
  // entry only shows on the page that reported real categories.
  const pagePresentation = applyPresentationFeatures(resolvedPresentation, {
    hasCategories: pageProps?.hasCategories === true,
  });
  const favicon = brandFaviconHref(resolvedBrand);

  useEffect(() => {
    if (incomingBrand) {
      setPersistedBrand((previous) => persistAppBrand(incomingBrand, previous));
    }
  }, [incomingBrand]);

  useEffect(() => {
    if (incomingPresentation) {
      setPersistedPresentation((previous) => persistAppPresentation(incomingPresentation, previous));
    }
  }, [incomingPresentation]);

  return (
    <BrandProvider brand={resolvedBrand}>
      <PresentationProvider presentation={pagePresentation}>
        <Head>
          <title>{resolvedBrand.name}</title>
          {resolvedBrand.description && (
            <meta name="description" content={resolvedBrand.description} />
          )}
          {favicon && <link rel="icon" href={favicon} />}
        </Head>
        <style
          id="brand-vars"
          dangerouslySetInnerHTML={{ __html: renderBrandVarsCss(resolvedBrand) }}
        />
        <AuthProvider>
          <CartProvider>
            {isPanelRoute ? (
              // 🌑 Mundo PANEL (sin header/footer públicos)
              <main className="min-h-screen">
                <PanelRouteGate>
                  <Component {...pageProps} />
                </PanelRouteGate>
              </main>
            ) : (
              // 🌕 Mundo PÚBLICO (con header + footer)
              <>
                <Header />
                <main className="min-h-screen">
                  <Component {...pageProps} />
                </main>
                <Footer />
              </>
            )}
          </CartProvider>
        </AuthProvider>
      </PresentationProvider>
    </BrandProvider>
  );
}

export default MyApp;
