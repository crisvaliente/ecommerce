import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const SUPABASE_URL = "https://fg-test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy-service-role-key";

const FG_ID = "34f72f79-8a9c-44a9-aa4f-a881a354f3a2";
const RAEYZ_ID = "669feff4-52e4-4d84-9728-1336d6eb3fed";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";

const EXPECTED_FG_SEED = {
  name: "FG | La Casa de la Herramienta",
  description:
    "Encontrá herramientas eléctricas y manuales, equipos de jardín, pintura y accesorios en FG. Consultá por entrega a domicilio o retiro en el local.",
  logoPath: "/images/fg-logo.png",
  heroPath: "/images/fg-hero.webp",
  faviconPath: "/images/fg-favicon.ico",
  colorBg: "#ffffff",
  colorSurface: "#ffffff",
  colorDark: "#171717",
  colorText: "#171717",
  colorTextInverse: "#ffffff",
  colorPrimary: "#ffad14",
  colorBorder: null,
  colorMuted: null,
  fontTitle: "Inter",
  fontBody: "Inter",
  version: 1,
};

const FONT_INTER = '"Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const EXPECTED_FG_CSS =
  ":root{" +
  "--color-bg:#ffffff;" +
  "--color-surface:#ffffff;" +
  "--color-dark:#171717;" +
  "--color-text:#171717;" +
  "--color-text-inverse:#ffffff;" +
  "--color-primary:#ffad14;" +
  "--color-border:rgba(23, 23, 23, 0.18);" +
  "--color-muted:rgba(23, 23, 23, 0.68);" +
  "--color-on-primary:#171717;" +
  "--color-accent-text:#171717;" +
  `--font-title:${FONT_INTER};` +
  `--font-body:${FONT_INTER};` +
  "}";

// Anything Raeyz-specific must never leak into FG output, and vice versa.
const RAEYZ_TRACES = [
  "raeyz",
  "#e30b13",
  "#e7e2d3",
  "/images/obra.png",
  "obra.png",
  "/images/favicon.ico",
];

const FG_TRACES = [
  "la casa de la herramienta",
  "#ffad14",
  "fg-logo",
  "fg-hero",
  "fg-favicon",
];

const FILES = {
  app: new URL("../src/pages/_app.tsx", import.meta.url).pathname,
  header: new URL("../src/components/common/Header.tsx", import.meta.url).pathname,
  footer: new URL("../src/components/common/Footer.tsx", import.meta.url).pathname,
  loginMenu: new URL("../src/components/common/LoginMenu.tsx", import.meta.url).pathname,
  button: new URL("../src/components/ui/Button.tsx", import.meta.url).pathname,
  navLink: new URL("../src/components/ui/NavLink.tsx", import.meta.url).pathname,
  checkoutResultado: new URL("../src/pages/checkout/resultado.tsx", import.meta.url).pathname,
  miCuenta: new URL("../src/pages/mi-cuenta.tsx", import.meta.url).pathname,
  brandUi: new URL("../src/lib/brandUi.ts", import.meta.url).pathname,
  brandContext: new URL("../src/lib/brandContext.tsx", import.meta.url).pathname,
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

const authState = { sessionUser: null, dbUser: null };

function withLoader(load) {
  const originalLoad = Module._load;
  Module._load = function (id, parent, isMain) {
    if (id === "next/link") {
      return function Link({ href, children, ...props }) {
        return React.createElement("a", { href, ...props }, children);
      };
    }
    if (id === "next/router") {
      return { useRouter: () => router };
    }
    if (id === "next/head") {
      return function Head({ children }) {
        return React.createElement(React.Fragment, null, children);
      };
    }
    if (id === "next/app") {
      const App = { getInitialProps: async () => ({ pageProps: {} }) };
      return { __esModule: true, default: App };
    }
    if (id.includes("lib/supabaseServer")) {
      return {
        supabaseServer: {
          from() {
            throw new Error("database must not be reached from FG brand tests");
          },
          storage: {
            from() {
              throw new Error("storage must not be reached from FG brand tests");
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
        sessionUser: authState.sessionUser,
        dbUser: authState.dbUser,
        loading: false,
        signOut: async () => {},
      });
      const AuthProvider = ({ children }) => React.createElement(React.Fragment, null, children);
      return { useAuth, AuthProvider };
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

function fakeClient({ row = null, error = null } = {}) {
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
          return { data: row, error };
        },
      };
    },
  };
}

function loadBrandModules() {
  return { brand: require(FILES.brand), brandUi: require(FILES.brandUi) };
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

function renderApp(brandConfig) {
  return withLoader(() => {
    const MyApp = require(FILES.app).default;
    const Page = () => React.createElement("div", { "data-page": true }, "contenido");
    return renderToStaticMarkup(
      React.createElement(MyApp, { Component: Page, pageProps: {}, brand: brandConfig }),
    );
  });
}

function assertNoTraces(text, forbidden, label) {
  const haystack = text.toLowerCase();
  for (const trace of forbidden) {
    assert.ok(
      !haystack.includes(trace.toLowerCase()),
      `${label} must not contain ${JSON.stringify(trace)}`,
    );
  }
}

test("FG seed: exact company UUID and full identity parity with the delivered brand", async () => {
  await withLoader(() => {
    const { brand } = loadBrandModules();
    assert.equal(brand.FG_EMPRESA_ID, FG_ID);
    assert.deepEqual(brand.FG_BRAND_SEED, EXPECTED_FG_SEED);
    assert.equal(brand.seedBrandForCompany(FG_ID), brand.FG_BRAND_SEED);
    assert.equal(brand.seedBrandForCompany(FG_ID.toUpperCase()), brand.FG_BRAND_SEED, "ids match case-insensitively");
    assert.equal(brand.fallbackBrandForCompany(FG_ID), brand.FG_BRAND_SEED);
  });

  const loaded = await withLoader(() => loadBrandModules().brand.loadStoreBrand(fakeClient(), FG_ID));
  assert.deepEqual(loaded, EXPECTED_FG_SEED);
});

test("FG seed registered next to Raeyz without changing RAEYZ_BRAND_SEED", async () => {
  await withLoader(() => {
    const { brand } = loadBrandModules();
    assert.equal(brand.RAEYZ_EMPRESA_ID, RAEYZ_ID);
    assert.deepEqual(brand.RAEYZ_BRAND_SEED, {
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
    });
    assert.deepEqual(
      Object.keys(brand.COMPANY_BRAND_SEEDS).sort(),
      [FG_ID, RAEYZ_ID].sort(),
      "only the two exact company ids have seeds",
    );
    assert.equal(brand.seedBrandForCompany(OTHER_ID), null);
    assert.equal(brand.fallbackBrandForCompany(OTHER_ID), brand.NEUTRAL_BRAND);
  });
});

test("derived tokens: on-primary and accent-text resolve per contrast for FG, Raeyz and neutral", async () => {
  await withLoader(() => {
    const { brand, brandUi } = loadBrandModules();

    const fgCss = brandUi.renderBrandVarsCss(brand.FG_BRAND_SEED);
    assert.equal(fgCss, EXPECTED_FG_CSS);
    assert.equal(fgCss, brandUi.renderBrandVarsCss(brand.FG_BRAND_SEED), "deterministic bytes");
    assert.ok(fgCss.includes("--color-on-primary:#171717;"), "FG keeps dark text on orange");
    assert.ok(fgCss.includes("--color-accent-text:#171717;"), "orange on white is unusable as text");
    assertNoTraces(fgCss, RAEYZ_TRACES, "FG brand CSS");

    const raeyzCss = brandUi.renderBrandVarsCss(brand.RAEYZ_BRAND_SEED);
    assert.ok(raeyzCss.includes("--color-on-primary:#fcfaf4;"), "Raeyz keeps inverse text on red");
    assert.ok(raeyzCss.includes("--color-accent-text:#e30b13;"), "Raeyz keeps red accents as text");
    assertNoTraces(raeyzCss, FG_TRACES, "Raeyz brand CSS");
    // Every pre-existing Raeyz variable keeps its exact previous bytes.
    for (const pair of [
      "--color-bg:#e7e2d3;",
      "--color-surface:#f8f5ec;",
      "--color-dark:#0d0d0e;",
      "--color-text:#0d0d0e;",
      "--color-text-inverse:#fcfaf4;",
      "--color-primary:#e30b13;",
      "--color-border:rgba(13, 13, 14, 0.18);",
      "--color-muted:rgba(13, 13, 14, 0.68);",
    ]) {
      assert.ok(raeyzCss.includes(pair), `Raeyz parity broken for ${pair}`);
    }

    // Contrast helpers: ratios that justify the derived tokens.
    assert.ok(Math.abs(brandUi.contrastRatio("#171717", "#ffad14") - 9.59) < 0.1);
    assert.equal(brandUi.contrastRatio("#ffad14", "#ffffff") < 3, true);
    assert.ok(brandUi.contrastRatio("#e30b13", "#e7e2d3") >= 3, "Raeyz red on cream clears 3:1");
    assert.equal(brandUi.contrastRatio("#000000", "#ffffff"), 21);
    assert.equal(brandUi.contrastRatio("#ffffff", "#000000"), 21, "ratio is symmetric");
    assert.equal(brandUi.contrastRatio("not-a-color", "#ffffff"), 1);

    const fgOnPrimary = brandUi.resolveOnPrimaryColor("#ffad14", "#171717", "#ffffff");
    assert.equal(fgOnPrimary, "#171717");
    assert.ok(brandUi.contrastRatio(fgOnPrimary, "#ffad14") >= 4.5, "FG button text is AA");

    const raeyzOnPrimary = brandUi.resolveOnPrimaryColor("#e30b13", "#0d0d0e", "#fcfaf4");
    assert.equal(raeyzOnPrimary, "#fcfaf4");
    assert.ok(brandUi.contrastRatio(raeyzOnPrimary, "#e30b13") >= 4.5, "Raeyz button text is AA");

    assert.equal(brandUi.resolveAccentTextColor("#ffad14", "#ffffff", "#171717"), "#171717");
    assert.equal(brandUi.resolveAccentTextColor("#e30b13", "#e7e2d3", "#0d0d0e"), "#e30b13");

    const neutralCss = brandUi.renderBrandVarsCss(brand.NEUTRAL_BRAND);
    assert.ok(neutralCss.includes("--color-on-primary:#ffffff;"));
    assert.ok(neutralCss.includes("--color-accent-text:#334155;"));
    assertNoTraces(neutralCss, [...FG_TRACES, ...RAEYZ_TRACES], "neutral brand CSS");
  });
});

test("FG assets: /images/fg-* resolve to public files and Raeyz assets stay untouched", async () => {
  await withLoader(() => {
    const { brand, brandUi } = loadBrandModules();
    const seed = brand.FG_BRAND_SEED;

    assert.equal(brandUi.brandLogoSrc(seed, SUPABASE_URL), "/images/fg-logo.png");
    assert.equal(brandUi.brandHeroSrc(seed, SUPABASE_URL), "/images/fg-hero.webp");
    assert.equal(brandUi.brandFaviconHref(seed, SUPABASE_URL), "/images/fg-favicon.ico");

    for (const [asset, expected] of [
      ["fg-logo.png", "/images/fg-logo.png"],
      ["fg-hero.webp", "/images/fg-hero.webp"],
      ["fg-favicon.ico", "/images/fg-favicon.ico"],
    ]) {
      const path = new URL(`../public/images/${asset}`, import.meta.url);
      assert.ok(fs.existsSync(path), `public/images/${asset} must exist`);
      assert.ok(fs.statSync(path).size > 0, `public/images/${asset} must not be empty`);
      assert.equal(brandUi.brandAssetUrl(expected, SUPABASE_URL), expected);
    }
  });

  for (const asset of ["logo.PNG", "obra.png", "favicon.ico"]) {
    assert.ok(
      fs.existsSync(new URL(`../public/images/${asset}`, import.meta.url)),
      `public/images/${asset} (Raeyz) must stay in place`,
    );
  }
});

test("FG isolation: SSR markup, Header and Footer never carry Raeyz or neutral traces", async () => {
  await withLoader(() => {
    const { brand } = loadBrandModules();
    const fgSeed = brand.FG_BRAND_SEED;
    const raeyzSeed = brand.RAEYZ_BRAND_SEED;

    const fgApp = renderApp(fgSeed);
    assert.ok(fgApp.includes(`<style id="brand-vars">${EXPECTED_FG_CSS}</style>`));
    assert.ok(fgApp.includes("<title>FG | La Casa de la Herramienta</title>"));
    assert.ok(fgApp.includes('href="/images/fg-favicon.ico"'));
    assert.ok(!fgApp.includes("/storage/v1/object/public"));
    assertNoTraces(fgApp, RAEYZ_TRACES, "FG SSR markup");

    const raeyzApp = renderApp(raeyzSeed);
    assert.ok(raeyzApp.includes("<title>Raeyz</title>"));
    assertNoTraces(raeyzApp, FG_TRACES, "Raeyz SSR markup");

    const fgHeader = renderWithBrand(FILES.header, fgSeed);
    assert.ok(fgHeader.includes('src="/images/fg-logo.png"'));
    assert.ok(fgHeader.includes('alt="Logo FG | La Casa de la Herramienta"'));
    assertNoTraces(fgHeader, RAEYZ_TRACES, "FG header");

    const fgFooter = renderWithBrand(FILES.footer, fgSeed);
    assert.ok(fgFooter.includes(fgSeed.description));
    assertNoTraces(fgFooter, RAEYZ_TRACES, "FG footer");

    const raeyzFooter = renderWithBrand(FILES.footer, raeyzSeed);
    assertNoTraces(raeyzFooter, FG_TRACES, "Raeyz footer");
    const raeyzHeader = renderWithBrand(FILES.header, raeyzSeed);
    assertNoTraces(raeyzHeader, FG_TRACES, "Raeyz header");

    const neutralFooter = renderWithBrand(FILES.footer, brand.NEUTRAL_BRAND);
    assertNoTraces(neutralFooter, [...FG_TRACES, ...RAEYZ_TRACES], "neutral footer");
  });
});

test("FG precedence: a stored row wins over the FG seed", async () => {
  const storedRow = {
    nombre: "FG Sucursal",
    descripcion: "Identidad persistida",
    logo_path: `empresa/${FG_ID}/marca/logo-fg.png`,
    hero_path: null,
    favicon_path: null,
    color_bg: "#0f172a",
    color_surface: "#ffffff",
    color_dark: "#0f172a",
    color_text: "#f8fafc",
    color_text_inverse: "#0b1220",
    color_primary: "#0ea5e9",
    color_border: null,
    color_muted: null,
    font_title: "Inter",
    font_body: "Raleway",
    version: 7,
  };

  const loaded = await withLoader(() =>
    loadBrandModules().brand.loadStoreBrand(fakeClient({ row: storedRow }), FG_ID),
  );

  assert.equal(loaded.name, "FG Sucursal");
  assert.equal(loaded.description, "Identidad persistida");
  assert.equal(loaded.logoPath, `empresa/${FG_ID}/marca/logo-fg.png`);
  assert.equal(loaded.heroPath, null);
  assert.equal(loaded.colorPrimary, "#0ea5e9");
  assert.equal(loaded.colorTextInverse, "#0b1220");
  assert.equal(loaded.version, 7);
  assert.notEqual(loaded.colorPrimary, EXPECTED_FG_SEED.colorPrimary);
  assert.notEqual(loaded.name, EXPECTED_FG_SEED.name);

  await withLoader(() => {
    const { brandUi } = loadBrandModules();
    const css = brandUi.renderBrandVarsCss(loaded);
    assert.ok(css.includes("--color-primary:#0ea5e9;"));
    assert.ok(!css.includes("#ffad14"), "stored row replaces the FG seed palette");
    // Light text on the stored row's light text color: the darker option wins.
    assert.ok(css.includes("--color-on-primary:#0b1220;"));
  });

  // A read error falls back to FG's own seed, never to Raeyz or neutral.
  const fallback = await withLoader(() =>
    loadBrandModules().brand.loadStoreBrand(
      fakeClient({ error: { message: "permission denied" } }),
      FG_ID,
    ),
  );
  assert.deepEqual(fallback, EXPECTED_FG_SEED);
  assertNoTraces(JSON.stringify(fallback), RAEYZ_TRACES, "FG error fallback");
});

test("FG controls: primary buttons use on-primary, nav uses accent-text and no Raeyz red remains", async () => {
  await withLoader(() => {
    const { brand } = loadBrandModules();
    const fgSeed = brand.FG_BRAND_SEED;

    const primaryButton = renderWithBrand(FILES.button, fgSeed, { children: "Guardar" });
    assert.ok(primaryButton.includes("text-[var(--color-on-primary)]"));
    assert.ok(primaryButton.includes("bg-primary"));
    assert.ok(primaryButton.includes("hover:opacity-90"));
    assert.ok(primaryButton.includes("active:opacity-80"));
    assert.ok(!primaryButton.includes("text-text-inverse"));
    assertNoTraces(primaryButton, ["#b80810", "#8f060d", "#e30b13"], "primary button");

    // The dark secondary button keeps inverse text: it sits on colorDark.
    const secondaryButton = renderWithBrand(FILES.button, fgSeed, {
      children: "Cancelar",
      variant: "secondary",
    });
    assert.ok(secondaryButton.includes("text-text-inverse"));
    assertNoTraces(secondaryButton, ["#b80810", "#8f060d", "#e30b13"], "secondary button");

    router.pathname = "/coleccion";
    const activeNav = renderWithBrand(FILES.navLink, fgSeed, { href: "/coleccion", children: "Colección" });
    assert.ok(activeNav.includes("text-[var(--color-accent-text)]"));
    assert.ok(activeNav.includes("underline underline-offset-4"));
    assert.ok(!activeNav.includes("text-primary"));

    const inactiveNav = renderWithBrand(FILES.navLink, fgSeed, { href: "/contacto", children: "Contacto" });
    assert.ok(inactiveNav.includes("hover:text-[var(--color-accent-text)]"));
    assert.ok(!inactiveNav.includes("text-primary"));
    assert.ok(!inactiveNav.includes("underline"));
    router.pathname = "/";

    authState.sessionUser = null;
    authState.dbUser = null;
    const loginMenuGuest = renderWithBrand(FILES.loginMenu, fgSeed);
    assert.ok(loginMenuGuest.includes("hover:text-[var(--color-accent-text)]"));
    assert.ok(!loginMenuGuest.includes("text-primary"));
    assertNoTraces(loginMenuGuest, ["#e30b13"], "guest login menu");

    // Logout keeps the generic danger affordance (bg-red-600), never the brand red.
    authState.sessionUser = { id: "user-1", email: "cliente@example.com" };
    const loginMenuSession = renderWithBrand(FILES.loginMenu, fgSeed);
    assert.ok(loginMenuSession.includes("bg-red-600"));
    assertNoTraces(loginMenuSession, ["#e30b13", "#b80810", "#8f060d"], "session login menu");
    authState.sessionUser = null;

    const fgHeader = renderWithBrand(FILES.header, fgSeed);
    const fgFooter = renderWithBrand(FILES.footer, fgSeed);
    for (const [name, markup] of [
      ["FG header", fgHeader],
      ["FG footer", fgFooter],
    ]) {
      assert.ok(!markup.includes("text-primary"), `${name} must not use text-primary as text`);
      assertNoTraces(markup, ["#b80810", "#8f060d", "#e30b13"], name);
    }
  });

  // Source level: no light-surface control keeps text-primary or Raeyz reds.
  for (const file of [
    FILES.button,
    FILES.navLink,
    FILES.header,
    FILES.footer,
    FILES.loginMenu,
    FILES.checkoutResultado,
    FILES.miCuenta,
  ]) {
    const source = fs.readFileSync(file, "utf8");
    assert.ok(!/\btext-primary\b/.test(source), `${file} must not use text-primary`);
    assert.ok(!/text-text-inverse/.test(source) || file === FILES.button || file === FILES.loginMenu,
      `${file} must not put text-text-inverse on a primary surface`);
    assertNoTraces(source, ["#b80810", "#8f060d", "#e30b13"], file);
  }

  for (const file of [FILES.checkoutResultado, FILES.miCuenta]) {
    const source = fs.readFileSync(file, "utf8");
    assert.ok(source.includes("text-[var(--color-on-primary)]"), `${file} must use on-primary`);
  }
});
