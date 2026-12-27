import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const fs = require("node:fs");
const ts = require("typescript");

const ADMIN_LAYOUT_FILE = new URL("../src/components/layout/AdminLayout.tsx", import.meta.url).pathname;
const SIDEBAR_FILE = new URL("../src/components/layout/panel/Sidebar.tsx", import.meta.url).pathname;
const NAVBAR_FILE = new URL("../src/components/layout/panel/Navbar.tsx", import.meta.url).pathname;
const CAPABILITIES_FILE = new URL("../src/lib/panelRouteCapabilities.ts", import.meta.url).pathname;
const BRAND_CONTEXT_FILE = new URL("../src/lib/brandContext.tsx", import.meta.url).pathname;
const STORE_BRAND_FILE = new URL("../src/lib/storeBrand.ts", import.meta.url).pathname;
const GLOBALS_CSS_FILE = new URL("../src/styles/globals.css", import.meta.url).pathname;

const validAuth = (role = "admin") => ({
  loading: false,
  sessionUser: { id: "auth-user", email: "auth@example.com" },
  dbUser: {
    supabase_uid: "auth-user",
    nombre: "Auth User",
    rol: role,
    empresa_id: "empresa-a",
  },
});

function loadSource(module, filename) {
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

function withLoader({ auth = validAuth(), pathname = "/panel" }, load) {
  const originalLoad = Module._load;
  const originalTs = Module._extensions[".ts"];
  const originalTsx = Module._extensions[".tsx"];
  const React = require("react");
  const router = { pathname, replace() {} };

  Module._extensions[".ts"] = loadSource;
  Module._extensions[".tsx"] = loadSource;
  Module._load = function (id, parent, isMain) {
    if (id === "react") return React;
    if (id === "next/router") return { useRouter: () => router };
    if (id === "next/link") {
      return function Link({ href, children, ...props }) {
        return React.createElement("a", { href, ...props }, children);
      };
    }
    if (id.includes("context/AuthContext")) return { useAuth: () => auth };
    return originalLoad.call(this, id, parent, isMain);
  };

  try {
    for (const filename of [
      ADMIN_LAYOUT_FILE,
      SIDEBAR_FILE,
      NAVBAR_FILE,
      CAPABILITIES_FILE,
      BRAND_CONTEXT_FILE,
      STORE_BRAND_FILE,
    ]) {
      delete require.cache[filename];
    }
    return load({ React });
  } finally {
    Module._load = originalLoad;
    Module._extensions[".ts"] = originalTs;
    Module._extensions[".tsx"] = originalTsx;
  }
}

function brandSeeds() {
  return withLoader({}, () => {
    const storeBrand = require(STORE_BRAND_FILE);
    return { fg: storeBrand.FG_BRAND_SEED, raeyz: storeBrand.RAEYZ_BRAND_SEED };
  });
}

function renderComponent(file, brandConfig, props, auth) {
  return withLoader({ auth }, ({ React }) => {
    const { renderToStaticMarkup } = require("react-dom/server");
    const { BrandProvider } = require(BRAND_CONTEXT_FILE);
    const Component = require(file).default;
    const tree = React.createElement(Component, props);
    return renderToStaticMarkup(
      brandConfig
        ? React.createElement(BrandProvider, { brand: brandConfig }, tree)
        : tree,
    );
  });
}

test("panel sidebar and layout render the host brand, never Raeyz on FG", () => {
  const { fg, raeyz } = brandSeeds();

  const fgSidebar = renderComponent(SIDEBAR_FILE, fg, {}, validAuth());
  assert.match(fgSidebar, /FG \| La Casa de la Herramienta/);
  assert.match(fgSidebar, /panel-sidebar-nav/);
  assert.doesNotMatch(fgSidebar, /raeyz/i);
  assert.doesNotMatch(fgSidebar.toLowerCase(), /#e30b13/);

  const raeyzSidebar = renderComponent(SIDEBAR_FILE, raeyz, {}, validAuth());
  assert.match(raeyzSidebar, /Raeyz/);
  assert.doesNotMatch(raeyzSidebar, /FG \| La Casa de la Herramienta/);

  const fgLayout = renderComponent(ADMIN_LAYOUT_FILE, fg, {}, validAuth());
  assert.match(fgLayout, /FG \| La Casa de la Herramienta/);
  assert.match(fgLayout, /Protected|data-navbar|Abrir menú/);
  assert.match(fgLayout, /aria-label="Abrir menú"/);
  assert.doesNotMatch(fgLayout, /raeyz/i);
  assert.doesNotMatch(fgLayout.toLowerCase(), /#e30b13/);

  const raeyzLayout = renderComponent(ADMIN_LAYOUT_FILE, raeyz, {}, validAuth());
  assert.match(raeyzLayout, /Raeyz/);
  assert.doesNotMatch(raeyzLayout, /FG \| La Casa de la Herramienta/);

  const fgLoading = renderComponent(
    ADMIN_LAYOUT_FILE,
    fg,
    {},
    { ...validAuth(), loading: true },
  );
  assert.match(fgLoading, /FG \| La Casa de la Herramienta Admin/);
  assert.match(fgLoading, /Cargando panel/);
  assert.doesNotMatch(fgLoading, /raeyz/i);

  const raeyzLoading = renderComponent(
    ADMIN_LAYOUT_FILE,
    raeyz,
    {},
    { ...validAuth(), loading: true },
  );
  assert.match(raeyzLoading, /Raeyz Admin/);
});

test("panel components no longer read the store name from instanceConfig", () => {
  const sources = [ADMIN_LAYOUT_FILE, SIDEBAR_FILE, NAVBAR_FILE].map((file) =>
    fs.readFileSync(file, "utf8"),
  );
  for (const source of sources) {
    assert.doesNotMatch(source, /instanceConfig\.store/);
    assert.doesNotMatch(source, /from ["']\.\.\/.*config\/instance["']/);
  }
  const adminLayout = sources[0];
  assert.doesNotMatch(adminLayout.toLowerCase(), /#e30b13/);
  assert.doesNotMatch(adminLayout, /#EEECE1/i);
});

test("panel shell includes a mobile drawer toggle, overlay, close action and same links", () => {
  const adminLayout = fs.readFileSync(ADMIN_LAYOUT_FILE, "utf8");
  const sidebar = fs.readFileSync(SIDEBAR_FILE, "utf8");
  const navbar = fs.readFileSync(NAVBAR_FILE, "utf8");

  assert.match(adminLayout, /useState\(false\)/);
  assert.match(adminLayout, /rz-panel-overlay/);
  assert.match(adminLayout, /setMobileNavOpen\(false\)/);
  assert.match(adminLayout, /<PanelSidebar open=\{mobileNavOpen\} onClose=\{closeMobileNav\}/);
  assert.match(adminLayout, /<PanelNavbar[\s\S]*onOpenMobileNav=/);

  assert.match(navbar, /aria-label="Abrir menú"/);
  assert.match(navbar, /rz-panel-mobile-toggle/);
  assert.match(navbar, /aria-controls="panel-sidebar-nav"/);

  assert.match(sidebar, /rz-sidebar--open/);
  assert.match(sidebar, /onClose/);
  assert.match(sidebar, /aria-label="Cerrar menú de navegación"/);

  const { fg } = brandSeeds();
  const openSidebar = withLoader({}, ({ React }) => {
    const { renderToStaticMarkup } = require("react-dom/server");
    const { BrandProvider } = require(BRAND_CONTEXT_FILE);
    const Sidebar = require(SIDEBAR_FILE).default;
    return renderToStaticMarkup(
      React.createElement(
        BrandProvider,
        { brand: fg },
        React.createElement(Sidebar, { open: true, onClose() {} }),
      ),
    );
  });
  assert.match(openSidebar, /rz-sidebar--open/);
  assert.match(openSidebar, /aria-label="Cerrar menú de navegación"/);
  for (const href of ["/panel", "/panel/productos", "/panel/categorias", "/panel/pedidos", "/panel/payments"]) {
    assert.ok(openSidebar.includes(`href="${href}"`), href);
  }
});

test("new panel responsive CSS is scoped to .rz-panel and leaves storefront rules alone", () => {
  const css = fs.readFileSync(GLOBALS_CSS_FILE, "utf8");
  const marker = "/* === Panel responsive";
  const start = css.indexOf(marker);
  assert.ok(start >= 0, "panel responsive block must exist");
  const block = css.slice(start);

  assert.match(block, /@media \(max-width: 767px\)/);
  assert.match(block, /\.rz-panel \.rz-sidebar\s*\{[\s\S]*transform:\s*translateX\(-100%\)/);
  assert.match(block, /\.rz-panel \.rz-sidebar--open\s*\{[\s\S]*transform:\s*translateX\(0\)/);
  assert.match(block, /\.rz-panel \.rz-panel-overlay\s*\{/);
  assert.match(block, /\.rz-panel \.rz-panel-mobile-toggle\s*\{/);

  // Every selector in the added block must be scoped to the panel namespace.
  const selectors = block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.endsWith("{"))
    .map((line) => line.slice(0, -1).trim())
    .filter((selector) => !selector.startsWith("@"));
  assert.ok(selectors.length > 0);
  for (const selector of selectors) {
    for (const part of selector.split(",")) {
      assert.ok(part.trim().startsWith(".rz-panel"), `unscoped selector: ${selector}`);
    }
  }

  // Storefront styles are not redefined by the new block.
  assert.doesNotMatch(block, /Header|Footer|rz-brand-glow|\.rz-header/);
});
