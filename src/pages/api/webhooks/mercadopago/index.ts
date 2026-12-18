import type { NextApiRequest, NextApiResponse } from "next";
import { createClient } from "@supabase/supabase-js";
import { applyRateLimitHeaders, checkRateLimit } from "../../../../lib/apiSecurity";
import {
  getTraceId,
  loadMercadoPagoStoreRow,
  processStoreDelivery,
  respondStoreLookupFailed,
  type MercadoPagoWebhookPolicy,
} from "../../../../lib/mercadoPagoWebhook.ts";

// Legacy route, kept for preferences created before the per-store route
// existed (and their late notifications). It acts as ONE explicitly pinned
// store, named by MP_LEGACY_WEBHOOK_EMPRESA_ID, never as a default store: that
// store's credentials verify and fetch, and attempts without mp_user_id of that
// company are accepted. See odd/tasks/mercadopago-per-store.md, "W5 — Legacy
// route pinned to Raeyz".

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const DEV_WEBHOOK_MODE = process.env.MP_WEBHOOK_DEV_MODE === "1";
const LOOKUP_FALLBACK_ENABLED =
  process.env.NODE_ENV !== "production" &&
  process.env.MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK === "1";
const MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS = Number(
  process.env.MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS ?? "300"
);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const WEBHOOK_POLICY: MercadoPagoWebhookPolicy = {
  devWebhookMode: DEV_WEBHOOK_MODE,
  lookupFallbackEnabled: LOOKUP_FALLBACK_ENABLED,
  maxSignatureAgeSeconds: MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS,
};

// A missing store is retried by Mercado Pago, never silently dropped.
function respondLegacyStoreNotConfigured(
  res: NextApiResponse,
  traceId: string,
  detail: { reason: "variable_missing" } | { reason: "row_missing"; empresaId: string }
) {
  console.error("[mp-webhook] legacy_store_not_configured", { traceId, ...detail });
  res.setHeader("Cache-Control", "no-store");
  return res.status(503).json({ error: "legacy_store_not_configured" });
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const traceId = getTraceId(req);

  const rateLimit = checkRateLimit(req, {
    key: "api:webhook:mercadopago",
    limit: 120,
    windowMs: 60_000,
  });

  applyRateLimitHeaders(res, rateLimit);

  if (!rateLimit.ok) {
    return res.status(429).json({ error: "rate_limit_exceeded" });
  }

  if (req.method !== "POST") {
    console.log("[mp-webhook] method_not_allowed", { traceId, method: req.method });
    return res.status(405).json({ error: "method_not_allowed" });
  }

  if (!SUPABASE_URL || !SERVICE_ROLE) {
    console.error("[mp-webhook] server_misconfigured", {
      traceId,
      hasSupabaseUrl: Boolean(SUPABASE_URL),
      hasServiceRole: Boolean(SERVICE_ROLE),
    });
    return res.status(500).json({ error: "server_misconfigured" });
  }

  const pinnedEmpresaId = process.env.MP_LEGACY_WEBHOOK_EMPRESA_ID?.trim();

  if (!pinnedEmpresaId || !UUID_PATTERN.test(pinnedEmpresaId)) {
    return respondLegacyStoreNotConfigured(res, traceId, { reason: "variable_missing" });
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE, {
    auth: { persistSession: false },
  });

  const lookup = await loadMercadoPagoStoreRow(supabase, { column: "empresa_id", value: pinnedEmpresaId });

  if (lookup.ok === false) {
    return respondStoreLookupFailed(res, traceId);
  }

  if (!lookup.row) {
    return respondLegacyStoreNotConfigured(res, traceId, { reason: "row_missing", empresaId: pinnedEmpresaId });
  }

  return processStoreDelivery({
    req,
    res,
    traceId,
    supabase,
    row: lookup.row,
    policy: WEBHOOK_POLICY,
    acceptUnstampedAttempts: true,
  });
}
