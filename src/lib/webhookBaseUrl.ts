// Server-only helper for the public base of Mercado Pago notification URLs.
// This module must never be imported from client code.

export type WebhookBaseUrlEnv = {
  APP_BASE_URL?: string;
  MP_WEBHOOK_BASE_URL?: string;
  MP_WEBHOOK_ALLOWED_HOSTS?: string;
};

const HOSTNAME_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_LITERAL_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const NUMERIC_DOTTED_HOST_PATTERN = /^\d+(?:\.\d+)*$/;

function isValidHostname(hostname: string): boolean {
  if (hostname.length === 0 || hostname.length > 253) return false;
  if (/[^\x21-\x7e]/.test(hostname)) return false;
  if (hostname.includes(":") || hostname.includes("[") || hostname.includes("]")) return false;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return false;
  if (IPV4_LITERAL_PATTERN.test(hostname) || NUMERIC_DOTTED_HOST_PATTERN.test(hostname)) {
    return false;
  }

  return hostname
    .split(".")
    .every((label) => HOSTNAME_LABEL_PATTERN.test(label));
}

function parseAllowedHosts(allowedHostsValue: unknown): Set<string> | null {
  if (
    typeof allowedHostsValue !== "string" ||
    allowedHostsValue.trim().length === 0
  ) {
    return null;
  }

  const allowedHosts = new Set<string>();
  for (const rawEntry of allowedHostsValue.split(",")) {
    const hostname = rawEntry.trim().toLowerCase();
    if (!isValidHostname(hostname)) return null;
    allowedHosts.add(hostname);
  }

  return allowedHosts;
}

export function parseWebhookBaseUrl(
  baseValue: unknown,
  allowedHostsValue: unknown,
): string | null {
  if (
    typeof baseValue !== "string" ||
    baseValue.length === 0 ||
    baseValue.trim() !== baseValue
  ) {
    return null;
  }

  if (baseValue.includes("?") || baseValue.includes("#")) return null;

  let url: URL;
  try {
    url = new URL(baseValue);
  } catch {
    return null;
  }

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    url.port !== ""
  ) {
    return null;
  }

  const hostname = url.hostname.toLowerCase();
  if (!isValidHostname(hostname)) return null;

  const allowedHosts = parseAllowedHosts(allowedHostsValue);
  if (!allowedHosts || !allowedHosts.has(hostname)) return null;

  return url.origin;
}

export function resolveWebhookBaseUrl(env: WebhookBaseUrlEnv): string | null {
  if (env.MP_WEBHOOK_BASE_URL === undefined) {
    const appBaseUrl = env.APP_BASE_URL;
    if (typeof appBaseUrl !== "string" || appBaseUrl.length === 0) return null;
    return appBaseUrl.replace(/\/+$/, "");
  }

  return parseWebhookBaseUrl(
    env.MP_WEBHOOK_BASE_URL,
    env.MP_WEBHOOK_ALLOWED_HOSTS,
  );
}
