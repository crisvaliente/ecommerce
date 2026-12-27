import assert from "node:assert/strict";
import test from "node:test";

import { parseWebhookBaseUrl, resolveWebhookBaseUrl } from "../src/lib/webhookBaseUrl.ts";

const BASE = "https://hooks.tiendaro.com";
const HOST = "hooks.tiendaro.com";

test("resolveWebhookBaseUrl keeps the APP_BASE_URL fallback normalization identical", () => {
  assert.equal(resolveWebhookBaseUrl({ APP_BASE_URL: "https://raeyz.com///" }), "https://raeyz.com");
  assert.equal(resolveWebhookBaseUrl({ APP_BASE_URL: "https://raeyz.com/" }), "https://raeyz.com");
  assert.equal(resolveWebhookBaseUrl({ APP_BASE_URL: "https://raeyz.com" }), "https://raeyz.com");
  assert.equal(resolveWebhookBaseUrl({ APP_BASE_URL: "http://localhost:3000///" }), "http://localhost:3000");
});

test("resolveWebhookBaseUrl returns null when the fallback base is missing or empty", () => {
  assert.equal(resolveWebhookBaseUrl({}), null);
  assert.equal(resolveWebhookBaseUrl({ APP_BASE_URL: undefined }), null);
  assert.equal(resolveWebhookBaseUrl({ APP_BASE_URL: "" }), null);
});

test("the allowlist is ignored when MP_WEBHOOK_BASE_URL is undefined", () => {
  assert.equal(
    resolveWebhookBaseUrl({
      APP_BASE_URL: "https://raeyz.com///",
      MP_WEBHOOK_ALLOWED_HOSTS: "not a host,*.bad",
    }),
    "https://raeyz.com",
  );
  assert.equal(
    resolveWebhookBaseUrl({
      APP_BASE_URL: "https://raeyz.com",
      MP_WEBHOOK_BASE_URL: undefined,
      MP_WEBHOOK_ALLOWED_HOSTS: "",
    }),
    "https://raeyz.com",
  );
});

test("accepts a strict https origin and normalizes host casing and default port", () => {
  assert.equal(parseWebhookBaseUrl("https://HOOKS.TIENDARO.COM/", HOST), "https://hooks.tiendaro.com");
  assert.equal(parseWebhookBaseUrl("https://hooks.tiendaro.com:443/", HOST), "https://hooks.tiendaro.com");
  assert.equal(parseWebhookBaseUrl(BASE, "  OTHER.EXAMPLE ,  HOOKS.TIENDARO.COM  "), "https://hooks.tiendaro.com");
  assert.equal(
    resolveWebhookBaseUrl({
      APP_BASE_URL: "https://raeyz.com",
      MP_WEBHOOK_BASE_URL: "https://HOOKS.TIENDARO.COM/",
      MP_WEBHOOK_ALLOWED_HOSTS: "hooks.tiendaro.com",
    }),
    "https://hooks.tiendaro.com",
  );
});

test("rejects invalid MP_WEBHOOK_BASE_URL shapes", () => {
  const invalidBases = [
    ["empty", ""],
    ["whitespace", "   "],
    ["leading whitespace", " https://hooks.tiendaro.com"],
    ["trailing whitespace", "https://hooks.tiendaro.com "],
    ["not a URL", "not-a-url"],
    ["http scheme", "http://hooks.tiendaro.com"],
    ["ftp scheme", "ftp://hooks.tiendaro.com"],
    ["path", "https://hooks.tiendaro.com/api"],
    ["double slash path", "https://hooks.tiendaro.com//"],
    ["query", "https://hooks.tiendaro.com/?x=1"],
    ["empty query", "https://hooks.tiendaro.com/?"],
    ["hash", "https://hooks.tiendaro.com/#x"],
    ["empty hash", "https://hooks.tiendaro.com/#"],
    ["username", "https://user@hooks.tiendaro.com"],
    ["credentials", "https://user:pass@hooks.tiendaro.com"],
    ["non-443 port", "https://hooks.tiendaro.com:8443"],
    ["ipv4 literal", "https://127.0.0.1"],
    ["ipv4 shorthand", "https://127.1"],
    ["ipv6 literal", "https://[::1]"],
    ["localhost", "https://localhost"],
    ["localhost subdomain", "https://api.localhost"],
    ["leading hyphen label", "https://-bad.example"],
    ["trailing hyphen label", "https://bad-.example"],
    ["underscore label", "https://bad_host.example"],
    ["trailing dot", "https://example.com."],
    ["empty label", "https://a..b.example"],
    ["oversized label", `https://${"a".repeat(64)}.example`],
  ];

  for (const [name, base] of invalidBases) {
    const hostname = base.replace(/^https?:\/\//, "").split(/[/?#:@\[]/)[0] || HOST;
    assert.equal(parseWebhookBaseUrl(base, `${HOST},${hostname}`), null, name);
  }
});

test("validates the allowlist strictly and matches hosts exactly", () => {
  assert.equal(parseWebhookBaseUrl(BASE, undefined), null);
  assert.equal(parseWebhookBaseUrl(BASE, "tiendaro.com"), null);
  assert.equal(parseWebhookBaseUrl("https://webhooks.tiendaro.com", "tiendaro.com"), null);
  assert.equal(parseWebhookBaseUrl(BASE, "raeyz.com"), null);

  const invalidAllowlists = [
    ["empty", ""],
    ["blank", "   "],
    ["trailing comma", `${HOST},`],
    ["leading comma", `,${HOST}`],
    ["empty middle item", `${HOST},,other.example`],
    ["wildcard", "*.tiendaro.com"],
    ["wildcard with valid", `*.tiendaro.com,${HOST}`],
    ["scheme", `https://${HOST}`],
    ["path", `${HOST}/path`],
    ["port", `${HOST}:8443`],
    ["userinfo", `user@${HOST}`],
    ["ipv4", "127.0.0.1"],
    ["ipv4 shorthand", "127.1"],
    ["ipv6", "::1"],
    ["bracketed ipv6", "[::1]"],
    ["localhost", "localhost"],
    ["localhost subdomain", "api.localhost"],
    ["leading hyphen", "-bad.example"],
    ["trailing hyphen", "bad-.example"],
    ["underscore", "bad_host.example"],
    ["trailing dot", "example.com."],
    ["embedded space", `${HOST} other.example`],
  ];

  for (const [name, allowedHosts] of invalidAllowlists) {
    assert.equal(parseWebhookBaseUrl(BASE, allowedHosts), null, name);
  }
});
