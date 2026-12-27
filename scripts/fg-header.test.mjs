import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const SRC_ROOT = new URL("../src/", import.meta.url).pathname;
const FILES = {
  header: new URL("../src/components/common/Header.tsx", import.meta.url).pathname,
  fgHeader: new URL("../src/components/fg/header/FgV2Header.tsx", import.meta.url).pathname,
  fgCss: new URL("../src/components/fg/header/FgV2Header.module.css", import.meta.url).pathname,
  loginMenu: new URL("../src/components/common/LoginMenu.tsx", import.meta.url).pathname,
  presentationContext: new URL("../src/lib/presentationContext.tsx", import.meta.url).pathname,
  presentation: new URL("../src/lib/storefrontPresentation.ts", import.meta.url).pathname,
  brandContext: new URL("../src/lib/brandContext.tsx", import.meta.url).pathname,
  brand: new URL("../src/lib/storeBrand.ts", import.meta.url).pathname,
  catalog: new URL("../src/lib/storefrontCatalog.ts", import.meta.url).pathname,
  coleccion: new URL("../src/pages/coleccion/index.tsx", import.meta.url).pathname,
};

const FG_EMPRESA_ID = "34f72f79-8a9c-44a9-aa4f-a881a354f3a2";

const FG_PRESENTATION = {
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
};

const FORBIDDEN_HREFS = [
  "/busqueda",
  "/mis-ordenes",
  "/mi-billetera",
  "/rastrear-pedido",
  "/sorteo-mensual",
  "/devoluciones",
  "/favoritos",
  "/marcas",
];

const CLIENTE = {
  sessionUser: { id: "auth-user", email: "cliente@example.com" },
  dbUser: { nombre: "Ana Cliente", rol: "cliente" },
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

function clearSrcModules() {
  for (const filename of Object.keys(require.cache)) {
    if (filename.startsWith(SRC_ROOT)) delete require.cache[filename];
  }
}

function withLoader(options, load) {
  const {
    auth = { sessionUser: null, dbUser: null, signOut: async () => {} },
    pathname = "/",
    query = {},
    cartItemCount = 0,
    openMenus = false,
  } = options ?? {};
  const originalLoad = Module._load;
  const pushes = [];
  const signedOut = [];
  const router = {
    pathname,
    query,
    isReady: true,
    push(destination) {
      pushes.push(destination);
    },
    replace() {},
  };

  const reactForComponents = openMenus
    ? {
        ...React,
        useState(initial) {
          const [value, setValue] = React.useState(initial);
          if (typeof initial === "boolean") return [true, setValue];
          return [value, setValue];
        },
      }
    : React;

  Module._load = function (id, parent, isMain) {
    if (id === "react") {
      return { __esModule: true, default: reactForComponents, ...reactForComponents };
    }
    if (id === "next/router") return { useRouter: () => router };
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
    if (id.includes("react-icons")) {
      return new Proxy({}, { get: () => () => null });
    }
    if (id.includes("context/AuthContext")) {
      return {
        useAuth: () => ({
          ...auth,
          signOut: async () => {
            signedOut.push(true);
            return auth.signOut ? auth.signOut() : undefined;
          },
        }),
      };
    }
    if (id.endsWith("/CartContext")) {
      return {
        useCart: () => ({
          itemCount: cartItemCount,
          empresaId: null,
          addItem() {},
        }),
      };
    }
    if (id.endsWith("/CartButton")) {
      return function CartButton({ itemCount }) {
        return React.createElement("button", {
          "aria-label": "Shopping cart",
          "data-cart-item-count": itemCount,
        });
      };
    }
    if (id.includes("config/instance")) {
      return {
        instanceConfig: {
          store: { name: "Test store", assets: { logo: "/logo.png" } },
        },
      };
    }
    if (id.endsWith(".css")) return {};
    return originalLoad.call(this, id, parent, isMain);
  };

  try {
    clearSrcModules();
    return load({ React, router, pushes, signedOut });
  } finally {
    Module._load = originalLoad;
  }
}

function renderHeader(options) {
  return withLoader(options, ({ React: ReactRuntime }) => {
    const { renderToStaticMarkup: render } = require("react-dom/server");
    const { PresentationProvider } = require(FILES.presentationContext);
    const { BrandProvider } = require(FILES.brandContext);
    const brandModule = require(FILES.brand);
    const Header = require(FILES.header).default;
    const fgHeaderModule = require(FILES.fgHeader);

    let element = ReactRuntime.createElement(Header);
    const brandKey = options?.brand ?? null;
    const brandConfig =
      brandKey === "fg"
        ? brandModule.FG_BRAND_SEED
        : brandKey === "raeyz"
          ? brandModule.RAEYZ_BRAND_SEED
          : null;
    if (brandConfig) {
      element = ReactRuntime.createElement(BrandProvider, { brand: brandConfig }, element);
    }
    if (options?.includePresentationProvider !== false) {
      element = ReactRuntime.createElement(
        PresentationProvider,
        { presentation: options?.presentation ?? null },
        element,
      );
    }

    return {
      markup: render(element),
      fgHeaderModule,
    };
  });
}

function hrefs(markup) {
  return [...markup.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
}

function loadCatalogModule() {
  return withLoader({}, () => require(FILES.catalog));
}

function withColeccionLoader(options, load) {
  const originalLoad = Module._load;
  const { supabaseServer } = options;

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
    if (id.includes("lib/supabaseServer")) {
      return { supabaseServer };
    }
    if (id.endsWith("/CartContext")) {
      return {
        useCart: () => ({
          itemCount: 0,
          empresaId: null,
          addItem() {},
        }),
      };
    }
    if (id.includes("ui/ProductCard")) {
      return function ProductCard({ nombre }) {
        return React.createElement("article", { "data-product": true }, nombre);
      };
    }
    if (id.includes("config/instance")) {
      return {
        instanceConfig: {
          locale: "es-UY",
          currency: "UYU",
          store: { name: "Test store", assets: { logo: "/logo.png" } },
        },
      };
    }
    if (id.endsWith(".css")) return {};
    return originalLoad.call(this, id, parent, isMain);
  };

  try {
    clearSrcModules();
    return load();
  } finally {
    Module._load = originalLoad;
  }
}

function createFakeCatalogSupabase() {
  const rows = {
    producto: [
      {
        id: "p1",
        nombre: "Taladro inalámbrico 20 V",
        descripcion: "Mandril de 10 mm",
        precio: 100,
        estado: "published",
        stock: 5,
        empresa_id: FG_EMPRESA_ID,
      },
      {
        id: "p2",
        nombre: "Sierra circular 185 mm",
        descripcion: "Corte de madera",
        precio: 200,
        estado: "published",
        stock: 3,
        empresa_id: FG_EMPRESA_ID,
      },
      {
        id: "p3",
        nombre: "Pintura látex acrílica",
        descripcion: null,
        precio: 50,
        estado: "published",
        stock: 2,
        empresa_id: FG_EMPRESA_ID,
      },
    ],
    producto_stock_resumen: [],
    producto_variante: [],
    imagen_producto: [],
  };

  return {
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
        in() {
          return builder;
        },
        is() {
          return builder;
        },
        order() {
          return builder;
        },
        async maybeSingle() {
          if (table === "empresa_dominio") {
            const known = filters.hostname === "fg.localhost";
            return { data: known ? { empresa_id: FG_EMPRESA_ID } : null, error: null };
          }
          if (table === "empresa_marca") {
            return { data: null, error: null };
          }
          return { data: null, error: null };
        },
        returns() {
          return Promise.resolve({ data: rows[table] ?? [], error: null });
        },
      };
      return builder;
    },
    storage: {
      from() {
        return {
          async createSignedUrl() {
            return { data: { signedUrl: null }, error: null };
          },
        };
      },
    },
  };
}

test("coleccion SSR reads query.q, filters the company catalog and renders a results heading", async () => {
  const supabaseServer = createFakeCatalogSupabase();
  await withColeccionLoader({ supabaseServer }, async () => {
    const { getServerSideProps } = require(FILES.coleccion);
    const { BrandProvider } = require(FILES.brandContext);
    const ColeccionPage = require(FILES.coleccion).default;

    const contextFor = (query) => ({
      req: {
        headers: { host: "fg.localhost" },
        rawHeaders: ["Host", "fg.localhost"],
      },
      res: {
        statusCode: 200,
        setHeader() {},
      },
      query,
    });

    const searched = await getServerSideProps(contextFor({ q: "  taladro  " }));
    assert.ok(searched.props);
    assert.deepEqual(
      searched.props.productos.map((p) => p.producto_id),
      ["p1"],
    );
    assert.equal(searched.props.searchTerm, "taladro");

    const searchedMarkup = renderToStaticMarkup(
      React.createElement(
        BrandProvider,
        { brand: searched.props.brand },
        React.createElement(ColeccionPage, searched.props),
      ),
    );
    assert.ok(searchedMarkup.includes("Resultados para"));
    assert.ok(searchedMarkup.includes("taladro"));
    assert.ok(searchedMarkup.includes("Taladro inalámbrico 20 V"));
    assert.ok(!searchedMarkup.includes("Sierra circular 185 mm"));

    const empty = await getServerSideProps(contextFor({}));
    assert.ok(empty.props);
    assert.deepEqual(
      empty.props.productos.map((p) => p.producto_id),
      ["p1", "p2", "p3"],
    );
    assert.equal(empty.props.searchTerm, undefined);

    const noResults = await getServerSideProps(contextFor({ q: "motosierra" }));
    assert.ok(noResults.props);
    assert.deepEqual(noResults.props.productos, []);
    const noResultsMarkup = renderToStaticMarkup(
      React.createElement(
        BrandProvider,
        { brand: noResults.props.brand },
        React.createElement(ColeccionPage, noResults.props),
      ),
    );
    assert.ok(noResultsMarkup.includes("Resultados para"));
    assert.ok(noResultsMarkup.includes("Sin resultados"));

    const accented = await getServerSideProps(contextFor({ q: "  LATEX   ACRILICA " }));
    assert.ok(accented.props);
    assert.deepEqual(
      accented.props.productos.map((p) => p.producto_id),
      ["p3"],
    );

    const multiWord = await getServerSideProps(contextFor({ q: "sierra circular 185" }));
    assert.ok(multiWord.props);
    assert.deepEqual(
      multiWord.props.productos.map((p) => p.producto_id),
      ["p2"],
    );

    const repeatedQuery = await getServerSideProps(
      contextFor({ q: ["sierra circular", "taladro"] }),
    );
    assert.ok(repeatedQuery.props);
    assert.deepEqual(
      repeatedQuery.props.productos.map((p) => p.producto_id),
      ["p2"],
    );

    const blankQuery = await getServerSideProps(contextFor({ q: "   " }));
    assert.ok(blankQuery.props);
    assert.deepEqual(
      blankQuery.props.productos.map((p) => p.producto_id),
      ["p1", "p2", "p3"],
    );
    assert.equal(blankQuery.props.searchTerm, undefined);
  });
});

test("FG V2 header renders top bar, FG logo, functional search, real cart and auth", () => {
  const { markup, fgHeaderModule } = renderHeader({
    presentation: FG_PRESENTATION,
    brand: "fg",
    cartItemCount: 3,
  });

  assert.match(markup, /data-fg-v2="true"/);
  assert.ok(markup.includes("Entrega a domicilio y retiro en local"));
  assert.ok(markup.includes("Santos Errandonea 220, local 4"));

  assert.ok(markup.includes('src="/images/fg-logo.png"'));
  assert.ok(markup.includes('alt="Logo FG | La Casa de la Herramienta"'));
  assert.match(markup, /href="\/"[^>]*aria-label="FG Inicio"|aria-label="FG Inicio"[^>]*href="\/"/);

  assert.match(
    markup,
    /<form[^>]*action="\/coleccion"[^>]*method="get"|<form[^>]*method="get"[^>]*action="\/coleccion"/,
  );
  assert.match(markup, /<input[^>]*type="search"|<input[^>]*name="q"[^>]*type="search"/);
  assert.ok(markup.includes('name="q"'));
  assert.ok(markup.includes('placeholder="Buscar por herramienta, marca o trabajo"'));
  assert.match(markup, /type="submit"[^>]*aria-label="Buscar"|aria-label="Buscar"[^>]*type="submit"/);

  assert.match(markup, /aria-label="Carrito"/);
  assert.match(markup, /data-cart-item-count="3"[^>]*>3</);
  assert.ok(markup.includes(">Carrito</span>"));

  const renderedHrefs = hrefs(markup);
  assert.ok(renderedHrefs.includes("/auth/login"));
  assert.ok(renderedHrefs.includes("/auth/register"));

  for (const entry of FG_PRESENTATION.nav) {
    assert.ok(renderedHrefs.includes(entry.href), `nav keeps ${entry.href}`);
    assert.ok(markup.includes(entry.label), `nav keeps ${entry.label}`);
  }

  for (const forbidden of FORBIDDEN_HREFS) {
    assert.ok(!renderedHrefs.includes(forbidden), `must not render ${forbidden}`);
  }
  assert.doesNotMatch(markup, /aria-label="Favoritos"|>Favoritos<|Favorito|\bMarcas\b|Envíos y retiros|Nuestro local/i);

  assert.equal(fgHeaderModule.buildFgCatalogSearchHref("taladro 20V"), "/coleccion?q=taladro%2020V");
  assert.equal(fgHeaderModule.buildFgCatalogSearchHref("  sierra circular  "), "/coleccion?q=sierra%20circular");
  assert.equal(fgHeaderModule.buildFgCatalogSearchHref("   "), "/coleccion");
  assert.equal(fgHeaderModule.buildFgCatalogSearchHref(""), "/coleccion");
});

test("FG V2 header keeps logged-in account menu/sign-out and mobile menu only valid destinations", () => {
  const closed = renderHeader({
    presentation: FG_PRESENTATION,
    brand: "fg",
    auth: CLIENTE,
  });
  assert.doesNotMatch(closed.markup, /data-fg-mobile-menu/);
  assert.match(closed.markup, /aria-label="Menú"/);

  const opened = renderHeader({
    presentation: FG_PRESENTATION,
    brand: "fg",
    auth: CLIENTE,
    openMenus: true,
    cartItemCount: 2,
  });

  assert.match(opened.markup, /Ana Cliente/);
  assert.match(opened.markup, /Salir/);
  assert.ok(hrefs(opened.markup).includes("/mi-cuenta"));
  assert.match(opened.markup, /data-cart-item-count="2"[^>]*>2</);
  for (const forbidden of FORBIDDEN_HREFS) {
    assert.ok(!hrefs(opened.markup).includes(forbidden), `logged-in header must not render ${forbidden}`);
  }

  const mobileBlock = opened.markup.match(
    /<div[^>]*data-fg-mobile-menu="true"[^>]*>[\s\S]*?<\/div>/,
  );
  assert.ok(mobileBlock, "open mobile menu renders a panel");
  assert.deepEqual(
    hrefs(mobileBlock[0]),
    FG_PRESENTATION.nav.map((entry) => entry.href),
    "mobile menu exposes exactly the functional presentation destinations",
  );
  assert.match(mobileBlock[0], /aria-label="Menú móvil"/);
});

test("FG V2 header hides Categorías in desktop and mobile menus unless categories are reported", () => {
  const renderApplied = (hasCategories, openMenus) =>
    withLoader({ openMenus }, () => {
      const { renderToStaticMarkup } = require("react-dom/server");
      const { applyPresentationFeatures, FG_V2_PRESENTATION } = require(FILES.presentation);
      const { PresentationProvider } = require(FILES.presentationContext);
      const { BrandProvider } = require(FILES.brandContext);
      const brandModule = require(FILES.brand);
      const Header = require(FILES.header).default;
      const presentation = applyPresentationFeatures(FG_V2_PRESENTATION, { hasCategories });
      return renderToStaticMarkup(
        React.createElement(
          BrandProvider,
          { brand: brandModule.FG_BRAND_SEED },
          React.createElement(
            PresentationProvider,
            { presentation },
            React.createElement(Header),
          ),
        ),
      );
    });

  const hidden = renderApplied(undefined, true);
  assert.ok(!hidden.includes("Categorías"));
  assert.ok(!hidden.includes("/#categorias"));
  assert.ok(hidden.includes("Todos los productos"));
  const hiddenMobile = hidden.match(
    /<div[^>]*data-fg-mobile-menu="true"[^>]*>[\s\S]*?<\/div>/,
  );
  assert.ok(hiddenMobile, "mobile menu renders without categories");
  assert.ok(!hrefs(hiddenMobile[0]).includes("/#categorias"));
  assert.ok(hrefs(hiddenMobile[0]).includes("/coleccion"));

  const shown = renderApplied(true, true);
  assert.ok(shown.includes("Categorías"));
  assert.ok(hrefs(shown).includes("/#categorias"));
  const shownMobile = shown.match(
    /<div[^>]*data-fg-mobile-menu="true"[^>]*>[\s\S]*?<\/div>/,
  );
  assert.ok(shownMobile, "mobile menu renders with categories");
  assert.ok(hrefs(shownMobile[0]).includes("/#categorias"));
});

test("without FG presentation (Raeyz/neutral) Header keeps the current markup untouched", () => {
  const raeyz = renderHeader({ presentation: null, brand: "raeyz" });
  const neutral = renderHeader({ presentation: null, brand: null });
  const noProvider = renderHeader({
    includePresentationProvider: false,
    brand: "raeyz",
  });

  assert.equal(raeyz.markup, noProvider.markup, "null presentation is identical to no provider");
  assert.match(raeyz.markup, /alt="Logo Raeyz"/);
  assert.match(raeyz.markup, /src="\/images\/logo\.PNG"/);
  assert.ok(!neutral.markup.includes("<img"));

  for (const { markup } of [raeyz, neutral]) {
    assert.match(markup, /class="bg-background text-text p-4 font-raleway"/);
    assert.match(markup, /aria-label="Toggle menu"/);
    assert.match(
      markup,
      /class="[^"]*text-text[^"]*"[^>]*aria-label="Toggle menu"|aria-label="Toggle menu"[^>]*class="[^"]*text-text/,
    );
    assert.ok(!markup.includes("data-fg-v2"));
    assert.ok(!markup.includes("Entrega a domicilio"));
    assert.ok(!markup.includes("Santos Errandonea"));
    assert.ok(!markup.includes("Todos los productos"));
    assert.ok(!markup.includes("/#categorias"));
    assert.ok(!markup.includes("/images/fg-logo.png"));

    const renderedHrefs = hrefs(markup);
    for (const expected of ["/", "/coleccion", "/nosotros", "/contacto", "/auth/login", "/auth/register"]) {
      assert.ok(renderedHrefs.includes(expected), `current header keeps ${expected}`);
    }
    for (const forbidden of FORBIDDEN_HREFS) {
      assert.ok(!renderedHrefs.includes(forbidden), `current header must not render ${forbidden}`);
    }
  }
});

test("filterStorefrontProducts normalizes accents, requires every token and keeps empty searches unchanged", () => {
  const { filterStorefrontProducts, normalizeStorefrontSearchTerm } = loadCatalogModule();
  const products = [
    {
      producto_id: "a",
      empresa_id: "empresa-a",
      nombre: "Taladro inalámbrico 20 V",
      marca: "INGCO",
      descripcion: "Mandril de 10 mm",
    },
    {
      producto_id: "b",
      empresa_id: "empresa-a",
      nombre: "Sierra circular 185 mm",
      marca: "Husqvarna",
      descripcion: "Corte de madera",
    },
    {
      producto_id: "c",
      empresa_id: "empresa-a",
      nombre: "Pintura látex acrílica",
      marca: "Vitro",
      descripcion: null,
    },
  ];

  assert.equal(filterStorefrontProducts(products, ""), products);
  assert.equal(filterStorefrontProducts(products, "   "), products);
  assert.equal(filterStorefrontProducts(products, null), products);
  assert.equal(filterStorefrontProducts(products, undefined), products);

  assert.deepEqual(
    filterStorefrontProducts(products, "INALAMBRICO").map((p) => p.producto_id),
    ["a"],
  );
  assert.deepEqual(
    filterStorefrontProducts(products, "latex acrilica").map((p) => p.producto_id),
    ["c"],
  );
  assert.deepEqual(
    filterStorefrontProducts(products, "  taladro   ingco   10 mm ").map((p) => p.producto_id),
    ["a"],
  );
  assert.deepEqual(
    filterStorefrontProducts(products, "sierra de madera").map((p) => p.producto_id),
    ["b"],
  );
  assert.deepEqual(filterStorefrontProducts(products, "taladro husqvarna"), []);
  assert.deepEqual(filterStorefrontProducts(products, "motosierra"), []);
  assert.equal(products.length, 3, "input array is never mutated");

  assert.equal(normalizeStorefrontSearchTerm("  ÁÉÍÓÚ Ü Ñ  "), "aeiou u n");
  assert.equal(normalizeStorefrontSearchTerm(null), "");
  assert.equal(normalizeStorefrontSearchTerm(undefined), "");
  assert.deepEqual(
    filterStorefrontProducts(products, "  LÁTEX   ACRÍLICA ").map((p) => p.producto_id),
    ["c"],
  );
  assert.deepEqual(
    filterStorefrontProducts(products, "ACRILICA latex").map((p) => p.producto_id),
    ["c"],
  );
  assert.deepEqual(
    filterStorefrontProducts(products, "taladro INALAMBRICO 20 V").map((p) => p.producto_id),
    ["a"],
  );
  assert.deepEqual(filterStorefrontProducts(products, "ÑANDÚ"), []);

  // Scope isolation: the helper filters only the array it receives (the
  // products already scoped to one company); another company's products never leak.
  const companyA = [
    { producto_id: "a1", empresa_id: "empresa-a", nombre: "Taladro A", descripcion: "Llave de impacto" },
  ];
  const companyB = [
    { producto_id: "b1", empresa_id: "empresa-b", nombre: "Taladro B", descripcion: "Motosierra" },
  ];
  assert.deepEqual(
    filterStorefrontProducts(companyA, "taladro").map((p) => p.producto_id),
    ["a1"],
  );
  assert.deepEqual(
    filterStorefrontProducts(companyA, "motosierra").map((p) => p.producto_id),
    [],
  );
  assert.deepEqual(
    filterStorefrontProducts(companyB, "taladro").map((p) => p.empresa_id),
    ["empresa-b"],
  );
});

test("FG V2 header CSS keeps prototype metrics and brand token colors", () => {
  const css = fs.readFileSync(FILES.fgCss, "utf8");
  for (const needle of [
    "background: #181818;",
    "height: 35px;",
    "width: min(91%, 1250px);",
    "height: 92px;",
    "width: 139px;",
    "height: 70px;",
    "width: 55px;",
    "height: 47px;",
    "height: 48px;",
    "border-top: 1px solid #eee;",
    "border-right: 1px solid #ddd;",
    "margin-left: auto;",
    "max-width: 920px",
    "max-width: 720px",
    "width: 100px;",
    "height: 52px;",
    "width: 47px;",
    "height: 41px;",
    "var(--color-primary)",
    "var(--color-on-primary)",
  ]) {
    assert.ok(css.includes(needle), `CSS must keep ${needle}`);
  }
  assert.ok(!/body\s*\{|:root\s*\{/.test(css), "CSS module must not define global selectors");
});
