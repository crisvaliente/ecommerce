import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const SUPABASE_URL = "https://brand-test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy-service-role-key";

const BRAND_UI_BUCKET = "marca-archivos";
const EMPRESA_RAEYZ = "11111111-1111-4111-8111-111111111111";
const EMPRESA_FG = "22222222-2222-4222-8222-222222222222";

const RAEYZ_ROW = {
  nombre: "Raeyz",
  descripcion: "Raeyz ecommerce storefront",
  logo_path: `empresa/${EMPRESA_RAEYZ}/marca/logo.PNG`,
  hero_path: `empresa/${EMPRESA_RAEYZ}/marca/obra.png`,
  favicon_path: `empresa/${EMPRESA_RAEYZ}/marca/favicon.ico`,
  color_bg: "#e7e2d3",
  color_surface: "#f8f5ec",
  color_dark: "#0d0d0e",
  color_text: "#0d0d0e",
  color_text_inverse: "#fcfaf4",
  color_primary: "#e30b13",
  color_border: null,
  color_muted: null,
  font_title: "Raleway",
  font_body: "Inter",
  version: 2,
};

const FG_ROW = {
  nombre: "FG Herramientas",
  descripcion: "Herramientas para profesionales",
  logo_path: `empresa/${EMPRESA_FG}/marca/logo-fg.webp`,
  hero_path: `empresa/${EMPRESA_FG}/marca/hero-fg.webp`,
  favicon_path: `empresa/${EMPRESA_FG}/marca/favicon-fg.ico`,
  color_bg: "#f1f5f9",
  color_surface: "#ffffff",
  color_dark: "#0f172a",
  color_text: "#0f172a",
  color_text_inverse: "#f8fafc",
  color_primary: "#16a34a",
  color_border: "#cbd5e1",
  color_muted: "#475569",
  font_title: "Inter",
  font_body: "Inter",
  version: 4,
};

const RAEYZ_FORBIDDEN = ["Raeyz", "#e30b13", "/images/logo.PNG", "obra.png"];

const FILES = {
  app: new URL("../src/pages/_app.tsx", import.meta.url).pathname,
  header: new URL("../src/components/common/Header.tsx", import.meta.url).pathname,
  footer: new URL("../src/components/common/Footer.tsx", import.meta.url).pathname,
  rayz: new URL("../src/components/ui/RayzSection.tsx", import.meta.url).pathname,
  productCard: new URL("../src/components/ui/ProductCard.tsx", import.meta.url).pathname,
  coleccion: new URL("../src/pages/coleccion/index.tsx", import.meta.url).pathname,
  brandUi: new URL("../src/lib/brandUi.ts", import.meta.url).pathname,
  brandContext: new URL("../src/lib/brandContext.tsx", import.meta.url).pathname,
  brandRequest: new URL("../src/lib/brandRequest.ts", import.meta.url).pathname,
  brand: new URL("../src/lib/storeBrand.ts", import.meta.url).pathname,
  catalog: new URL("../src/lib/storefrontCatalog.ts", import.meta.url).pathname,
  globalsCss: new URL("../src/styles/globals.css", import.meta.url).pathname,
};

function loadTsSource(module, filename) {
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;
  module._compile(compiled, filename);
}

Module._extensions[".ts"] = loadTsSource;
Module._extensions[".tsx"] = loadTsSource;

const router = {
  pathname: "/",
  query: {},
  isReady: true,
  push() {},
  replace() {},
};

function withLoader(load) {
  const originalLoad = Module._load;

  Module._load = function (id, parent, isMain) {
    if (id === "next/link") {
      return function Link({ href, children, ...props }) {
        return React.createElement("a", { href, ...props }, children);
      };
    }
    if (id === "next/image") {
      return function Image({ src, alt, ...props }) {
        return React.createElement("img", { src, alt, ...props });
      };
    }
    if (id === "next/head") {
      return function Head({ children }) {
        return React.createElement(React.Fragment, null, children);
      };
    }
    if (id === "next/router") {
      return { useRouter: () => router };
    }
    if (id === "next/app") {
      const App = {
        getInitialProps: async () => ({ pageProps: { preserved: true } }),
      };
      return { __esModule: true, default: App };
    }
    if (id === "next/document") {
      class Document {
        static async getInitialProps() {
          return { html: "", head: [] };
        }
        render() {
          return null;
        }
      }
      return {
        __esModule: true,
        default: Document,
        Html: "html",
        Head: "head",
        Main: "main",
        NextScript: "script",
      };
    }
    if (id.includes("lib/supabaseServer")) {
      return {
        supabaseServer: {
          from() {
            throw new Error("database must not be reached from brand UI tests");
          },
          storage: {
            from() {
              throw new Error("storage must not be reached from brand UI tests");
            },
          },
        },
      };
    }
    if (id.includes("ui/CartContext")) {
      const useCart = () => ({ itemCount: 0, empresaId: null, addItem() {} });
      const CartProvider = ({ children }) => React.createElement(React.Fragment, null, children);
      return { useCart, CartProvider };
    }
    if (id.includes("context/AuthContext")) {
      const useAuth = () => ({
        sessionUser: null,
        dbUser: null,
        loading: false,
        signOut: async () => {},
      });
      const AuthProvider = ({ children }) => React.createElement(React.Fragment, null, children);
      return { useAuth, AuthProvider };
    }
    if (id.includes("layout/PanelRouteGate")) {
      return function PanelRouteGate({ children }) {
        return React.createElement(React.Fragment, null, children);
      };
    }
    if (id.includes("ui/NavLink")) {
      return function NavLink({ href, children }) {
        return React.createElement("a", { href }, children);
      };
    }
    if (id.includes("common/SearchBar")) {
      return function SearchBar() {
        return React.createElement("input", { "data-search": true });
      };
    }
    if (id.includes("ui/CartButton")) {
      return function CartButton() {
        return React.createElement("button", { "data-cart": true }, "Carrito");
      };
    }
    if (id.includes("common/LoginMenu")) {
      return function LoginMenu() {
        return React.createElement("a", { href: "/auth/login" }, "Ingresar");
      };
    }
    if (id.includes("lib/formatters")) {
      return { formatCurrency: (value) => `$ ${value}` };
    }
    if (id.includes("ui/Button")) {
      return function Button({ children, as, ...props }) {
        return React.createElement(as ?? "button", props, children);
      };
    }
    if (id.includes("ui/Card")) {
      return function Card({ children, className = "", ...props }) {
        return React.createElement("div", { className, ...props }, children);
      };
    }
    if (id.endsWith(".css")) return {};
    return originalLoad.call(this, id, parent, isMain);
  };

  try {
    for (const filename of Object.values(FILES)) {
      if (filename.endsWith(".css")) continue;
      delete require.cache[filename];
    }
    return load();
  } finally {
    Module._load = originalLoad;
  }
}

function fakeBrandClient(row) {
  return {
    from() {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        async maybeSingle() {
          return { data: row, error: null };
        },
      };
    },
  };
}

function loadBrandModules() {
  return {
    brand: require(FILES.brand),
    brandUi: require(FILES.brandUi),
    brandRequest: require(FILES.brandRequest),
    catalog: require(FILES.catalog),
  };
}

async function fixtures() {
  return withLoader(async () => {
    const { brand } = loadBrandModules();
    return {
      raeyz: await brand.loadStoreBrand(fakeBrandClient(RAEYZ_ROW), EMPRESA_RAEYZ),
      fg: await brand.loadStoreBrand(fakeBrandClient(FG_ROW), EMPRESA_FG),
      neutral: brand.NEUTRAL_BRAND,
    };
  });
}

function renderWithBrand(componentFile, props, brandConfig, providerNeeded = true) {
  return withLoader(() => {
    const { brandUi } = loadBrandModules();
    const { BrandProvider } = require(FILES.brandContext);
    const Component = require(componentFile).default;
    const tree = React.createElement(Component, props);
    const wrapped = providerNeeded
      ? React.createElement(BrandProvider, { brand: brandConfig }, tree)
      : tree;
    return { markup: renderToStaticMarkup(wrapped), brandUi };
  });
}

test("R2: brand CSS variables are server-renderable, deterministic and neutral by default", async () => {
  const { raeyz, fg, neutral } = await fixtures();

  withLoader(() => {
    const { brandUi } = loadBrandModules();

    const expectedRaeyzCss =
      ":root{" +
      "--color-bg:#e7e2d3;" +
      "--color-surface:#f8f5ec;" +
      "--color-dark:#0d0d0e;" +
      "--color-text:#0d0d0e;" +
      "--color-text-inverse:#fcfaf4;" +
      "--color-primary:#e30b13;" +
      "--color-border:rgba(13, 13, 14, 0.18);" +
      "--color-muted:rgba(13, 13, 14, 0.68);" +
      "--color-on-primary:#fcfaf4;" +
      "--color-accent-text:#e30b13;" +
      '--font-title:"Raleway", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;' +
      '--font-body:"Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;' +
      "}";

    const first = brandUi.renderBrandVarsCss(raeyz);
    const second = brandUi.renderBrandVarsCss(raeyz);
    assert.equal(first, expectedRaeyzCss);
    assert.equal(first, second, "same brand must emit identical bytes");

    const neutralCss = brandUi.renderBrandVarsCss(neutral);
    assert.equal(neutralCss, brandUi.renderBrandVarsCss(neutral));
    assert.ok(!neutralCss.toLowerCase().includes("raeyz"));
    assert.ok(!neutralCss.includes("#e30b13"));
    assert.ok(!neutralCss.includes("#e7e2d3"));
    assert.ok(!neutralCss.includes("Raleway"));
    assert.ok(neutralCss.startsWith(":root{--color-bg:#f8fafc;--color-surface:#ffffff;"));

    // Explicit border/muted from the row are used; invalid hex falls back to neutral.
    const fgCss = brandUi.renderBrandVarsCss(fg);
    assert.ok(fgCss.includes("--color-primary:#16a34a;"));
    assert.ok(fgCss.includes("--color-border:#cbd5e1;"));
    assert.ok(fgCss.includes("--color-muted:#475569;"));
    assert.ok(!fgCss.toLowerCase().includes("raeyz"));
    assert.ok(!fgCss.includes("#e30b13"));

    const unsafe = brandUi.renderBrandVarsCss({
      ...neutral,
      colorPrimary: "url(https://evil.test)",
      colorText: "#0d0d0e",
      colorBorder: null,
      colorMuted: null,
    });
    assert.ok(unsafe.includes("--color-primary:#334155;"));
    assert.ok(unsafe.includes("--color-border:rgba(13, 13, 14, 0.18);"));
    assert.ok(unsafe.includes("--color-muted:rgba(13, 13, 14, 0.68);"));
  });

  // globals.css keeps Tailwind's var wiring but its :root defaults are neutral.
  const globals = fs.readFileSync(FILES.globalsCss, "utf8");
  assert.match(globals, /--color-bg:\s*#f8fafc/);
  assert.match(globals, /--color-primary:\s*#334155/);
  assert.ok(!globals.toLowerCase().includes("#e30b13"));
  assert.ok(!globals.toLowerCase().includes("#e7e2d3"));
});

test("R2/R3: _app SSR injects brand-vars, title, description and favicon from the host brand", async () => {
  const { raeyz, fg, neutral } = await fixtures();

  function renderApp(brandConfig) {
    return withLoader(() => {
      const MyApp = require(FILES.app).default;
      const Page = () => React.createElement("div", { "data-page": true }, "contenido");
      return renderToStaticMarkup(
        React.createElement(MyApp, {
          Component: Page,
          pageProps: {},
          brand: brandConfig,
        }),
      );
    });
  }

  const raeyzMarkup = renderApp(raeyz);
  assert.ok(raeyzMarkup.includes('<style id="brand-vars">:root{--color-bg:#e7e2d3;'));
  assert.ok(raeyzMarkup.includes("<title>Raeyz</title>"));
  assert.ok(raeyzMarkup.includes('<meta name="description" content="Raeyz ecommerce storefront"/>'));
  assert.ok(
    raeyzMarkup.includes(
      `href="${SUPABASE_URL}/storage/v1/object/public/${BRAND_UI_BUCKET}/empresa/${EMPRESA_RAEYZ}/marca/favicon.ico"`,
    ),
  );
  assert.equal(raeyzMarkup, renderApp(raeyz), "SSR markup must be deterministic");
  assert.ok(!raeyzMarkup.includes("/images/favicon.ico"));

  const fgMarkup = renderApp(fg);
  assert.ok(fgMarkup.includes('<style id="brand-vars">:root{--color-bg:#f1f5f9;'));
  assert.ok(fgMarkup.includes("<title>FG Herramientas</title>"));
  assert.ok(fgMarkup.includes('content="Herramientas para profesionales"'));
  assert.ok(fgMarkup.includes(`empresa/${EMPRESA_FG}/marca/favicon-fg.ico`));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!fgMarkup.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }

  const neutralMarkup = renderApp(neutral);
  assert.ok(neutralMarkup.includes("<title>Tienda</title>"));
  assert.ok(!neutralMarkup.includes('rel="icon"'));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!neutralMarkup.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }
});

test("R1: _app.getInitialProps degrades to NEUTRAL_BRAND without a host and keeps pageProps", async () => {
  await withLoader(async () => {
    const MyApp = require(FILES.app).default;
    const result = await MyApp.getInitialProps({
      ctx: { req: { headers: {}, rawHeaders: [] }, pathname: "/mi-cuenta" },
      Component: () => null,
    });
    assert.equal(result.brand.name, "Tienda");
    assert.ok(!JSON.stringify(result.brand).toLowerCase().includes("raeyz"));
    assert.deepEqual(result.pageProps, { preserved: true });
  });
});

test("R4: Header and Footer use the host brand logo and name, never Raeyz assets", async () => {
  const { raeyz, fg, neutral } = await fixtures();

  const raeyzHeader = renderWithBrand(FILES.header, {}, raeyz).markup;
  assert.ok(raeyzHeader.includes("alt=\"Logo Raeyz\""));
  assert.ok(raeyzHeader.includes(`empresa/${EMPRESA_RAEYZ}/marca/logo.PNG`));
  assert.ok(!raeyzHeader.includes("/images/logo.PNG"));

  const fgHeader = renderWithBrand(FILES.header, {}, fg).markup;
  assert.ok(fgHeader.includes("alt=\"Logo FG Herramientas\""));
  assert.ok(fgHeader.includes(`empresa/${EMPRESA_FG}/marca/logo-fg.webp`));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!fgHeader.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }

  const neutralHeader = renderWithBrand(FILES.header, {}, neutral).markup;
  assert.ok(neutralHeader.includes("Tienda"));
  assert.ok(!neutralHeader.includes("<img"), "neutral brand has no logo asset");
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!neutralHeader.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }

  const raeyzFooter = renderWithBrand(FILES.footer, {}, raeyz).markup;
  assert.ok(raeyzFooter.includes("Raeyz"));
  assert.ok(raeyzFooter.includes("Raeyz ecommerce storefront"));
  assert.ok(raeyzFooter.includes(`empresa/${EMPRESA_RAEYZ}/marca/logo.PNG`));

  const fgFooter = renderWithBrand(FILES.footer, {}, fg).markup;
  assert.ok(fgFooter.includes("FG Herramientas"));
  assert.ok(fgFooter.includes("Herramientas para profesionales"));
  assert.ok(fgFooter.includes(`empresa/${EMPRESA_FG}/marca/logo-fg.webp`));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!fgFooter.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }

  const neutralFooter = renderWithBrand(FILES.footer, {}, neutral).markup;
  assert.ok(neutralFooter.includes("Tienda"));
  assert.ok(!neutralFooter.includes("<img"));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!neutralFooter.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }
});

test("R5: RayzSection and ProductCard consume the host brand instead of instance config", async () => {
  const { raeyz, fg, neutral } = await fixtures();

  const raeyzHero = renderWithBrand(FILES.rayz, {}, raeyz).markup;
  assert.ok(raeyzHero.includes("Bienvenidx a Raeyz"));
  assert.ok(raeyzHero.includes(`empresa/${EMPRESA_RAEYZ}/marca/obra.png`));

  const fgHero = renderWithBrand(FILES.rayz, {}, fg).markup;
  assert.ok(fgHero.includes("Bienvenidx a FG Herramientas"));
  assert.ok(fgHero.includes("Herramientas para profesionales"));
  assert.ok(fgHero.includes(`empresa/${EMPRESA_FG}/marca/hero-fg.webp`));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!fgHero.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }

  const neutralHero = renderWithBrand(FILES.rayz, {}, neutral).markup;
  assert.ok(neutralHero.includes("Bienvenidx a Tienda"));
  assert.ok(!neutralHero.includes("<img"));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!neutralHero.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }

  const neutralCard = renderWithBrand(
    FILES.productCard,
    {
      nombre: "Martillo",
      descripcion: "Acero forjado",
      precio: 100,
      stockLabel: "3 unidades disponibles",
      disponible: true,
      canBuy: true,
      imageUrl: null,
      action: { label: "Agregar al carrito", onClick() {} },
    },
    fg,
  ).markup;
  assert.ok(neutralCard.includes("FG Herramientas"));
  assert.ok(neutralCard.includes("bg-background"));
  assert.ok(neutralCard.includes("rz-brand-glow"));
  assert.ok(!neutralCard.includes("#e7e2d3"));
  assert.ok(!neutralCard.includes("#e30b13"));
  assert.ok(!neutralCard.includes("#f5f1e8"));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!neutralCard.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }
});

test("R5: coleccion page renders the brand from its SSR props", async () => {
  const { fg } = await fixtures();

  const markup = renderWithBrand(
    FILES.coleccion,
    {
      empresaId: EMPRESA_FG,
      brand: fg,
      error: null,
      productos: [
        {
          producto_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          nombre: "Taladro",
          descripcion: "Inalambrico",
          precio: 2500,
          stock_efectivo: 4,
          usa_variantes: false,
          variantes: [],
          imagen_url: null,
        },
      ],
    },
    fg,
  ).markup;

  assert.ok(markup.includes("FG Herramientas"));
  assert.ok(markup.includes("Taladro"));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!markup.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }
});

test("R1: SSR props bind distinct brands per host, neutral without row, 404 without brand read", async () => {
  const { raeyz, fg, neutral } = await fixtures();

  await withLoader(async () => {
    const { catalog } = loadBrandModules();

    const hosts = new Map([
      ["raeyz.test", EMPRESA_RAEYZ],
      ["fg.test", EMPRESA_FG],
      ["sin-marca.test", "33333333-3333-4333-8333-333333333333"],
    ]);
    const brandCalls = [];

    const deps = {
      findByHostname: async (hostname) => {
        const empresaId = hosts.get(hostname);
        return { data: empresaId ? { empresa_id: empresaId } : null, error: null };
      },
      loadCatalog: async () => [],
      loadBrand: async (empresaId) => {
        brandCalls.push(empresaId);
        if (empresaId === EMPRESA_RAEYZ) return raeyz;
        if (empresaId === EMPRESA_FG) return fg;
        return neutral;
      },
      logLookupFailure: () => assert.fail("known hosts must not log lookup failure"),
    };

    const request = (host) => ({
      headers: host ? { host } : {},
      rawHeaders: host ? ["Host", host] : [],
    });
    const res = () => ({ statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; } });
    const context = (host) => ({ req: request(host), res: res(), query: {} });

    const raeyzPage = await catalog.resolveStorefrontServerSideProps(context("raeyz.test"), deps);
    const fgPage = await catalog.resolveStorefrontServerSideProps(context("fg.test"), deps);
    assert.equal(raeyzPage.props.brand.name, "Raeyz");
    assert.equal(raeyzPage.props.brand.colorPrimary, "#e30b13");
    assert.equal(fgPage.props.brand.name, "FG Herramientas");
    assert.equal(fgPage.props.brand.colorPrimary, "#16a34a");
    assert.notDeepEqual(raeyzPage.props.brand, fgPage.props.brand);
    assert.ok(!JSON.stringify(fgPage.props.brand).toLowerCase().includes("raeyz"));

    const unroutedPage = await catalog.resolveStorefrontServerSideProps(context("sin-marca.test"), deps);
    assert.equal(unroutedPage.props.brand.name, "Tienda");

    brandCalls.length = 0;
    const unknownPage = await catalog.resolveStorefrontServerSideProps(context("unknown.test"), deps);
    assert.deepEqual(unknownPage, { notFound: true });
    assert.deepEqual(brandCalls, [], "unknown host must 404 before any brand read");

    const brandFailure = await catalog.resolveStorefrontServerSideProps(context("fg.test"), {
      ...deps,
      loadBrand: async () => {
        throw new Error("brand read failed");
      },
    });
    assert.equal(brandFailure.props.brand.name, "Tienda");
    assert.equal(brandFailure.props.error, null, "brand failure is not a 503");

    const catalogFailure = await catalog.resolveStorefrontServerSideProps(context("fg.test"), {
      ...deps,
      loadCatalog: async () => {
        throw new Error("catalog read failed");
      },
    });
    assert.equal(catalogFailure.props.error, "product_read_failed");
    assert.equal(catalogFailure.props.brand.name, "FG Herramientas");

    const lookupFailureRes = res();
    const lookupFailure = await catalog.resolveStorefrontServerSideProps(
      { req: request("fg.test"), res: lookupFailureRes, query: {} },
      {
        ...deps,
        findByHostname: async () => ({ data: null, error: new Error("db down") }),
        logLookupFailure: () => {},
      },
    );
    assert.equal(lookupFailureRes.statusCode, 503);
    assert.equal(lookupFailure.props.brand.name, "Tienda");
  });
});

test("R1/R6: resolveRequestBrand maps host to company brand and fails closed to neutral", async () => {
  const { raeyz, fg, neutral } = await fixtures();

  await withLoader(async () => {
    const { brandRequest } = loadBrandModules();
    const brandCalls = [];
    const lookups = [];

    const deps = {
      findByHostname: async (hostname) => {
        lookups.push(hostname);
        if (hostname === "raeyz.test") return { data: { empresa_id: EMPRESA_RAEYZ }, error: null };
        if (hostname === "fg.test") return { data: { empresa_id: EMPRESA_FG }, error: null };
        return { data: null, error: null };
      },
      loadBrand: async (empresaId) => {
        brandCalls.push(empresaId);
        if (empresaId === EMPRESA_RAEYZ) return raeyz;
        if (empresaId === EMPRESA_FG) return fg;
        return neutral;
      },
    };
    const request = (host, rawHost = host) => ({
      headers: { host },
      rawHeaders: ["Host", rawHost],
    });

    assert.equal((await brandRequest.resolveRequestBrand(request("raeyz.test"), deps)).name, "Raeyz");
    assert.equal((await brandRequest.resolveRequestBrand(request("fg.test"), deps)).name, "FG Herramientas");
    assert.deepEqual(brandCalls, [EMPRESA_RAEYZ, EMPRESA_FG]);
    assert.deepEqual(lookups, ["raeyz.test", "fg.test"]);

    brandCalls.length = 0;
    const unknown = await brandRequest.resolveRequestBrand(request("unknown.test"), deps);
    assert.equal(unknown.name, "Tienda");
    assert.deepEqual(brandCalls, [], "unknown host never reads a brand row");

    assert.equal((await brandRequest.resolveRequestBrand(undefined, deps)).name, "Tienda");
    assert.equal(
      (await brandRequest.resolveRequestBrand(
        { headers: { host: "a.test" }, rawHeaders: ["Host", "a.test", "Host", "a.test"] },
        deps,
      )).name,
      "Tienda",
    );

    const failing = await brandRequest.resolveRequestBrand(request("fg.test"), {
      ...deps,
      loadBrand: async () => {
        throw new Error("read failed");
      },
    });
    assert.equal(failing.name, "Tienda");
  });
});

test("R6: NEUTRAL_BRAND never carries Raeyz name, colors or asset paths", async () => {
  const { neutral } = await fixtures();
  const serialized = JSON.stringify(neutral);
  assert.ok(!serialized.toLowerCase().includes("raeyz"));
  assert.ok(!serialized.includes("#e30b13"));
  assert.ok(!serialized.includes("/images/logo.PNG"));
  assert.ok(!serialized.includes("obra.png"));
  assert.equal(neutral.logoPath, null);
  assert.equal(neutral.heroPath, null);
  assert.equal(neutral.faviconPath, null);
});
