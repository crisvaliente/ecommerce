import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const SUPABASE_URL = "https://presentation-test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy-service-role-key";

const EMPRESA_FG = "34f72f79-8a9c-44a9-aa4f-a881a354f3a2";
const EMPRESA_RAEYZ = "669feff4-52e4-4d84-9728-1336d6eb3fed";
const EMPRESA_OTHER = "11111111-1111-4111-8111-111111111111";

const EXPECTED_FG_PRESENTATION = {
  variant: "fg-v2",
  topBar: {
    delivery: "Entrega a domicilio y retiro en local",
    location: "Santos Errandonea 220, local 4",
  },
  nav: [
    { label: "Categorías", href: "/#categorias", requiresCategories: true },
    { label: "Todos los productos", href: "/coleccion" },
    { label: "Nosotros", href: "/nosotros" },
    { label: "Contacto", href: "/contacto" },
    { label: "Mi cuenta", href: "/mi-cuenta" },
  ],
  features: { checkoutEnabled: false },
};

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
  ["fg.localhost", EMPRESA_FG],
  ["raeyz.tiendaro.com", EMPRESA_RAEYZ],
  ["other.test", EMPRESA_OTHER],
]);

const ROWS = new Map([
  [EMPRESA_RAEYZ, RAEYZ_ROW],
  [EMPRESA_FG, FG_ROW],
]);

const FILES = {
  app: new URL("../src/pages/_app.tsx", import.meta.url).pathname,
  presentation: new URL("../src/lib/storefrontPresentation.ts", import.meta.url).pathname,
  presentationContext: new URL("../src/lib/presentationContext.tsx", import.meta.url).pathname,
  brandClient: new URL("../src/lib/brandClient.ts", import.meta.url).pathname,
  brand: new URL("../src/lib/storeBrand.ts", import.meta.url).pathname,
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

function fakeLookupDependencies({ hosts = HOSTS, delays = {}, failOn = [] } = {}) {
  const lookups = [];
  return {
    lookups,
    dependencies: {
      findByHostname: async (hostname) => {
        lookups.push(hostname);
        if (delays[hostname]) await delay(delays[hostname]);
        if (failOn.includes(hostname)) {
          throw new Error(`lookup failed for ${hostname}`);
        }
        const empresaId = hosts.get(hostname);
        return { data: empresaId ? { empresa_id: empresaId } : null, error: null };
      },
    },
  };
}

function isInternalHref(href) {
  return (
    typeof href === "string" &&
    href.startsWith("/") &&
    !href.startsWith("//") &&
    !/[\s\\\x00-\x1f\x7f]/.test(href)
  );
}

function assertFgPresentation(presentation) {
  assert.deepEqual(presentation, EXPECTED_FG_PRESENTATION);
  assert.equal(presentation.variant, "fg-v2");
  assert.equal(presentation.topBar.delivery, "Entrega a domicilio y retiro en local");
  assert.equal(presentation.topBar.location, "Santos Errandonea 220, local 4");
  assert.equal(presentation.nav.length, 5);
  const categoriasEntry = presentation.nav.find((entry) => entry.label === "Categorías");
  assert.equal(categoriasEntry.requiresCategories, true);
  for (const entry of presentation.nav) {
    assert.ok(isInternalHref(entry.href), `href must be internal: ${entry.href}`);
  }
}

function createProbePage(usePresentation) {
  return function ProbePage() {
    const presentation = usePresentation();
    return React.createElement(
      "div",
      {
        "data-page": true,
        "data-variant": presentation ? presentation.variant : "none",
        "data-delivery": presentation ? presentation.topBar.delivery : "",
        "data-location": presentation ? presentation.topBar.location : "",
        "data-nav": presentation
          ? presentation.nav.map((entry) => `${entry.label}=>${entry.href}`).join("|")
          : "",
      },
      "contenido",
    );
  };
}

test("P1: registry resolves the exact FG presentation by UUID only", async () => {
  await withLoader({}, () => {
    const presentation = require(FILES.presentation);

    const fg = presentation.resolveStorefrontPresentation(EMPRESA_FG);
    assertFgPresentation(fg);
    assert.equal(
      presentation.resolveStorefrontPresentation(EMPRESA_FG.toUpperCase()),
      fg,
      "UUID lookup is case-insensitive like the brand seeds",
    );

    // Registry and nested data are frozen (no runtime mutation of the contract).
    assert.ok(Object.isFrozen(presentation.STOREFRONT_PRESENTATIONS));
    assert.ok(Object.isFrozen(presentation.FG_V2_PRESENTATION));
    assert.ok(Object.isFrozen(fg.features));
    assert.ok(Object.isFrozen(fg.topBar));
    assert.ok(Object.isFrozen(fg.nav));
    for (const entry of fg.nav) assert.ok(Object.isFrozen(entry));

    // Raeyz, other companies and unknown ids have no presentation (null).
    assert.equal(presentation.resolveStorefrontPresentation(EMPRESA_RAEYZ), null);
    assert.equal(presentation.resolveStorefrontPresentation(EMPRESA_OTHER), null);
    assert.equal(
      presentation.resolveStorefrontPresentation("00000000-0000-4000-8000-000000000000"),
      null,
    );
    assert.equal(presentation.resolveStorefrontPresentation(""), null);

    // Never matched by host or company name.
    for (const notAnId of [
      "FG Herramientas",
      "FG | La Casa de la Herramienta",
      "fg.localhost",
      "fg.tiendaro.com",
      "raeyz.tiendaro.com",
      "Raeyz",
      "FG",
    ]) {
      assert.equal(
        presentation.resolveStorefrontPresentation(notAnId),
        null,
        `${notAnId} must not resolve a presentation`,
      );
    }
    assert.equal(presentation.resolveStorefrontPresentation(undefined), null);
    assert.equal(presentation.resolveStorefrontPresentation(null), null);
  });
});

test("P2: resolveRequestPresentation maps host -> empresa -> presentation and degrades to null", async () => {
  await withLoader({}, async () => {
    const { resolveRequestPresentation } = require(FILES.presentation);
    const { lookups, dependencies } = fakeLookupDependencies({ failOn: ["boom.test"] });

    assertFgPresentation(
      await resolveRequestPresentation(request("fg.localhost"), dependencies),
    );
    assertFgPresentation(
      await resolveRequestPresentation(request("FG.LOCALHOST:3000"), dependencies),
    );
    assert.equal(
      await resolveRequestPresentation(request("raeyz.tiendaro.com"), dependencies),
      null,
    );
    assert.equal(await resolveRequestPresentation(request("other.test"), dependencies), null);
    assert.equal(await resolveRequestPresentation(request("unknown.test"), dependencies), null);
    assert.equal(await resolveRequestPresentation(request("boom.test"), dependencies), null);

    assert.deepEqual(
      [...lookups].sort(),
      [
        "boom.test",
        "fg.localhost",
        "fg.localhost",
        "other.test",
        "raeyz.tiendaro.com",
        "unknown.test",
      ].sort(),
    );

    const lookupsBeforeInvalidRequests = lookups.length;
    assert.equal(await resolveRequestPresentation(request(undefined), dependencies), null);
    assert.equal(await resolveRequestPresentation(undefined, dependencies), null);
    assert.equal(
      await resolveRequestPresentation(
        { headers: { host: "a.test, b.test" }, rawHeaders: ["Host", "a.test, b.test"] },
        dependencies,
      ),
      null,
    );
    assert.equal(lookups.length, lookupsBeforeInvalidRequests, "invalid hosts never hit the DB");

    // A lookup that resolves with an error yields null without throwing.
    const failingLookup = {
      findByHostname: async () => ({ data: null, error: new Error("db down") }),
    };
    assert.equal(
      await resolveRequestPresentation(request("fg.localhost"), failingLookup),
      null,
    );

    // Concurrent host resolutions never mix.
    const concurrent = fakeLookupDependencies({
      delays: { "fg.localhost": 25, "raeyz.tiendaro.com": 5 },
    });
    const [raeyzResult, fgResult] = await Promise.all([
      resolveRequestPresentation(request("raeyz.tiendaro.com"), concurrent.dependencies),
      resolveRequestPresentation(request("fg.localhost"), concurrent.dependencies),
    ]);
    assert.equal(raeyzResult, null);
    assertFgPresentation(fgResult);
  });
});

test("P3: presentation client helpers are pure and mirror the brand persistence contract", async () => {
  await withLoader({}, () => {
    const { incomingAppPresentation, resolveAppPresentation, persistAppPresentation } =
      require(FILES.brandClient);
    const { FG_V2_PRESENTATION } = require(FILES.presentation);
    const other = { ...FG_V2_PRESENTATION, variant: "other" };

    assert.equal(incomingAppPresentation(undefined, undefined), undefined);
    assert.equal(incomingAppPresentation(FG_V2_PRESENTATION, undefined), FG_V2_PRESENTATION);
    assert.equal(incomingAppPresentation(undefined, other), other);
    assert.equal(incomingAppPresentation(FG_V2_PRESENTATION, other), FG_V2_PRESENTATION);

    assert.equal(resolveAppPresentation(undefined, undefined), null);
    assert.equal(resolveAppPresentation(FG_V2_PRESENTATION, undefined), FG_V2_PRESENTATION);
    assert.equal(resolveAppPresentation(undefined, FG_V2_PRESENTATION), FG_V2_PRESENTATION);
    assert.equal(resolveAppPresentation(other, FG_V2_PRESENTATION), other);

    assert.equal(persistAppPresentation(undefined, undefined), undefined);
    assert.equal(persistAppPresentation(undefined, FG_V2_PRESENTATION), FG_V2_PRESENTATION);
    assert.equal(persistAppPresentation(FG_V2_PRESENTATION, undefined), FG_V2_PRESENTATION);
    assert.equal(persistAppPresentation(other, FG_V2_PRESENTATION), other);
  });
});

test("P4: getInitialProps resolves presentation on SSR only and omits it on client transitions", async () => {
  const fakeServer = createFakeSupabaseServer();
  await withLoader({ supabaseServer: fakeServer }, async () => {
    const MyApp = require(FILES.app).default;

    const serverResult = await MyApp.getInitialProps(serverContext("fg.localhost"));
    assert.equal(serverResult.brand.name, "FG Herramientas");
    assertFgPresentation(serverResult.presentation);
    assert.deepEqual(serverResult.pageProps, { preserved: true });

    // One host -> empresa lookup per request even though brand and
    // presentation are both resolved.
    const domainCalls = fakeServer.calls.filter((call) => call.table === "empresa_dominio");
    assert.equal(domainCalls.length, 1, "tenant lookup is shared per request");

    const callsAfterSsr = fakeServer.calls.length;
    const clientResult = await MyApp.getInitialProps(clientContext("/nosotros"));
    assert.equal(clientResult.presentation, undefined);
    assert.ok(!("presentation" in clientResult), "client transition must omit presentation prop");
    assert.ok(!("brand" in clientResult), "client transition must omit brand prop");
    assert.deepEqual(clientResult.pageProps, { preserved: true });
    assert.equal(
      fakeServer.calls.length,
      callsAfterSsr,
      "client transition must not read host, brand or presentation data",
    );

    const otherHostResult = await MyApp.getInitialProps(serverContext("raeyz.tiendaro.com"));
    assert.equal(otherHostResult.presentation, null);
    assert.equal(otherHostResult.brand.name, "Raeyz");

    const unknownHostResult = await MyApp.getInitialProps(serverContext("unknown.test"));
    assert.equal(unknownHostResult.presentation, null);
    assert.equal(unknownHostResult.brand.name, "Tienda");
  });
});

test("P5: client navigation keeps the SSR FG presentation; hydration and reload match", async () => {
  const fakeServer = createFakeSupabaseServer();
  const hookHarness = createHookHarness();
  const hydrationHarness = createHookHarness();

  await withLoader({ supabaseServer: fakeServer, hookHarness }, async () => {
    const { usePresentation } = require(FILES.presentationContext);
    const MyApp = require(FILES.app).default;
    const Page = createProbePage(usePresentation);

    const ssrProps = await MyApp.getInitialProps(serverContext("fg.localhost"));
    assertFgPresentation(ssrProps.presentation);

    const ssrMarkup = renderToStaticMarkup(
      hookHarness.renderInstance(MyApp, {
        Component: Page,
        pageProps: ssrProps.pageProps,
        brand: ssrProps.brand,
        presentation: ssrProps.presentation,
      }),
    );
    assert.ok(ssrMarkup.includes('data-variant="fg-v2"'));
    assert.ok(ssrMarkup.includes('data-delivery="Entrega a domicilio y retiro en local"'));
    assert.ok(ssrMarkup.includes('data-location="Santos Errandonea 220, local 4"'));
    assert.ok(
      !ssrMarkup.includes("Categorías"),
      "pages without the hasCategories flag hide the Categorías nav entry",
    );
    assert.ok(ssrMarkup.includes("Todos los productos=&gt;/coleccion"));
    assert.ok(ssrMarkup.includes("<title>FG Herramientas</title>"));

    // Hydration renders exactly the same markup for the same SSR props.
    const hydrationMarkup = renderToStaticMarkup(
      hydrationHarness.renderInstance(MyApp, {
        Component: Page,
        pageProps: ssrProps.pageProps,
        brand: ssrProps.brand,
        presentation: ssrProps.presentation,
      }),
    );
    assert.equal(hydrationMarkup, ssrMarkup, "hydration must match SSR markup");

    // Client transition: getInitialProps has no req and omits the prop.
    const clientProps = await MyApp.getInitialProps(clientContext("/nosotros"));
    assert.ok(!("presentation" in clientProps));
    const navigationMarkup = renderToStaticMarkup(
      hookHarness.renderInstance(MyApp, {
        Component: Page,
        pageProps: clientProps.pageProps,
        brand: clientProps.brand,
        presentation: clientProps.presentation,
      }),
    );
    assert.ok(
      navigationMarkup.includes('data-variant="fg-v2"'),
      "client navigation must keep the FG presentation instead of resetting to none",
    );
    assert.ok(navigationMarkup.includes('data-delivery="Entrega a domicilio y retiro en local"'));
    assert.ok(navigationMarkup.includes("Todos los productos=&gt;/coleccion"));
    assert.ok(navigationMarkup.includes("<title>FG Herramientas</title>"));

    // A second client transition still keeps it (no accidental clearing).
    const nextProps = await MyApp.getInitialProps(clientContext("/contacto"));
    const nextMarkup = renderToStaticMarkup(
      hookHarness.renderInstance(MyApp, {
        Component: Page,
        pageProps: nextProps.pageProps,
        brand: nextProps.brand,
        presentation: nextProps.presentation,
      }),
    );
    assert.ok(nextMarkup.includes('data-variant="fg-v2"'));

    // Full reload re-resolves the same presentation from the host.
    const reloadProps = await MyApp.getInitialProps(serverContext("fg.localhost"));
    assertFgPresentation(reloadProps.presentation);
    const reloadHarness = createHookHarness();
    const reloadMarkup = renderToStaticMarkup(
      reloadHarness.renderInstance(MyApp, {
        Component: Page,
        pageProps: reloadProps.pageProps,
        brand: reloadProps.brand,
        presentation: reloadProps.presentation,
      }),
    );
    assert.equal(reloadMarkup, ssrMarkup, "reload must render the same SSR presentation");
  });

  // A company without an entry renders the current storefront (no presentation).
  const raeyzHarness = createHookHarness();
  await withLoader(
    { supabaseServer: createFakeSupabaseServer(), hookHarness: raeyzHarness },
    async () => {
      const { usePresentation } = require(FILES.presentationContext);
      const MyApp = require(FILES.app).default;
      const Page = createProbePage(usePresentation);

      const ssrProps = await MyApp.getInitialProps(serverContext("raeyz.tiendaro.com"));
      assert.equal(ssrProps.presentation, null);
      const markup = renderToStaticMarkup(
        raeyzHarness.renderInstance(MyApp, {
          Component: Page,
          pageProps: ssrProps.pageProps,
          brand: ssrProps.brand,
          presentation: ssrProps.presentation,
        }),
      );
      assert.ok(markup.includes('data-variant="none"'));
      assert.ok(markup.includes('data-nav=""'));
      assert.ok(!markup.includes("Entrega a domicilio"));
      assert.ok(markup.includes("<title>Raeyz</title>"));

      const clientProps = await MyApp.getInitialProps(clientContext("/coleccion"));
      const navigationMarkup = renderToStaticMarkup(
        raeyzHarness.renderInstance(MyApp, {
          Component: Page,
          pageProps: clientProps.pageProps,
          brand: clientProps.brand,
          presentation: clientProps.presentation,
        }),
      );
      assert.ok(navigationMarkup.includes('data-variant="none"'));
    },
  );
});

test("P6: concurrent SSR for Raeyz and FG never mixes presentations", async () => {
  const interleavedServer = createFakeSupabaseServer({
    delays: {
      "domain:raeyz.tiendaro.com": 5,
      "domain:fg.localhost": 20,
      [`brand:${EMPRESA_RAEYZ}`]: 25,
      [`brand:${EMPRESA_FG}`]: 10,
    },
  });

  await withLoader({ supabaseServer: interleavedServer }, async () => {
    const MyApp = require(FILES.app).default;

    const [raeyzProps, fgProps] = await Promise.all([
      MyApp.getInitialProps(serverContext("raeyz.tiendaro.com")),
      MyApp.getInitialProps(serverContext("fg.localhost")),
    ]);

    assert.equal(raeyzProps.presentation, null);
    assert.equal(raeyzProps.brand.name, "Raeyz");
    assertFgPresentation(fgProps.presentation);
    assert.equal(fgProps.brand.name, "FG Herramientas");

    const raeyzHarness = createHookHarness();
    const fgHarness = createHookHarness();

    const raeyzMarkup = await withLoader(
      { supabaseServer: interleavedServer, hookHarness: raeyzHarness },
      () => {
        const { usePresentation } = require(FILES.presentationContext);
        const HarnessApp = require(FILES.app).default;
        const Page = createProbePage(usePresentation);
        return renderToStaticMarkup(
          raeyzHarness.renderInstance(HarnessApp, {
            Component: Page,
            pageProps: raeyzProps.pageProps,
            brand: raeyzProps.brand,
            presentation: raeyzProps.presentation,
          }),
        );
      },
    );
    const fgMarkup = await withLoader(
      { supabaseServer: interleavedServer, hookHarness: fgHarness },
      () => {
        const { usePresentation } = require(FILES.presentationContext);
        const HarnessApp = require(FILES.app).default;
        const Page = createProbePage(usePresentation);
        return renderToStaticMarkup(
          fgHarness.renderInstance(HarnessApp, {
            Component: Page,
            pageProps: fgProps.pageProps,
            brand: fgProps.brand,
            presentation: fgProps.presentation,
          }),
        );
      },
    );

    assert.ok(raeyzMarkup.includes('data-variant="none"'));
    assert.ok(!raeyzMarkup.includes("fg-v2"));
    assert.ok(!raeyzMarkup.includes("Santos Errandonea"));
    assert.ok(fgMarkup.includes('data-variant="fg-v2"'));
    assert.ok(fgMarkup.includes("Santos Errandonea 220, local 4"));
    assert.ok(fgMarkup.includes("<title>FG Herramientas</title>"));
    assert.ok(!fgMarkup.toLowerCase().includes("raeyz"));
  });
});

test("P7: Categorías nav entry only renders when the current page reports real categories", async () => {
  const fakeServer = createFakeSupabaseServer();
  const hookHarness = createHookHarness();

  await withLoader({ supabaseServer: fakeServer, hookHarness }, async () => {
    const { applyPresentationFeatures, FG_V2_PRESENTATION } = require(FILES.presentation);
    const { usePresentation } = require(FILES.presentationContext);
    const MyApp = require(FILES.app).default;
    const Page = createProbePage(usePresentation);

    assert.equal(applyPresentationFeatures(null, { hasCategories: true }), null);

    const withoutFlag = applyPresentationFeatures(FG_V2_PRESENTATION, {});
    assert.deepEqual(
      withoutFlag.nav.map((entry) => entry.label),
      ["Todos los productos", "Nosotros", "Contacto", "Mi cuenta"],
    );
    assert.ok(!withoutFlag.nav.some((entry) => entry.href === "/#categorias"));

    const withFalse = applyPresentationFeatures(FG_V2_PRESENTATION, { hasCategories: false });
    assert.ok(!withFalse.nav.some((entry) => entry.href === "/#categorias"));

    const withCategories = applyPresentationFeatures(FG_V2_PRESENTATION, { hasCategories: true });
    assert.equal(withCategories, FG_V2_PRESENTATION);
    assert.ok(withCategories.nav.some((entry) => entry.href === "/#categorias"));
    assert.equal(FG_V2_PRESENTATION.nav.length, 5, "the raw manifest is never mutated");

    const ssrProps = await MyApp.getInitialProps(serverContext("fg.localhost"));

    const renderWithPageProps = (pageProps) =>
      renderToStaticMarkup(
        hookHarness.renderInstance(MyApp, {
          Component: Page,
          pageProps,
          brand: ssrProps.brand,
          presentation: ssrProps.presentation,
        }),
      );

    const pageWithoutFlag = renderWithPageProps({ preserved: true });
    assert.ok(!pageWithoutFlag.includes("Categorías"));
    assert.ok(pageWithoutFlag.includes("Todos los productos=&gt;/coleccion"));

    const pageWithFlag = renderWithPageProps({ preserved: true, hasCategories: true });
    assert.ok(
      pageWithFlag.includes("Categorías=&gt;/#categorias") ||
        pageWithFlag.includes("Categorías=>/#categorias"),
    );
    assert.ok(
      pageWithFlag.includes("Todos los productos=&gt;/coleccion") ||
        pageWithFlag.includes("Todos los productos=>/coleccion"),
    );

    const pageWithFalseFlag = renderWithPageProps({ hasCategories: false });
    assert.ok(!pageWithFalseFlag.includes("Categorías"));

    // Client transition omits the page flag (hides Categorías), then a page
    // reporting real categories restores it because the raw presentation persists.
    const clientProps = await MyApp.getInitialProps(clientContext("/nosotros"));
    const navigationMarkup = renderToStaticMarkup(
      hookHarness.renderInstance(MyApp, {
        Component: Page,
        pageProps: clientProps.pageProps,
        brand: clientProps.brand,
        presentation: clientProps.presentation,
      }),
    );
    assert.ok(navigationMarkup.includes("Todos los productos=&gt;/coleccion"));
    assert.ok(!navigationMarkup.includes("Categorías"));

    const backToHomeMarkup = renderWithPageProps({ hasCategories: true });
    assert.ok(backToHomeMarkup.includes("Categorías"));
  });
});
