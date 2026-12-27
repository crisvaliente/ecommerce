// src/pages/_app.tsx
import React from "react";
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
import { NEUTRAL_BRAND, loadStoreBrand, type BrandConfig } from "../lib/storeBrand";
import { createStoreDomainLookup } from "../lib/storeRequest";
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

  let brand: BrandConfig = NEUTRAL_BRAND;
  if (req) {
    // supabaseServer reads SUPABASE_SERVICE_ROLE_KEY; it is imported lazily so
    // it never reaches the client bundle.
    const { supabaseServer } = await import("../lib/supabaseServer");
    brand = await resolveRequestBrand(req, {
      findByHostname: createStoreDomainLookup(supabaseServer),
      loadBrand: (empresaId) => loadStoreBrand(supabaseServer, empresaId),
    });
  }

  return { ...appProps, brand };
};

function MyApp({ Component, pageProps, brand }: MyAppProps) {
  const router = useRouter();
  const isPanelRoute = router.pathname === "/panel" || router.pathname.startsWith("/panel/");
  const resolvedBrand = brand ?? pageProps?.brand ?? NEUTRAL_BRAND;
  const favicon = brandFaviconHref(resolvedBrand);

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
