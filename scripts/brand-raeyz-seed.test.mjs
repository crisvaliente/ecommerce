import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const SUPABASE_URL = "https://seed-test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy-service-role-key";

const RAEYZ_ID = "669feff4-52e4-4d84-9728-1336d6eb3fed";
const FG_ID = "34f72f79-8a9c-44a9-aa4f-a881a354f3a2";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";

const EXPECTED_SEED = {
  name: "Raeyz",
  description: "Raeyz ecommerce storefront",
  logoPath: "/images/logo.PNG",
  heroPath: "/images/obra.png",
  faviconPath: "/images/favicon.ico",
  colorBg: "#e7e2d3",
  colorSurface: "#f8f5ec",
  colorDark: "#0d0d0e",
  colorText: "#0d0d0e",
  colorTextInverse: "#fcfaf4",
  colorPrimary: "#e30b13",
  colorBorder: null,
  colorMuted: null,
  fontTitle: "Raleway",
  fontBody: "Inter",
  version: 1,
};

const EXPECTED_RAEYZ_CSS =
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

const RAEYZ_BRAND_PRIMARY = "#e30b13";
const RAEYZ_FORBIDDEN = ["Raeyz", "#e30b13", "#e7e2d3", "/images/logo.PNG", "/images/obra.png", "/images/favicon.ico"];

const FILES = {
  app: new URL("../src/pages/_app.tsx", import.meta.url).pathname,
  header: new URL("../src/components/common/Header.tsx", import.meta.url).pathname,
  footer: new URL("../src/components/common/Footer.tsx", import.meta.url).pathname,
  rayz: new URL("../src/components/ui/RayzSection.tsx", import.meta.url).pathname,
  brandUi: new URL("../src/lib/brandUi.ts", import.meta.url).pathname,
  brandContext: new URL("../src/lib/brandContext.tsx", import.meta.url).pathname,
  brandRequest: new URL("../src/lib/brandRequest.ts", import.meta.url).pathname,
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
        getInitialProps: async () => ({ pageProps: {} }),
      };
      return { __esModule: true, default: App };
    }
    if (id.includes("lib/supabaseServer")) {
      return {
        supabaseServer: {
          from() {
            throw new Error("database must not be reached from seed tests");
          },
          storage: {
            from() {
              throw new Error("storage must not be reached from seed tests");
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
    if (id.endsWith(".css")) return {};
    return originalLoad.call(this, id, parent, isMain);
  };

  try {
    for (const filename of Object.values(FILES)) {
      delete require.cache[filename];
    }
    return load();
  } finally {
    Module._load = originalLoad;
  }
}

function fakeClient({ row = null, error = null, throwOnRead = false } = {}) {
  const calls = { from: [], eq: [] };
  const client = {
    from(table) {
      calls.from.push(table);
      return {
        select() {
          return this;
        },
        eq(column, value) {
          calls.eq.push({ column, value });
          return this;
        },
        async maybeSingle() {
          if (throwOnRead) throw new Error("connection reset");
          return { data: row, error };
        },
      };
    },
  };
  return { client, calls };
}

function loadBrandModules() {
  return {
    brand: require(FILES.brand),
    brandUi: require(FILES.brandUi),
    brandRequest: require(FILES.brandRequest),
  };
}

async function loadBrandWith(client, empresaId) {
  return withLoader(async () => {
    const { brand } = loadBrandModules();
    return brand.loadStoreBrand(client, empresaId);
  });
}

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

function renderWithBrand(componentFile, brandConfig, props = {}) {
  return withLoader(() => {
    const { BrandProvider } = require(FILES.brandContext);
    const Component = require(componentFile).default;
    return renderToStaticMarkup(
      React.createElement(
        BrandProvider,
        { brand: brandConfig },
        React.createElement(Component, props),
      ),
    );
  });
}

test("(a) Raeyz exact UUID without row returns seed with exact visual parity", async () => {
  const { client, calls } = fakeClient({ row: null });
  const brand = await loadBrandWith(client, RAEYZ_ID);
  assert.deepEqual(brand, EXPECTED_SEED);
  assert.deepEqual(calls.from, ["empresa_marca"]);
  assert.deepEqual(calls.eq, [{ column: "empresa_id", value: RAEYZ_ID }]);

  for (const asset of ["logo.PNG", "obra.png", "favicon.ico"]) {
    assert.ok(
      fs.existsSync(new URL(`../public/images/${asset}`, import.meta.url)),
      `public/images/${asset} must exist`,
    );
  }

  await withLoader(() => {
    const { brandUi } = loadBrandModules();
    assert.equal(brandUi.renderBrandVarsCss(brand), EXPECTED_RAEYZ_CSS);
    assert.equal(brandUi.brandLogoSrc(brand, SUPABASE_URL), "/images/logo.PNG");
    assert.equal(brandUi.brandHeroSrc(brand, SUPABASE_URL), "/images/obra.png");
    assert.equal(brandUi.brandFaviconHref(brand, SUPABASE_URL), "/images/favicon.ico");
  });

  const raeyzApp = renderApp(brand);
  assert.ok(raeyzApp.includes(`<style id="brand-vars">${EXPECTED_RAEYZ_CSS}</style>`));
  assert.ok(raeyzApp.includes("<title>Raeyz</title>"));
  assert.ok(raeyzApp.includes('<meta name="description" content="Raeyz ecommerce storefront"/>'));
  assert.ok(raeyzApp.includes('<link rel="icon" href="/images/favicon.ico"/>'));
  assert.ok(!raeyzApp.includes("/storage/v1/object/public"));

  const header = renderWithBrand(FILES.header, brand);
  assert.ok(header.includes('alt="Logo Raeyz"'));
  assert.ok(header.includes('src="/images/logo.PNG"'));
  assert.ok(!header.includes("/storage/v1/object/public"));

  const footer = renderWithBrand(FILES.footer, brand);
  assert.ok(footer.includes("Raeyz ecommerce storefront"));
  assert.ok(footer.includes('src="/images/logo.PNG"'));

  const hero = renderWithBrand(FILES.rayz, brand);
  assert.ok(hero.includes("Bienvenidx a Raeyz"));
  assert.ok(hero.includes('src="/images/obra.png"'));
  assert.ok(hero.includes("Raeyz ecommerce storefront"));
});

test("(b) an unknown company without row returns NEUTRAL_BRAND with no Raeyz traces while FG exact UUID returns the FG seed", async () => {
  const { client } = fakeClient({ row: null });
  const brand = await loadBrandWith(client, OTHER_ID);

  await withLoader(() => {
    const { brand: brandModule, brandUi } = loadBrandModules();
    assert.deepEqual(brand, brandModule.NEUTRAL_BRAND);
    assert.equal(brandUi.renderBrandVarsCss(brand), brandUi.renderBrandVarsCss(brandModule.NEUTRAL_BRAND));
    assert.equal(brandUi.brandLogoSrc(brand, SUPABASE_URL), null);
    assert.equal(brandUi.brandHeroSrc(brand, SUPABASE_URL), null);
    assert.equal(brandUi.brandFaviconHref(brand, SUPABASE_URL), null);
  });

  const serialized = JSON.stringify(brand).toLowerCase();
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!serialized.includes(forbidden.toLowerCase()), forbidden);
  }

  const fgApp = renderApp(brand);
  assert.ok(fgApp.includes("<title>Tienda</title>"));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!fgApp.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }

  // FG's exact UUID now has its own code seed, never Raeyz and never neutral.
  const fgBrand = await loadBrandWith(fakeClient({ row: null }).client, FG_ID);
  await withLoader(() => {
    const { brand: brandModule, brandUi } = loadBrandModules();
    assert.deepEqual(fgBrand, brandModule.FG_BRAND_SEED);
    assert.notDeepEqual(fgBrand, brandModule.NEUTRAL_BRAND);
    assert.equal(brandUi.brandLogoSrc(fgBrand, SUPABASE_URL), "/images/fg-logo.png");
    assert.equal(brandUi.brandHeroSrc(fgBrand, SUPABASE_URL), "/images/fg-hero.webp");
    assert.equal(brandUi.brandFaviconHref(fgBrand, SUPABASE_URL), "/images/fg-favicon.ico");
  });

  const fgSeedApp = renderApp(fgBrand);
  assert.ok(fgSeedApp.includes("<title>FG | La Casa de la Herramienta</title>"));
  for (const forbidden of RAEYZ_FORBIDDEN) {
    assert.ok(!JSON.stringify(fgBrand).toLowerCase().includes(forbidden.toLowerCase()), forbidden);
    assert.ok(!fgSeedApp.toLowerCase().includes(forbidden.toLowerCase()), forbidden);
  }
});

test("(c) an existing Raeyz row wins over the code seed", async () => {
  const storedRow = {
    nombre: "Raeyz Persistido",
    descripcion: "Datos de la fila",
    logo_path: `empresa/${RAEYZ_ID}/marca/logo-storage.PNG`,
    hero_path: null,
    favicon_path: null,
    color_bg: "#010203",
    color_surface: null,
    color_dark: null,
    color_text: "#111111",
    color_text_inverse: null,
    color_primary: "#123456",
    color_border: null,
    color_muted: null,
    font_title: "Inter",
    font_body: null,
    version: 9,
  };
  const { client } = fakeClient({ row: storedRow });
  const brand = await loadBrandWith(client, RAEYZ_ID);

  assert.deepEqual(brand, {
    name: "Raeyz Persistido",
    description: "Datos de la fila",
    logoPath: `empresa/${RAEYZ_ID}/marca/logo-storage.PNG`,
    heroPath: null,
    faviconPath: null,
    colorBg: "#010203",
    colorSurface: null,
    colorDark: null,
    colorText: "#111111",
    colorTextInverse: null,
    colorPrimary: "#123456",
    colorBorder: null,
    colorMuted: null,
    fontTitle: "Inter",
    fontBody: null,
    version: 9,
  });
  assert.notEqual(brand.colorPrimary, RAEYZ_BRAND_PRIMARY);
  assert.notEqual(brand.logoPath, "/images/logo.PNG");
  assert.notEqual(brand.description, EXPECTED_SEED.description);

  await withLoader(() => {
    const { brandUi } = loadBrandModules();
    const css = brandUi.renderBrandVarsCss(brand);
    assert.ok(css.includes("--color-bg:#010203;"));
    assert.ok(css.includes("--color-primary:#123456;"));
    assert.ok(css.includes("--color-border:rgba(17, 17, 17, 0.18);"));
    assert.ok(css.includes("--color-muted:rgba(17, 17, 17, 0.68);"));
    assert.ok(!css.includes("#e30b13"));
    assert.ok(!css.includes("#e7e2d3"));
    assert.equal(brandUi.brandLogoSrc(brand, SUPABASE_URL), `${SUPABASE_URL}/storage/v1/object/public/marca-archivos/empresa/${RAEYZ_ID}/marca/logo-storage.PNG`);
    assert.equal(brandUi.brandHeroSrc(brand, SUPABASE_URL), null);
  });
});

test("(d) FG row paths pointing at Raeyz or another company are rejected", async () => {
  const rejectedPaths = [
    `empresa/${RAEYZ_ID}/marca/logo.PNG`,
    "/images/logo.PNG",
    "/images/obra.png",
    `empresa/${FG_ID}/marca/../logo.png`,
    `empresa/${FG_ID}/marca/nested/logo.png`,
    `https://cdn.example.test/empresa/${FG_ID}/marca/logo.png`,
  ];

  for (const path of rejectedPaths) {
    const { client } = fakeClient({
      row: {
        nombre: "FG Herramientas",
        descripcion: "Herramientas",
        logo_path: path,
        hero_path: path,
        favicon_path: path,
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
      },
    });
    const brand = await loadBrandWith(client, FG_ID);
    assert.equal(brand.logoPath, null, `logo_path=${path} must be ignored`);
    assert.equal(brand.heroPath, null, `hero_path=${path} must be ignored`);
    assert.equal(brand.faviconPath, null, `favicon_path=${path} must be ignored`);
    assert.equal(brand.name, "FG Herramientas", "other fields still load");
    assert.equal(brand.colorPrimary, "#16a34a");
  }

  const ownPath = `empresa/${FG_ID}/marca/logo-fg.webp`;
  const { client } = fakeClient({
    row: {
      nombre: "FG Herramientas",
      descripcion: null,
      logo_path: ownPath,
      hero_path: null,
      favicon_path: null,
      color_bg: null,
      color_surface: null,
      color_dark: null,
      color_text: null,
      color_text_inverse: null,
      color_primary: null,
      color_border: null,
      color_muted: null,
      font_title: null,
      font_body: null,
      version: 1,
    },
  });
  const ownBrand = await loadBrandWith(client, FG_ID);
  assert.equal(ownBrand.logoPath, ownPath);
});

test("(e) static asset validation accepts only strict /images paths plus scoped storage paths", async () => {
  await withLoader(() => {
    const { brandUi } = loadBrandModules();

    for (const staticPath of ["/images/logo.PNG", "/images/obra.png", "/images/favicon.ico"]) {
      assert.equal(brandUi.brandAssetUrl(staticPath, SUPABASE_URL), staticPath);
      assert.equal(brandUi.brandAssetUrl(staticPath, ""), staticPath);
    }

    const storagePath = `empresa/${FG_ID}/marca/logo-fg.webp`;
    assert.equal(
      brandUi.brandAssetUrl(storagePath, SUPABASE_URL),
      `${SUPABASE_URL}/storage/v1/object/public/marca-archivos/${storagePath}`,
    );
    assert.equal(brandUi.brandAssetUrl(storagePath, ""), null);
    assert.equal(brandUi.brandAssetUrl(storagePath, "   "), null);

    for (const invalid of [
      "/images/../logo.PNG",
      "/images/logo..PNG",
      "/images/./logo.PNG",
      "/images//logo.PNG",
      "/images/",
      "/images/.hidden",
      "/images/sub/logo.PNG",
      "/images/logo.PNG?x=1",
      "/images/logo.PNG#x",
      "/images/%2e%2e/logo.PNG",
      "images/logo.PNG",
      "/assets/logo.PNG",
      "//images/logo.PNG",
      "https://cdn.example.test/images/logo.PNG",
      "http://cdn.example.test/images/logo.PNG",
      "javascript:alert(1)",
      "data:image/svg+xml,<svg/>",
      `empresa/${FG_ID}/marca/../logo.PNG`,
      `empresa/${FG_ID}/marca/nested/logo.PNG`,
      `empresa/${FG_ID}/otro/logo.PNG`,
      `otra/${FG_ID}/marca/logo.PNG`,
      "empresa/../marca/logo.PNG",
      null,
      undefined,
      "",
    ]) {
      assert.equal(brandUi.brandAssetUrl(invalid, SUPABASE_URL), null, JSON.stringify(invalid));
    }
  });
});

test("(f) read errors and request failures never fall back across companies", async () => {
  const raeyzError = fakeClient({ error: { message: "permission denied" } });
  const raeyzThrow = fakeClient({ throwOnRead: true });
  assert.deepEqual(await loadBrandWith(raeyzError.client, RAEYZ_ID), EXPECTED_SEED);
  assert.deepEqual(await loadBrandWith(raeyzThrow.client, RAEYZ_ID), EXPECTED_SEED);

  const unknownError = fakeClient({ error: { message: "permission denied" } });
  const unknownThrow = fakeClient({ throwOnRead: true });
  const unknownFromError = await loadBrandWith(unknownError.client, OTHER_ID);
  const unknownFromThrow = await loadBrandWith(unknownThrow.client, OTHER_ID);
  assert.equal(unknownFromError.name, "Tienda");
  assert.equal(unknownFromThrow.name, "Tienda");

  // FG keeps only its own seed on read failures, never Raeyz'.
  const fgError = fakeClient({ error: { message: "permission denied" } });
  const fgThrow = fakeClient({ throwOnRead: true });
  const fgFromError = await loadBrandWith(fgError.client, FG_ID);
  const fgFromThrow = await loadBrandWith(fgThrow.client, FG_ID);
  assert.equal(fgFromError.name, "FG | La Casa de la Herramienta");
  assert.equal(fgFromThrow.name, "FG | La Casa de la Herramienta");
  assert.ok(!JSON.stringify(fgFromError).toLowerCase().includes("raeyz"));
  assert.ok(!JSON.stringify(fgFromThrow).toLowerCase().includes("raeyz"));

  const other = await loadBrandWith(fakeClient({ row: null }).client, OTHER_ID);
  assert.equal(other.name, "Tienda");
  assert.ok(!JSON.stringify(other).toLowerCase().includes("raeyz"));

  await withLoader(async () => {
    const { brand: brandModule, brandRequest } = loadBrandModules();
    const lookups = [];
    const deps = {
      findByHostname: async (hostname) => {
        lookups.push(hostname);
        if (hostname === "raeyz.test") return { data: { empresa_id: RAEYZ_ID }, error: null };
        if (hostname === "fg.test") return { data: { empresa_id: FG_ID }, error: null };
        return { data: null, error: null };
      },
      loadBrand: async () => {
        throw new Error("read failed");
      },
    };
    const request = (host) => ({ headers: { host }, rawHeaders: ["Host", host] });

    const raeyz = await brandRequest.resolveRequestBrand(request("raeyz.test"), deps);
    assert.deepEqual(raeyz, EXPECTED_SEED);
    const fg = await brandRequest.resolveRequestBrand(request("fg.test"), deps);
    assert.equal(fg, brandModule.FG_BRAND_SEED);
    assert.ok(!JSON.stringify(fg).toLowerCase().includes("raeyz"));

    const unknown = await brandRequest.resolveRequestBrand(request("unknown.test"), deps);
    assert.equal(unknown, brandModule.NEUTRAL_BRAND);
    assert.equal((await brandRequest.resolveRequestBrand(undefined, deps)).name, "Tienda");
    assert.deepEqual(lookups, ["raeyz.test", "fg.test", "unknown.test"]);

    const nullBrand = await brandRequest.resolveRequestBrand(request("raeyz.test"), {
      ...deps,
      loadBrand: async () => null,
    });
    assert.deepEqual(nullBrand, EXPECTED_SEED);

    assert.equal(brandModule.seedBrandForCompany("raeyz.test"), null);
    assert.equal(brandModule.seedBrandForCompany("Raeyz"), null);
    assert.equal(brandModule.seedBrandForCompany(OTHER_ID), null);
    assert.equal(brandModule.seedBrandForCompany(RAEYZ_ID), brandModule.RAEYZ_BRAND_SEED);
    assert.equal(brandModule.seedBrandForCompany(FG_ID), brandModule.FG_BRAND_SEED);
  });
});
