import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const ts = require("typescript");

const LOGIN_FILE = new URL("../src/pages/auth/login.tsx", import.meta.url).pathname;
const RECUPERAR_FILE = new URL("../src/pages/auth/recuperar.tsx", import.meta.url).pathname;
const RESTABLECER_FILE = new URL("../src/pages/auth/restablecer.tsx", import.meta.url).pathname;
const CALLBACK_FILE = new URL("../src/pages/auth/callback.tsx", import.meta.url).pathname;

const flush = () => new Promise((resolve) => setImmediate(resolve));

function createHarness() {
  const states = [];
  const refs = [];
  const effects = [];
  let hookIndex = 0;

  const react = {
    createElement(type, props, ...children) {
      return {
        type,
        props: {
          ...(props ?? {}),
          children: children.length <= 1 ? children[0] : children,
        },
      };
    },
    useState(initial) {
      const index = hookIndex++;
      if (!(index in states)) states[index] = initial;
      return [
        states[index],
        (next) => {
          states[index] = typeof next === "function" ? next(states[index]) : next;
        },
      ];
    },
    useRef(initial) {
      const index = hookIndex++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
    useEffect(effect) {
      const index = hookIndex++;
      if (!effects[index]) effects[index] = { effect, ran: false, cleanup: undefined };
      else effects[index].effect = effect;
    },
    useCallback(callback) {
      hookIndex++;
      return callback;
    },
    useMemo(factory) {
      hookIndex++;
      return factory();
    },
  };

  const jsxRuntime = {
    jsx(type, props) {
      return { type, props: props ?? {} };
    },
    jsxs(type, props) {
      return { type, props: props ?? {} };
    },
    Fragment: "Fragment",
  };

  return {
    react,
    jsxRuntime,
    render(Component, props = {}) {
      hookIndex = 0;
      return Component(props);
    },
    runEffects() {
      for (const entry of effects) {
        if (entry && !entry.ran) {
          entry.ran = true;
          entry.cleanup = entry.effect();
        }
      }
    },
    cleanup() {
      for (const entry of effects) entry?.cleanup?.();
    },
  };
}

function childrenOf(node) {
  if (node === null || node === undefined) return [];
  return Array.isArray(node) ? node.flatMap(childrenOf) : [node];
}

function findElement(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (predicate(node)) return node;
  for (const child of childrenOf(node.props?.children)) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

function collectText(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (typeof node === "object") return collectText(node.props?.children);
  return "";
}

async function loadPage(file, { supabase, auth, router, brand = { name: "FG | La Casa de la Herramienta" } }) {
  const source = await readFile(file, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const harness = createHarness();
  const originalLoad = Module._load;

  Module._load = function (id, parent, isMain) {
    if (id === "react") return { __esModule: true, default: harness.react, ...harness.react };
    if (id === "react/jsx-runtime") return harness.jsxRuntime;
    if (id === "next/link") {
      return function Link({ href, children, ...props }) {
        return harness.react.createElement("a", { href, ...props }, children);
      };
    }
    if (id === "next/router") return { useRouter: () => router };
    if (id.includes("lib/supabaseClient")) return { supabase };
    if (id.includes("context/AuthContext")) {
      return { useAuth: () => auth ?? { sessionUser: null, loading: false } };
    }
    if (id.includes("lib/brandContext")) return { useBrand: () => brand };
    if (id.includes("lib/buyerCheckout")) {
      return {
        getSafeAuthReturn(value) {
          return value === "/coleccion" ? "/coleccion" : "/coleccion";
        },
      };
    }
    return originalLoad.call(this, id, parent, isMain);
  };

  try {
    const loaded = new Module(file);
    loaded.filename = file;
    loaded.paths = Module._nodeModulePaths(process.cwd());
    loaded._compile(compiled, file);
    return { Page: loaded.exports.default, exports: loaded.exports, harness };
  } finally {
    Module._load = originalLoad;
  }
}

function setInput(tree, name, value) {
  const input = findElement(
    tree,
    (element) => element.type === "input" && element.props?.name === name,
  );
  assert.ok(input, `input ${name} must exist`);
  input.props.onChange({ target: { value } });
}

async function submitForm(tree) {
  const form = findElement(tree, (element) => element.type === "form");
  assert.ok(form, "form must exist");
  await form.props.onSubmit({ preventDefault() {} });
}

function withBrowserWindow(href, run) {
  const previousWindow = globalThis.window;
  const previousLocation = globalThis.location;
  globalThis.window = { location: { href, origin: new URL(href).origin } };
  globalThis.location = globalThis.window.location;
  return Promise.resolve()
    .then(run)
    .finally(() => {
      globalThis.window = previousWindow;
      globalThis.location = previousLocation;
    });
}

test("login shows the password recovery link", async () => {
  const router = { query: {}, isReady: true, push() {}, replace() {} };
  const { Page, harness } = await loadPage(LOGIN_FILE, {
    supabase: { auth: { signInWithPassword: async () => ({ error: null }) } },
    auth: { sessionUser: null, loading: false },
    router,
  });
  const tree = harness.render(Page, {});
  const link = findElement(
    tree,
    (element) => element.props?.href === "/auth/recuperar",
  );
  assert.ok(link, "forgot-password link must point to /auth/recuperar");
  assert.match(collectText(link), /¿Olvidaste tu contraseña\?/);
});

test("recuperar calls resetPasswordForEmail with the callback next and always shows a generic message", async (t) => {
  const cases = [
    ["success", async () => ({ data: null, error: null })],
    ["supabase error", async () => ({ data: null, error: { message: "User not found" } })],
    ["thrown error", async () => { throw new Error("network down"); }],
  ];

  for (const [label, resetPasswordForEmail] of cases) {
    await t.test(label, async () => {
      const calls = [];
      await withBrowserWindow("https://fg.example/auth/login", async () => {
        const { Page, harness } = await loadPage(RECUPERAR_FILE, {
          supabase: {
            auth: {
              resetPasswordForEmail: async (...args) => {
                calls.push(args);
                return resetPasswordForEmail(...args);
              },
            },
          },
          router: { query: {}, push() {}, replace() {} },
        });

        let tree = harness.render(Page, {});
        setInput(tree, "email", " Persona@Example.com ");
        tree = harness.render(Page, {});
        await submitForm(tree);
        tree = harness.render(Page, {});

        assert.deepEqual(calls, [[
          "persona@example.com",
          { redirectTo: "https://fg.example/auth/callback?next=%2Fauth%2Frestablecer" },
        ]]);
        assert.match(
          collectText(tree),
          /Si ese correo está registrado, te enviamos un enlace para restablecer tu contraseña\./,
        );
        assert.doesNotMatch(collectText(tree), /User not found|network down/);
      });
    });
  }
});

test("restablecer rejects short or mismatched passwords and updates a valid one", async () => {
  const updateCalls = [];
  const supabase = {
    auth: {
      async getSession() {
        return { data: { session: { access_token: "recovery-token" } }, error: null };
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async updateUser(payload) {
        updateCalls.push(payload);
        return { data: { user: { id: "auth-user" } }, error: null };
      },
    },
  };

  const { Page, harness } = await loadPage(RESTABLECER_FILE, {
    supabase,
    router: { query: {}, push() {}, replace() {} },
  });

  let tree = harness.render(Page, {});
  harness.runEffects();
  await flush();
  await flush();
  tree = harness.render(Page, {});
  assert.ok(findElement(tree, (element) => element.type === "form"));

  setInput(tree, "password", "12345");
  setInput(tree, "confirmPassword", "12345");
  tree = harness.render(Page, {});
  await submitForm(tree);
  tree = harness.render(Page, {});
  assert.equal(updateCalls.length, 0);
  assert.match(collectText(tree), /al menos 6 caracteres/);

  setInput(tree, "password", "123456");
  setInput(tree, "confirmPassword", "654321");
  tree = harness.render(Page, {});
  await submitForm(tree);
  tree = harness.render(Page, {});
  assert.equal(updateCalls.length, 0);
  assert.match(collectText(tree), /no coinciden/);

  setInput(tree, "confirmPassword", "123456");
  tree = harness.render(Page, {});
  await submitForm(tree);
  tree = harness.render(Page, {});
  assert.deepEqual(updateCalls, [{ password: "123456" }]);
  assert.match(collectText(tree), /Contraseña actualizada/);
  const links = [];
  const findLinks = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(findLinks);
    if (node.props?.href) links.push(node.props.href);
    childrenOf(node.props?.children).forEach(findLinks);
  };
  findLinks(tree);
  assert.ok(links.includes("/auth/login"));
  assert.ok(links.includes("/panel"));
  harness.cleanup();
});

test("restablecer without a recovery session refuses to show the password form", async () => {
  const supabase = {
    auth: {
      async getSession() {
        return { data: { session: null }, error: null };
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async updateUser() {
        throw new Error("must not update without a recovery session");
      },
    },
  };
  const { Page, harness } = await loadPage(RESTABLECER_FILE, {
    supabase,
    router: { query: {}, push() {}, replace() {} },
  });
  let tree = harness.render(Page, {});
  harness.runEffects();
  await flush();
  await flush();
  tree = harness.render(Page, {});
  assert.equal(findElement(tree, (element) => element.type === "form"), null);
  assert.match(collectText(tree), /El enlace de recuperación no es válido o expiró/);
  harness.cleanup();
});

test("callback with type=recovery redirects to restablecer", async () => {
  const replacements = [];
  const supabase = {
    auth: {
      exchangeCodeForSession: async () => ({ data: { session: null }, error: null }),
    },
  };

  await withBrowserWindow("https://fg.example/auth/callback?type=recovery", async () => {
    const router = { query: {}, replace(destination) { replacements.push(destination); } };
    const { Page, harness } = await loadPage(CALLBACK_FILE, {
      supabase,
      router,
    });
    harness.render(Page, {});
    harness.runEffects();
    await flush();
    await flush();
  });

  assert.deepEqual(replacements, ["/auth/restablecer"]);
});

test("callback exchanges a recovery code and lands on restablecer, and keeps implicit hash tokens", async () => {
  const exchanges = [];
  const replacements = [];
  const sessions = [];
  const supabase = {
    auth: {
      async exchangeCodeForSession(href) {
        exchanges.push(href);
        return { data: { session: { access_token: "code-session" } }, error: null };
      },
      async setSession(payload) {
        sessions.push(payload);
        return { data: { session: { access_token: "hash-session" } }, error: null };
      },
    },
  };

  await withBrowserWindow(
    "https://fg.example/auth/callback?code=recovery-code&next=%2Fauth%2Frestablecer",
    async () => {
      const router = { query: {}, replace(destination) { replacements.push(destination); } };
      const { Page, harness } = await loadPage(CALLBACK_FILE, { supabase, router });
      harness.render(Page, {});
      harness.runEffects();
      await flush();
      await flush();
    },
  );
  assert.equal(exchanges.length, 1);
  assert.match(exchanges[0], /code=recovery-code/);
  assert.deepEqual(replacements, ["/auth/restablecer"]);

  replacements.length = 0;
  await withBrowserWindow(
    "https://fg.example/auth/callback?next=%2Fauth%2Frestablecer#type=recovery&access_token=tok&refresh_token=ref",
    async () => {
      const router = { query: {}, replace(destination) { replacements.push(destination); } };
      const { Page, harness } = await loadPage(CALLBACK_FILE, { supabase, router });
      harness.render(Page, {});
      harness.runEffects();
      await flush();
      await flush();
    },
  );
  assert.deepEqual(sessions, [{ access_token: "tok", refresh_token: "ref" }]);
  assert.deepEqual(replacements, ["/auth/restablecer"]);
});
