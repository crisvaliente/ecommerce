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

const HOSTS = new Map([
  ["raeyz.test", EMPRESA_RAEYZ],
  ["fg.test", EMPRESA_FG],
]);

const ROWS = new Map([
  [EMPRESA_RAEYZ, RAEYZ_ROW],
  [EMPRESA_FG, FG_ROW],
]);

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
  brandClient: new URL("../src/lib/brandClient.ts", import.meta.url).pathname,
  brandRequest: new URL("../src/lib/brandRequest.ts", import.meta.url).pathname,
  brand: new URL("../src/lib/storeBrand.ts", import.meta.url).pathname,
  catalog: new URL("../src/lib/storefrontCatalog.ts", import.meta.url).pathname,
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

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createFakeSupabaseServer({ hosts = HOSTS, rows = ROWS, delays = {} } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      const filters = {};
      const builder = {
        select() {
          return builder;
        },
        eq(column, value) {
          filters[column] = value;
          return builder;
        },
        async maybeSingle() {
          calls.push({ table, filters: { ...filters } });
          if (table === "empresa_dominio") {
            const hostname = filters.hostname;
            if (delays[`domain:${hostname}`]) await delay(delays[`domain:${hostname}`]);
            const empresaId = hosts.get(hostname);
            return {
              data: empresaId ? { empresa_id: empresaId } : null,
              error: null,
            };
          }
          if (table === "empresa_marca") {
            const empresaId = filters.empresa_id;
            if (delays[`brand:${empresaId}`]) await delay(delays[`brand:${empresaId}`]);
            return { data: rows.get(empresaId) ?? null, error: null };
          }
          return { data: null, error: new Error(`unexpected table ${table}`) };
        },
      };
      return builder;
    },
  };
}

function createHookHarness() {
  const realReact = require("react");
  const state = { values: [], cursor: 0, effects: [] };

  const fakeReact = {
    ...realReact,
    useState(initial) {
      const index = state.cursor++;
      if (!(index in state.values)) {
        state.values[index] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        state.values[index] =
          typeof next === "function" ? next(state.values[index]) : next;
      };
      return [state.values[index], setState];
    },
    useEffect(effect) {
      state.cursor += 1;
      state.effects.push(effect);
    },
  };

  const fakeModule = {
    ...realReact,
    __esModule: true,
    default: fakeReact,
    useState: fakeReact.useState,
    useEffect: fakeReact.useEffect,
  };

  return {
    fakeModule,
    renderInstance(Component, props) {
      state.cursor = 0;
      state.effects = [];
      const element = Component(props);
      const effects = state.effects;
      state.effects = [];
      for (const effect of effects) effect();
      return element;
    },
  };
}

const router = {
  pathname: "/",
  query: {},
  isReady: true,
  push() {},
  replace() {},
};

function withLoader(options, load) {
  const { supabaseServer = createFakeSupabaseServer(), hookHarness = null } = options ?? {};
  const originalLoad = Module._load;

  Module._load = function (id, parent, isMain) {
    if (
      id === "react" &&
      hookHarness &&
      parent &&
      parent.filename === FILES.app
    ) {
      return hookHarness.fakeModule;
    }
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
      return { supabaseServer };
    }
    if (id.includes("ui/CartContext")) {
      const useCart = () => ({ itemCount: 0, empresaId: null, addItem() {} });
      const CartProvider = ({ children }) =>
        React.createElement(React.Fragment, null, children);
      return { useCart, CartProvider };
    }
    if (id.includes("context/AuthContext")) {
      const useAuth = () => ({
        sessionUser: null,
        dbUser: null,
        loading: false,
        signOut: async () => {},
      });
      const AuthProvider = ({ children }) =>
        React.createElement(React.Fragment, null, children);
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
    if (id.includes("react-icons")) {
      return new Proxy({}, { get: () => () => null });
    }
    if (id.endsWith(".css")) return {};
    return originalLoad.call(this, id, parent, isMain);
  };

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    Module._load = originalLoad;
  };

  let result;
  try {
    for (const filename of Object.values(FILES)) {
      delete require.cache[filename];
    }
    result = load();
  } catch (error) {
    restore();
    throw error;
  }

  if (result && typeof result.then === "function") {
    return result.finally(restore);
  }
  restore();
  return result;
}

function request(host) {
  return host === undefined
    ? { headers: {}, rawHeaders: [] }
    : { headers: { host }, rawHeaders: ["Host", host] };
}

function serverContext(host) {
  return {
    ctx: { req: request(host), pathname: "/" },
    Component: () => null,
  };
}

function clientContext(pathname = "/") {
  return {
    ctx: { req: undefined, pathname },
    Component: () => null,
  };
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

async function loadFixtures() {
  return withLoader({}, async () => {
    const brand = require(FILES.brand);
    return {
      raeyz: await brand.loadStoreBrand(fakeBrandClient(RAEYZ_ROW), EMPRESA_RAEYZ),
      fg: await brand.loadStoreBrand(fakeBrandClient(FG_ROW), EMPRESA_FG),
      neutral: brand.NEUTRAL_BRAND,
    };
  });
}

function assertFgMarkup(markup) {
  assert.ok(markup.includes("<title>FG Herramientas</title>"), "title must keep FG brand");
  assert.ok(markup.includes('<style id="brand-vars">:root{--color-bg:#f1f5f9;'));
  assert.ok(markup.includes('alt="Logo FG Herramientas"'));
  assert.ok(markup.includes(`empresa/${EMPRESA_FG}/marca/logo-fg.webp`));
  assert.ok(!markup.includes("<title>Tienda</title>"), "brand must not reset to neutral");
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!markup.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }
}

test("C1(a): getInitialProps resolves FG with req and omits brand on client transition", async () => {
  const fakeServer = createFakeSupabaseServer();
  await withLoader({ supabaseServer: fakeServer }, async () => {
    const MyApp = require(FILES.app).default;

    const serverResult = await MyApp.getInitialProps(serverContext("fg.test"));
    assert.equal(serverResult.brand.name, "FG Herramientas");
    assert.equal(serverResult.brand.colorPrimary, "#16a34a");
    assert.deepEqual(serverResult.pageProps, { preserved: true });
    assert.ok(!JSON.stringify(serverResult.brand).toLowerCase().includes("raeyz"));

    const callsAfterSsr = fakeServer.calls.length;
    const clientResult = await MyApp.getInitialProps(clientContext("/coleccion"));
    assert.equal(clientResult.brand, undefined);
    assert.ok(!("brand" in clientResult), "client transition must omit brand prop");
    assert.deepEqual(clientResult.pageProps, { preserved: true });
    assert.equal(
      fakeServer.calls.length,
      callsAfterSsr,
      "client transition must not read host or brand data",
    );
  });
});

test("C1(b): client navigation without req keeps the SSR FG brand in Header, title and brand-vars", async () => {
  const fakeServer = createFakeSupabaseServer();
  const hookHarness = createHookHarness();

  await withLoader({ supabaseServer: fakeServer, hookHarness }, async () => {
    const MyApp = require(FILES.app).default;
    const Page = () => React.createElement("div", { "data-page": true }, "contenido");

    const ssrProps = await MyApp.getInitialProps(serverContext("fg.test"));
    assert.equal(ssrProps.brand.name, "FG Herramientas");

    const initialMarkup = renderToStaticMarkup(
      hookHarness.renderInstance(MyApp, {
        Component: Page,
        pageProps: ssrProps.pageProps,
        brand: ssrProps.brand,
      }),
    );
    assertFgMarkup(initialMarkup);

    const clientProps = await MyApp.getInitialProps(clientContext("/nosotros"));
    assert.ok(!("brand" in clientProps));

    const navigationMarkup = renderToStaticMarkup(
      hookHarness.renderInstance(MyApp, {
        Component: Page,
        pageProps: clientProps.pageProps,
        brand: clientProps.brand,
      }),
    );
    assertFgMarkup(navigationMarkup);
  });
});

test("C1(c): hydration and full reload render each host brand independently", async () => {
  const fakeServer = createFakeSupabaseServer();
  await withLoader({ supabaseServer: fakeServer }, async () => {
    const MyApp = require(FILES.app).default;
    const Page = () => React.createElement("div", { "data-page": true }, "contenido");

    const renderForHost = async (host) => {
      const appProps = await MyApp.getInitialProps(serverContext(host));
      return renderToStaticMarkup(
        React.createElement(MyApp, {
          Component: Page,
          pageProps: appProps.pageProps,
          brand: appProps.brand,
        }),
      );
    };

    const raeyzMarkup = await renderForHost("raeyz.test");
    assert.ok(raeyzMarkup.includes("<title>Raeyz</title>"));
    assert.ok(raeyzMarkup.includes('<style id="brand-vars">:root{--color-bg:#e7e2d3;'));
    assert.ok(raeyzMarkup.includes(`empresa/${EMPRESA_RAEYZ}/marca/logo.PNG`));
    assert.ok(!raeyzMarkup.includes("FG Herramientas"));
    assert.ok(!raeyzMarkup.includes("#f1f5f9"));
    assert.ok(!raeyzMarkup.includes(`empresa/${EMPRESA_FG}`));

    const fgMarkup = await renderForHost("fg.test");
    assertFgMarkup(fgMarkup);

    // Full reload of the same host resolves the same brand deterministically.
    assert.equal(await renderForHost("fg.test"), fgMarkup);
    assert.equal(await renderForHost("raeyz.test"), raeyzMarkup);
  });
});

test("C1(d): concurrent SSR brand resolutions never mix hosts", async () => {
  const { raeyz, fg, neutral } = await loadFixtures();

  await withLoader({}, async () => {
    const { resolveRequestBrand } = require(FILES.brandRequest);
    const lookups = [];
    const brandReads = [];
    const dependencies = {
      findByHostname: async (hostname) => {
        lookups.push(hostname);
        await delay(hostname === "fg.test" ? 25 : 5);
        if (hostname === "raeyz.test") {
          return { data: { empresa_id: EMPRESA_RAEYZ }, error: null };
        }
        if (hostname === "fg.test") {
          return { data: { empresa_id: EMPRESA_FG }, error: null };
        }
        return { data: null, error: null };
      },
      loadBrand: async (empresaId) => {
        brandReads.push(empresaId);
        await delay(empresaId === EMPRESA_FG ? 15 : 25);
        if (empresaId === EMPRESA_RAEYZ) return raeyz;
        if (empresaId === EMPRESA_FG) return fg;
        return neutral;
      },
    };

    const [raeyzBrand, fgBrand] = await Promise.all([
      resolveRequestBrand(request("raeyz.test"), dependencies),
      resolveRequestBrand(request("fg.test"), dependencies),
    ]);

    assert.equal(raeyzBrand.name, "Raeyz");
    assert.equal(raeyzBrand.colorPrimary, "#e30b13");
    assert.equal(fgBrand.name, "FG Herramientas");
    assert.equal(fgBrand.colorPrimary, "#16a34a");
    assert.ok(!JSON.stringify(raeyzBrand).includes("FG Herramientas"));
    assert.ok(!JSON.stringify(raeyzBrand).includes("#16a34a"));
    assert.ok(!JSON.stringify(fgBrand).toLowerCase().includes("raeyz"));
    assert.ok(!JSON.stringify(fgBrand).includes("#e30b13"));
    assert.deepEqual([...lookups].sort(), ["fg.test", "raeyz.test"]);
    assert.deepEqual([...brandReads].sort(), [EMPRESA_RAEYZ, EMPRESA_FG].sort());
  });

  // Same guarantee through the _app.getInitialProps path with interleaved
  // async brand reads from a shared fake client.
  const interleavedServer = createFakeSupabaseServer({
    delays: {
      [`brand:${EMPRESA_RAEYZ}`]: 30,
      [`brand:${EMPRESA_FG}`]: 10,
      "domain:raeyz.test": 5,
      "domain:fg.test": 20,
    },
  });
  await withLoader({ supabaseServer: interleavedServer }, async () => {
    const MyApp = require(FILES.app).default;
    const [raeyzProps, fgProps] = await Promise.all([
      MyApp.getInitialProps(serverContext("raeyz.test")),
      MyApp.getInitialProps(serverContext("fg.test")),
    ]);
    assert.equal(raeyzProps.brand.name, "Raeyz");
    assert.equal(fgProps.brand.name, "FG Herramientas");
    assert.ok(!JSON.stringify(raeyzProps.brand).includes("FG Herramientas"));
    assert.ok(!JSON.stringify(fgProps.brand).toLowerCase().includes("raeyz"));
  });
});

test("C1(e): /coleccion with pageProps.brand keeps its brand on client transition", async () => {
  const { fg } = await loadFixtures();
  const fakeServer = createFakeSupabaseServer();
  const hookHarness = createHookHarness();

  await withLoader({ supabaseServer: fakeServer, hookHarness }, async () => {
    const MyApp = require(FILES.app).default;
    const ColeccionPage = require(FILES.coleccion).default;
    const Page = () => React.createElement("div", { "data-page": true }, "contenido");

    const ssrProps = await MyApp.getInitialProps(serverContext("fg.test"));
    const ssrMarkup = renderToStaticMarkup(
      hookHarness.renderInstance(MyApp, {
        Component: Page,
        pageProps: ssrProps.pageProps,
        brand: ssrProps.brand,
      }),
    );
    assertFgMarkup(ssrMarkup);

    const clientProps = await MyApp.getInitialProps(
      clientContext("/coleccion"),
    );
    assert.ok(!("brand" in clientProps));

    const coleccionProps = {
      ...clientProps.pageProps,
      empresaId: EMPRESA_FG,
      productos: [],
      brand: fg,
      error: null,
    };
    const coleccionMarkup = renderToStaticMarkup(
      hookHarness.renderInstance(MyApp, {
        Component: ColeccionPage,
        pageProps: coleccionProps,
        brand: clientProps.brand,
      }),
    );
    assertFgMarkup(coleccionMarkup);
    assert.ok(coleccionMarkup.includes("FG Herramientas"));
    assert.ok(coleccionMarkup.includes("Estamos preparando la coleccion"));

    // The next client transition without pageProps.brand still keeps FG.
    const nextProps = await MyApp.getInitialProps(clientContext("/nosotros"));
    const nextMarkup = renderToStaticMarkup(
      hookHarness.renderInstance(MyApp, {
        Component: Page,
        pageProps: nextProps.pageProps,
        brand: nextProps.brand,
      }),
    );
    assertFgMarkup(nextMarkup);
  });
});

test("C1: panel route keeps rendering without public Header/Footer", async () => {
  const fakeServer = createFakeSupabaseServer();
  const hookHarness = createHookHarness();
  const originalPathname = router.pathname;
  router.pathname = "/panel/productos";

  try {
    await withLoader({ supabaseServer: fakeServer, hookHarness }, async () => {
      const MyApp = require(FILES.app).default;
      const Page = () => React.createElement("div", { "data-panel-page": true }, "panel");
      const ssrProps = await MyApp.getInitialProps(serverContext("fg.test"));

      const markup = renderToStaticMarkup(
        hookHarness.renderInstance(MyApp, {
          Component: Page,
          pageProps: ssrProps.pageProps,
          brand: ssrProps.brand,
        }),
      );

      assert.ok(markup.includes("data-panel-page"));
      assert.ok(!markup.includes("<header"), "panel route must not render public Header");
      assert.ok(!markup.includes("<footer"), "panel route must not render public Footer");
      assert.ok(markup.includes("<title>FG Herramientas</title>"));
      assert.ok(markup.includes('<style id="brand-vars">:root{--color-bg:#f1f5f9;'));
    });
  } finally {
    router.pathname = originalPathname;
  }
});
