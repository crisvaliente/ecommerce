import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const ts = require("typescript");

const HEADER_FILE = new URL("../src/components/common/Header.tsx", import.meta.url).pathname;
const LOGIN_MENU_FILE = new URL("../src/components/common/LoginMenu.tsx", import.meta.url).pathname;
const SEARCH_BAR_FILE = new URL("../src/components/common/SearchBar.tsx", import.meta.url).pathname;
const NAV_LINK_FILE = new URL("../src/components/ui/NavLink.tsx", import.meta.url).pathname;

const FORBIDDEN_HREFS = [
  "/busqueda",
  "/mis-ordenes",
  "/mi-billetera",
  "/rastrear-pedido",
  "/sorteo-mensual",
  "/devoluciones",
];
const VALID_HREFS = ["/", "/coleccion", "/nosotros", "/contacto", "/mi-cuenta", "/panel", "/auth/login", "/auth/register"];

function loadSource(module, filename) {
  const source = require("node:fs").readFileSync(filename, "utf8");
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

function withStorefrontLoader(options, load) {
  const {
    auth = { sessionUser: null, dbUser: null, signOut: async () => {} },
    pathname = "/",
    cartItemCount = 0,
    openMenus = false,
  } = options ?? {};
  const originalLoad = Module._load;
  const originalTs = Module._extensions[".ts"];
  const originalTsx = Module._extensions[".tsx"];
  const React = require("react");
  const pushes = [];
  const signedOut = [];
  const router = { pathname, push(destination) { pushes.push(destination); } };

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

  Module._extensions[".ts"] = loadSource;
  Module._extensions[".tsx"] = loadSource;
  Module._load = function (id, parent, isMain) {
    if (id === "react") return { __esModule: true, default: reactForComponents, ...reactForComponents };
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
    if (id === "react-icons/fa") {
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
      return { useCart: () => ({ itemCount: cartItemCount }) };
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
      return { instanceConfig: { store: { name: "Test store", assets: { logo: "/logo.png" } } } };
    }
    if (id.endsWith(".css")) return {};
    return originalLoad.call(this, id, parent, isMain);
  };

  try {
    for (const filename of [HEADER_FILE, LOGIN_MENU_FILE, NAV_LINK_FILE, SEARCH_BAR_FILE]) {
      delete require.cache[filename];
    }
    return load({ React, router, pushes, signedOut });
  } finally {
    Module._load = originalLoad;
    Module._extensions[".ts"] = originalTs;
    Module._extensions[".tsx"] = originalTsx;
  }
}

function renderHeader(options) {
  return withStorefrontLoader(options, ({ React, router, pushes, signedOut }) => {
    const { renderToStaticMarkup } = require("react-dom/server");
    const headerModule = require(HEADER_FILE);
    const Header = headerModule.default;
    return {
      markup: renderToStaticMarkup(React.createElement(Header)),
      headerModule,
      router,
      pushes,
      signedOut,
    };
  });
}

function renderLoginMenu(options) {
  return withStorefrontLoader(options, ({ React }) => {
    const { renderToStaticMarkup } = require("react-dom/server");
    const LoginMenu = require(LOGIN_MENU_FILE).default;
    return renderToStaticMarkup(React.createElement(LoginMenu));
  });
}

function renderSearchBar() {
  return withStorefrontLoader({}, ({ React }) => {
    const { renderToStaticMarkup } = require("react-dom/server");
    const SearchBar = require(SEARCH_BAR_FILE).default;
    return renderToStaticMarkup(React.createElement(SearchBar, { onSearch: () => {} }));
  });
}

function renderNavLink(href, pathname) {
  return withStorefrontLoader({ pathname }, ({ React }) => {
    const { renderToStaticMarkup } = require("react-dom/server");
    const NavLink = require(NAV_LINK_FILE).default;
    return renderToStaticMarkup(React.createElement(NavLink, { href }, "Enlace"));
  });
}

function hrefs(markup) {
  return [...markup.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
}

function classAttributes(markup) {
  return [...markup.matchAll(/class="([^"]+)"/g)].map((match) => match[1]);
}

const CLIENTE = {
  sessionUser: { id: "auth-user", email: "cliente@example.com" },
  dbUser: { nombre: "Ana Cliente", rol: "cliente" },
};
const ADMIN = {
  sessionUser: { id: "auth-admin", email: "admin@example.com" },
  dbUser: { nombre: "Admin User", rol: "admin" },
};

test("R1: navigation and session controls use legible text colors on the light header", () => {
  const anonymous = renderHeader({});
  const loggedIn = renderHeader({ auth: CLIENTE, openMenus: true });
  const loginLoggedOut = renderLoginMenu({});
  const loginLoggedIn = renderLoginMenu({ auth: CLIENTE });

  for (const [name, markup] of [
    ["anonymous header", anonymous.markup],
    ["logged-in header", loggedIn.markup],
    ["login menu (guest)", loginLoggedOut],
    ["login menu (session)", loginLoggedIn],
  ]) {
    assert.doesNotMatch(markup, /text-white|text-gray-300|hover:text-gray-300/, name);
  }

  assert.match(anonymous.markup, /aria-label="Toggle menu"/);
  assert.match(anonymous.markup, /class="[^"]*text-text[^"]*"[^>]*aria-label="Toggle menu"|aria-label="Toggle menu"[^>]*class="[^"]*text-text/);
  assert.match(loginLoggedOut, /href="\/auth\/login"[^>]*class="[^"]*text-text|class="[^"]*text-text[^"]*"[^>]*href="\/auth\/login"/);
  assert.match(loginLoggedOut, /href="\/auth\/register"[^>]*class="[^"]*text-text|class="[^"]*text-text[^"]*"[^>]*href="\/auth\/register"/);

  const activeNav = renderNavLink("/coleccion", "/coleccion");
  const inactiveNav = renderNavLink("/nosotros", "/coleccion");
  assert.match(activeNav, /class="[^"]*text-\[var\(--color-accent-text\)\]/);
  assert.match(activeNav, /class="[^"]*underline/);
  assert.match(inactiveNav, /class="[^"]*text-text/);
  assert.match(inactiveNav, /class="[^"]*hover:text-\[var\(--color-accent-text\)\]/);

  for (const cls of classAttributes(loggedIn.markup)) {
    assert.doesNotMatch(cls, /text-white|gray-300/);
  }
});

test("R2: hides links to non-existent pages on desktop and mobile while keeping valid links", () => {
  const anonymous = renderHeader({ openMenus: true });
  const cliente = renderHeader({ auth: CLIENTE, openMenus: true });
  const admin = renderHeader({ auth: ADMIN, openMenus: true });

  for (const [name, result] of [
    ["anonymous", anonymous],
    ["cliente", cliente],
    ["admin", admin],
  ]) {
    const rendered = hrefs(result.markup);
    for (const forbidden of FORBIDDEN_HREFS) {
      assert.ok(!rendered.includes(forbidden), `${name} must not render ${forbidden}`);
    }
    for (const forbidden of FORBIDDEN_HREFS) {
      assert.equal(result.headerModule.isStorefrontHrefEnabled(forbidden), false, `${name} helper disables ${forbidden}`);
    }
  }

  const { headerModule } = anonymous;
  for (const valid of VALID_HREFS) {
    assert.equal(headerModule.isStorefrontHrefEnabled(valid), true, `helper keeps ${valid}`);
  }
  for (const forbidden of FORBIDDEN_HREFS) {
    assert.equal(headerModule.HIDDEN_STOREFRONT_HREFS.has(forbidden), true);
  }

  const guestLinks = hrefs(anonymous.markup);
  for (const expected of ["/", "/coleccion", "/nosotros", "/contacto", "/auth/login", "/auth/register"]) {
    assert.ok(guestLinks.includes(expected), `guest header keeps ${expected}`);
  }

  const clienteLinks = hrefs(cliente.markup);
  assert.ok(clienteLinks.includes("/mi-cuenta"));
  assert.ok(clienteLinks.includes("/coleccion"));
  assert.match(cliente.markup, /aria-label="Toggle menu"/);
  assert.doesNotMatch(cliente.markup, /Mis órdenes|Mi Billetera|Rastrear pedido|Sorteo mensual|Devoluciones/i);
  assert.match(cliente.markup, /Salir/);

  const adminLinks = hrefs(admin.markup);
  assert.ok(adminLinks.includes("/panel"));
  assert.ok(adminLinks.includes("/mi-cuenta"));
  assert.doesNotMatch(admin.markup, /Mis órdenes|Mi Billetera|Rastrear pedido|Sorteo mensual|Devoluciones/i);
});

test("R3: hides the search UI and its /busqueda navigation while keeping SearchBar usable", async () => {
  const header = renderHeader({ auth: CLIENTE, openMenus: true });
  const guest = renderHeader({});

  for (const markup of [header.markup, guest.markup]) {
    assert.doesNotMatch(markup, /Abrir búsqueda|Cerrar búsqueda|placeholder="Buscar/);
    assert.doesNotMatch(markup, /aria-label="Buscar"/);
    assert.doesNotMatch(markup, /href="\/busqueda/);
    assert.doesNotMatch(markup, /type="submit"/);
  }

  assert.equal(header.headerModule.isStorefrontHrefEnabled("/busqueda"), false);
  assert.equal(header.headerModule.HIDDEN_STOREFRONT_HREFS.has("/busqueda"), true);

  const source = await readFile(HEADER_FILE, "utf8");
  assert.doesNotMatch(source, /router\.push\(\s*[`'"]\/busqueda/);
  assert.match(source, /isStorefrontHrefEnabled\(SEARCH_RESULTS_PATH\)/);
  assert.match(source, /\{searchEnabled && \(/);

  const searchBarMarkup = renderSearchBar();
  assert.match(searchBarMarkup, /aria-label="Abrir búsqueda"/);
  assert.match(searchBarMarkup, /placeholder="Buscar productos\.\.\."/);
});

test("R4: preserves cart, authentication, and valid storefront navigation contracts", () => {
  const guest = renderHeader({ cartItemCount: 3 });
  assert.match(guest.markup, /aria-label="Shopping cart"/);
  assert.match(guest.markup, /data-cart-item-count="3"/);
  assert.ok(hrefs(guest.markup).includes("/auth/login"));
  assert.ok(hrefs(guest.markup).includes("/auth/register"));

  const loggedIn = renderHeader({ auth: CLIENTE, openMenus: true });
  assert.match(loggedIn.markup, /Ana Cliente/);
  assert.match(loggedIn.markup, /Salir/);
  assert.ok(hrefs(loggedIn.markup).includes("/mi-cuenta"));

  const admin = renderHeader({ auth: ADMIN, openMenus: true });
  for (const expected of ["/", "/coleccion", "/nosotros", "/contacto", "/panel", "/mi-cuenta"]) {
    assert.ok(hrefs(admin.markup).includes(expected), `admin header keeps ${expected}`);
  }

  const logoutLabel = renderLoginMenu({ auth: CLIENTE });
  assert.match(logoutLabel, /Cerrar sesión/);
  assert.doesNotMatch(logoutLabel, /Iniciar sesión|Registrarse/);

  const loginLinks = renderLoginMenu({});
  assert.ok(hrefs(loginLinks).includes("/auth/login"));
  assert.ok(hrefs(loginLinks).includes("/auth/register"));
});
