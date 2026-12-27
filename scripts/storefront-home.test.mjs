import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const FG_ID = "34f72f79-8a9c-44a9-aa4f-a881a354f3a2";
const RAEYZ_ID = "669feff4-52e4-4d84-9728-1336d6eb3fed";
const OTHER_ID = "11111111-1111-4111-8111-111111111111";

const FG_DESCRIPTION =
  "Encontrá herramientas eléctricas y manuales, equipos de jardín, pintura y accesorios en FG. Consultá por entrega a domicilio o retiro en el local.";

const SRC_ROOT = new URL("../src/", import.meta.url).pathname;
const FILES = {
  index: new URL("../src/pages/index.tsx", import.meta.url).pathname,
  homeLayout: new URL("../src/components/ui/HomeLayout.tsx", import.meta.url).pathname,
  rayz: new URL("../src/components/ui/RayzSection.tsx", import.meta.url).pathname,
  storefrontHome: new URL("../src/lib/storefrontHome.ts", import.meta.url).pathname,
  homes: new URL("../src/storefront/homes.ts", import.meta.url).pathname,
  storefrontCatalog: new URL("../src/lib/storefrontCatalog.ts", import.meta.url).pathname,
  brand: new URL("../src/lib/storeBrand.ts", import.meta.url).pathname,
  brandContext: new URL("../src/lib/brandContext.tsx", import.meta.url).pathname,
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
      return {
        useRouter: () => ({
          pathname: "/",
          query: {},
          isReady: true,
          push() {},
          replace() {},
        }),
      };
    }
    if (id.includes("lib/supabaseServer")) {
      return { supabaseServer: options?.supabaseServer ?? createFakeSupabaseServer() };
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

  try {
    clearSrcModules();
    const result = load();
    if (result && typeof result.then === "function") {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

function createFakeSupabaseServer({
  hosts = new Map(),
  brandRows = new Map(),
  rows = {},
} = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      const filters = {};
      const call = { table, filters };
      calls.push(call);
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
            const empresaId = hosts.get(filters.hostname);
            return { data: empresaId ? { empresa_id: empresaId } : null, error: null };
          }
          if (table === "empresa_marca") {
            return { data: brandRows.get(filters.empresa_id) ?? null, error: null };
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
          async createSignedUrl(path) {
            return { data: { signedUrl: `signed:${path}` }, error: null };
          },
        };
      },
    },
  };
}

function renderTree(element) {
  return renderToStaticMarkup(element);
}

function renderWithBrand(brandModule, brand, Component, props) {
  const { BrandProvider } = require(FILES.brandContext);
  return renderTree(
    React.createElement(
      BrandProvider,
      { brand },
      React.createElement(Component, props),
    ),
  );
}

function fgBrand(brandModule) {
  return {
    ...brandModule.NEUTRAL_BRAND,
    name: "FG | La Casa de la Herramienta",
    description: FG_DESCRIPTION,
    heroPath: "/images/fg-hero.webp",
    version: 1,
  };
}

function fgProducts() {
  return [
    {
      producto_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      nombre: "Taladro FG",
      descripcion: "Inalámbrico",
      precio: 150,
      stock_efectivo: 5,
      usa_variantes: false,
      variantes: [],
      imagen_url: null,
      estado: "published",
      empresa_id: FG_ID,
    },
    {
      producto_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      nombre: "Manguera FG",
      descripcion: "Jardín",
      precio: 40,
      stock_efectivo: 3,
      usa_variantes: false,
      variantes: [],
      imagen_url: null,
      estado: "published",
      empresa_id: FG_ID,
    },
    {
      producto_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      nombre: "Sin stock FG",
      descripcion: null,
      precio: 20,
      stock_efectivo: 0,
      usa_variantes: false,
      variantes: [],
      imagen_url: null,
      estado: "published",
      empresa_id: FG_ID,
    },
    {
      producto_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      nombre: "Borrador FG",
      descripcion: null,
      precio: 30,
      stock_efectivo: 9,
      usa_variantes: false,
      variantes: [],
      imagen_url: null,
      estado: "draft",
      empresa_id: FG_ID,
    },
  ];
}

function fgCategories() {
  return [
    { categoria_id: "e1111111-1111-4111-8111-111111111111", nombre: "Herramientas eléctricas", empresa_id: FG_ID },
    { categoria_id: "e2222222-2222-4222-8222-222222222222", nombre: "Jardín", empresa_id: FG_ID },
  ];
}

test("FG home renders the manifest hero, real categories and featured products only", async () => {
  await withLoader({}, () => {
    const brandModule = require(FILES.brand);
    const { resolveStorefrontHome } = require(FILES.storefrontHome);
    const HomeLayout = require(FILES.homeLayout).default;

    const home = resolveStorefrontHome(FG_ID);
    assert.equal(home.blocks[0].kind, "hero");
    assert.equal(home.blocks[0].title, "Herramientas para tu taller y tu obra");
    assert.equal(home.blocks[0].subtitle, FG_DESCRIPTION);
    assert.equal(home.blocks[0].ctaLabel, "Ver catálogo");
    assert.equal(home.blocks[0].ctaHref, "/coleccion");
    assert.equal(home.blocks[0].image, "/images/fg-hero.webp");

    const markup = renderWithBrand(
      brandModule,
      fgBrand(brandModule),
      HomeLayout,
      {
        home,
        empresaId: FG_ID,
        productos: [
          ...fgProducts(),
          {
            producto_id: "99999999-9999-4999-8999-999999999999",
            nombre: "Producto Ajeno Raeyz",
            descripcion: null,
            precio: 99,
            stock_efectivo: 9,
            usa_variantes: false,
            variantes: [],
            imagen_url: null,
            estado: "published",
            empresa_id: RAEYZ_ID,
          },
        ],
        categorias: [
          ...fgCategories(),
          {
            categoria_id: "e9999999-9999-4999-8999-999999999999",
            nombre: "Categoría Ajena Raeyz",
            empresa_id: RAEYZ_ID,
          },
        ],
      },
    );

    assert.ok(markup.includes("Herramientas para tu taller y tu obra"));
    assert.ok(markup.includes(FG_DESCRIPTION));
    assert.ok(markup.includes('src="/images/fg-hero.webp"'));
    assert.ok(markup.includes("Ver catálogo"));
    assert.ok(markup.includes('href="/coleccion"'));
    assert.ok(markup.includes("Herramientas eléctricas"));
    assert.ok(markup.includes("Jardín"));
    assert.ok(markup.includes("Taladro FG"));
    assert.ok(markup.includes("Manguera FG"));
    assert.ok(!markup.includes("Sin stock FG"));
    assert.ok(!markup.includes("Borrador FG"));
    assert.ok(!markup.includes("Producto Ajeno Raeyz"));
    assert.ok(!markup.includes("Categoría Ajena Raeyz"));
  });
});

test("isolation: foreign ids/categories are discarded and unknown companies stay neutral", async () => {
  await withLoader({}, () => {
    const brandModule = require(FILES.brand);
    const {
      DEFAULT_NEUTRAL_HOME,
      resolveStorefrontHome,
      selectFeaturedProducts,
      selectCategories,
    } = require(FILES.storefrontHome);
    const HomeLayout = require(FILES.homeLayout).default;

    const neutral = resolveStorefrontHome(OTHER_ID);
    assert.deepEqual(neutral, DEFAULT_NEUTRAL_HOME);
    assert.equal(resolveStorefrontHome("fg.test"), DEFAULT_NEUTRAL_HOME);
    const serializedNeutral = JSON.stringify(neutral).toLowerCase();
    assert.ok(!serializedNeutral.includes("raeyz"));
    assert.ok(!serializedNeutral.includes("fg"));
    assert.ok(!serializedNeutral.includes("/images/"));

    const neutralMarkup = renderWithBrand(
      brandModule,
      brandModule.NEUTRAL_BRAND,
      HomeLayout,
      {
        home: neutral,
        empresaId: OTHER_ID,
        productos: fgProducts(),
        categorias: fgCategories(),
      },
    );
    assert.ok(neutralMarkup.includes("Bienvenidx a Tienda"));
    assert.ok(!neutralMarkup.toLowerCase().includes("raeyz"));
    assert.ok(!neutralMarkup.includes("Herramientas para tu taller y tu obra"));
    assert.ok(!neutralMarkup.includes("Taladro FG"));

    const products = [
      ...fgProducts(),
      {
        producto_id: "99999999-9999-4999-8999-999999999999",
        nombre: "Producto Ajeno Raeyz",
        descripcion: null,
        precio: 99,
        stock_efectivo: 9,
        usa_variantes: false,
        variantes: [],
        imagen_url: null,
        estado: "published",
        empresa_id: RAEYZ_ID,
      },
    ];
    const selected = selectFeaturedProducts(FG_ID, products, {
      productoIds: [
        "99999999-9999-4999-8999-999999999999",
        "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        "missing-id",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      ],
    });
    assert.deepEqual(
      selected.map((producto) => producto.nombre),
      ["Manguera FG", "Taladro FG"],
      "foreign, missing and out-of-stock products are discarded while keeping requested order",
    );

    const categories = selectCategories(FG_ID, [
      ...fgCategories(),
      {
        categoria_id: "e9999999-9999-4999-8999-999999999999",
        nombre: "Categoría Ajena Raeyz",
        empresa_id: RAEYZ_ID,
      },
    ]);
    assert.deepEqual(
      categories.map((categoria) => categoria.nombre),
      ["Herramientas eléctricas", "Jardín"],
    );
  });
});

test("Raeyz home reproduces exactly the current static home and stays empty", async () => {
  await withLoader({}, () => {
    const brandModule = require(FILES.brand);
    const { resolveStorefrontHome } = require(FILES.storefrontHome);
    const HomeLayout = require(FILES.homeLayout).default;
    const RayzSection = require(FILES.rayz).default;
    const { BrandProvider } = require(FILES.brandContext);
    const raeyzBrand = brandModule.RAEYZ_BRAND_SEED;

    const home = resolveStorefrontHome(RAEYZ_ID);
    assert.deepEqual(home.blocks[0], { kind: "hero" });
    assert.equal(home.blocks[1].kind, "featured");
    assert.equal(home.blocks[1].title, "Productos Destacados");
    assert.deepEqual(home.blocks[1].productoIds, []);

    const expectedLegacyMarkup = renderTree(
      React.createElement(
        BrandProvider,
        { brand: raeyzBrand },
        React.createElement(
          React.Fragment,
          null,
          React.createElement(RayzSection),
          React.createElement(
            "section",
            { className: "py-16 px-4" },
            React.createElement(
              "div",
              { className: "container mx-auto" },
              React.createElement(
                "h2",
                { className: "text-3xl font-bold mb-10 text-center font-raleway" },
                "Productos Destacados",
              ),
            ),
          ),
        ),
      ),
    );

    const markup = renderWithBrand(brandModule, raeyzBrand, HomeLayout, {
      home,
      empresaId: RAEYZ_ID,
      productos: [
        {
          producto_id: "99999999-9999-4999-8999-999999999999",
          nombre: "Producto Raeyz",
          descripcion: null,
          precio: 99,
          stock_efectivo: 9,
          usa_variantes: false,
          variantes: [],
          imagen_url: null,
          estado: "published",
          empresa_id: RAEYZ_ID,
        },
      ],
      categorias: [],
    });

    assert.equal(markup, expectedLegacyMarkup);
    assert.ok(markup.includes("Bienvenidx a Raeyz"));
    assert.ok(markup.includes('src="/images/obra.png"'));
    assert.ok(markup.includes("Raeyz ecommerce storefront"));
    assert.ok(markup.includes("Ver colección"));
    assert.ok(markup.includes("Productos Destacados"));
    assert.ok(!markup.includes("Producto Raeyz"));
  });
});

test("featured without stock, empty selection and unsafe links are handled safely", async () => {
  await withLoader({}, () => {
    const brandModule = require(FILES.brand);
    const {
      isInternalHref,
      selectFeaturedProducts,
    } = require(FILES.storefrontHome);
    const HomeLayout = require(FILES.homeLayout).default;

    assert.equal(isInternalHref("/coleccion"), true);
    assert.equal(isInternalHref("https://evil.example/x"), false);
    assert.equal(isInternalHref("//evil.example/x"), false);
    assert.equal(isInternalHref("javascript:alert(1)"), false);
    assert.equal(isInternalHref("coleccion"), false);

    const available = selectFeaturedProducts(FG_ID, fgProducts(), { limit: 10 });
    assert.deepEqual(
      available.map((producto) => producto.nombre),
      ["Taladro FG", "Manguera FG"],
    );

    const markup = renderWithBrand(
      brandModule,
      brandModule.NEUTRAL_BRAND,
      HomeLayout,
      {
        home: {
          blocks: [
            {
              kind: "hero",
              title: "Hero inseguro",
              ctaLabel: "Ir",
              ctaHref: "https://evil.example/x",
            },
            {
              kind: "featured",
              title: "Productos Destacados",
              productoIds: [],
            },
            {
              kind: "catalogCta",
              label: "Catálogo",
              href: "javascript:alert(1)",
            },
          ],
        },
        empresaId: FG_ID,
        productos: fgProducts(),
        categorias: [],
      },
    );

    assert.ok(markup.includes("Hero inseguro"));
    assert.ok(markup.includes("Productos Destacados"));
    assert.ok(!markup.includes("https://evil.example"));
    assert.ok(!markup.includes("javascript:"));
    assert.ok(markup.includes('href="/coleccion"'));
    assert.ok(!markup.includes("Taladro FG"));
  });
});

test("SSR / resolves tenant from host, isolates fixtures by company and 404s unknown hosts", async () => {
  const fgProduct = {
    id: "a1111111-1111-4111-8111-111111111111",
    nombre: "Taladro FG",
    descripcion: "Inalámbrico",
    precio: 150,
    estado: "published",
    stock: 5,
    empresa_id: FG_ID,
  };
  const fgNoStock = {
    id: "a2222222-2222-4222-8222-222222222222",
    nombre: "Sin stock FG",
    descripcion: null,
    precio: 20,
    estado: "published",
    stock: 0,
    empresa_id: FG_ID,
  };
  const raeyzProduct = {
    id: "b1111111-1111-4111-8111-111111111111",
    nombre: "Producto Raeyz",
    descripcion: null,
    precio: 99,
    estado: "published",
    stock: 9,
    empresa_id: RAEYZ_ID,
  };
  const otherProduct = {
    id: "c1111111-1111-4111-8111-111111111111",
    nombre: "Producto Otra Tienda",
    descripcion: null,
    precio: 50,
    estado: "published",
    stock: 4,
    empresa_id: OTHER_ID,
  };

  const server = createFakeSupabaseServer({
    hosts: new Map([
      ["fg.test", FG_ID],
      ["raeyz.test", RAEYZ_ID],
      ["otra.test", OTHER_ID],
    ]),
    brandRows: new Map([
      [
        FG_ID,
        {
          nombre: "FG | La Casa de la Herramienta",
          descripcion: FG_DESCRIPTION,
          logo_path: null,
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
      ],
    ]),
    rows: {
      producto: [fgProduct, fgNoStock, raeyzProduct, otherProduct],
      producto_stock_resumen: [
        { producto_id: fgProduct.id, stock_total: 5, usa_variantes: false },
        { producto_id: fgNoStock.id, stock_total: 0, usa_variantes: false },
        { producto_id: raeyzProduct.id, stock_total: 9, usa_variantes: false },
        { producto_id: otherProduct.id, stock_total: 4, usa_variantes: false },
      ],
      producto_variante: [],
      imagen_producto: [],
      categoria: [
        {
          id: "d1111111-1111-4111-8111-111111111111",
          nombre: "Herramientas eléctricas",
          empresa_id: FG_ID,
        },
        {
          id: "d2222222-2222-4222-8222-222222222222",
          nombre: "Categoría Ajena Raeyz",
          empresa_id: RAEYZ_ID,
        },
        {
          id: "d3333333-3333-4333-8333-333333333333",
          nombre: "Categoría Otra Tienda",
          empresa_id: OTHER_ID,
        },
      ],
    },
  });

  await withLoader({ supabaseServer: server }, async () => {
    const HomeModule = require(FILES.index);
    const HomePage = HomeModule.default;
    const getServerSideProps = HomeModule.getServerSideProps;
    const brandModule = require(FILES.brand);
    const contextFor = (host) => ({
      req:
        host === undefined
          ? { headers: {}, rawHeaders: [] }
          : { headers: { host }, rawHeaders: ["Host", host] },
      res: {
        statusCode: 200,
        headers: {},
        setHeader(name, value) {
          this.headers[name] = value;
        },
      },
      query: {},
    });

    const fgResult = await getServerSideProps(contextFor("fg.test"));
    assert.equal(fgResult.props.empresaId, FG_ID);
    assert.deepEqual(
      fgResult.props.productos.map((producto) => producto.nombre).sort(),
      ["Sin stock FG", "Taladro FG"],
    );
    assert.deepEqual(
      fgResult.props.categorias.map((categoria) => categoria.nombre),
      ["Herramientas eléctricas"],
    );
    assert.ok(!JSON.stringify(fgResult.props).includes("Producto Raeyz"));
    assert.ok(!JSON.stringify(fgResult.props).includes("Categoría Ajena Raeyz"));

    const fgMarkup = renderWithBrand(
      brandModule,
      fgResult.props.brand,
      HomePage,
      fgResult.props,
    );
    assert.ok(fgMarkup.includes("Herramientas para tu taller y tu obra"));
    assert.ok(fgMarkup.includes('src="/images/fg-hero.webp"'));
    assert.ok(fgMarkup.includes("Ver catálogo"));
    assert.ok(fgMarkup.includes('href="/coleccion"'));
    assert.ok(fgMarkup.includes("Taladro FG"));
    assert.ok(fgMarkup.includes("Herramientas eléctricas"));
    assert.ok(!fgMarkup.includes("Sin stock FG"));
    assert.ok(!fgMarkup.includes("Producto Raeyz"));
    assert.ok(!fgMarkup.includes("Categoría Ajena Raeyz"));

    const raeyzResult = await getServerSideProps(contextFor("raeyz.test"));
    assert.equal(raeyzResult.props.empresaId, RAEYZ_ID);
    const raeyzMarkup = renderWithBrand(
      brandModule,
      raeyzResult.props.brand,
      HomePage,
      raeyzResult.props,
    );
    assert.ok(raeyzMarkup.includes("Bienvenidx a Raeyz"));
    assert.ok(raeyzMarkup.includes('src="/images/obra.png"'));
    assert.ok(raeyzMarkup.includes("Productos Destacados"));
    assert.ok(!raeyzMarkup.includes("Producto Raeyz"));

    const otherResult = await getServerSideProps(contextFor("otra.test"));
    const otherMarkup = renderWithBrand(
      brandModule,
      otherResult.props.brand,
      HomePage,
      otherResult.props,
    );
    assert.ok(otherMarkup.includes("Bienvenidx a Tienda"));
    assert.ok(!otherMarkup.toLowerCase().includes("raeyz"));
    assert.ok(!otherMarkup.includes("Herramientas para tu taller y tu obra"));
    assert.ok(!otherMarkup.includes("Producto Otra Tienda"));
    assert.ok(!otherMarkup.includes("Categoría Otra Tienda"));

    const unknown = await getServerSideProps(contextFor("unknown.test"));
    assert.deepEqual(unknown, { notFound: true });
  });
});
