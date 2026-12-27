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
import { resolveRequestBrand } from "../lib/brandRequest";
import { brandFaviconHref, renderBrandVarsCss } from "../lib/brandUi";
import { loadStoreBrand, type BrandConfig } from "../lib/storeBrand";
import { createStoreDomainLookup } from "../lib/storeRequest";
import {
  incomingAppBrand,
  persistAppBrand,
  resolveAppBrand,
} from "../lib/brandClient";
import "../styles/globals.css";

type MyAppProps = AppProps & { brand?: BrandConfig };

// The brand is resolved per request from the direct Host header (host ->
// empresa via empresa_dominio -> empresa_marca). App.getInitialProps is the
// minimal mechanism that reaches every public page, including those without
// their own getServerSideProps (/, /checkout/resultado, /mi-cuenta, ...).
// Consequence: defining getInitialProps in _app disables Next.js Automatic
// Static Optimization, so every page is rendered on the server per request.
// That is required anyway because the brand depends on the request host.
MyApp.getInitialProps = async (appContext: AppContext) => {
  const appProps = await App.getInitialProps(appContext);
  const req = appContext.ctx.req;

  // Client transitions run getInitialProps without ctx.req. Do not resolve (or
  // fetch) a brand there and omit the brand prop so it cannot overwrite the
  // real brand that MyApp keeps in client state from the last SSR render.
  if (!req || typeof window !== "undefined") return appProps;

  // The server-only branch above is compiled out of the client bundle, so
  // supabaseServer (SUPABASE_SERVICE_ROLE_KEY) is excluded from client chunks.
  const { supabaseServer } = await import("../lib/supabaseServer");
  const brand = await resolveRequestBrand(req, {
    findByHostname: createStoreDomainLookup(supabaseServer),
    loadBrand: (empresaId) => loadStoreBrand(supabaseServer, empresaId),
  });

  return { ...appProps, brand };
};

function MyApp({ Component, pageProps, brand }: MyAppProps) {
  const router = useRouter();
  const isPanelRoute = router.pathname === "/panel" || router.pathname.startsWith("/panel/");
  const incomingBrand = incomingAppBrand(brand, pageProps?.brand);
  // Persisted per App instance (per request on SSR, per tab on the client), so
  // no brand state is ever shared between server requests.
  const [persistedBrand, setPersistedBrand] = useState<BrandConfig | undefined>(incomingBrand);
  const resolvedBrand = resolveAppBrand(incomingBrand, persistedBrand);
  const favicon = brandFaviconHref(resolvedBrand);

  useEffect(() => {
    if (incomingBrand) {
      setPersistedBrand((previous) => persistAppBrand(incomingBrand, previous));
    }
  }, [incomingBrand]);

  return (
    <BrandProvider brand={resolvedBrand}>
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
    </BrandProvider>
  );
}

export default MyApp;
