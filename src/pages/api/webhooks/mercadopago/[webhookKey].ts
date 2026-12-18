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

// One webhook route per store: the key in the path selects the store, whose own
// sealed secret verifies the delivery and whose own token fetches the payment.
// See odd/tasks/mercadopago-per-store.md, "W3 — Per-store route".

const WEBHOOK_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DEFAULT_MAX_SIGNATURE_AGE_SECONDS = 300;

// Dev bypass and lookup fallback do not exist on this route: an
// unauthenticated delivery is always a 401.
function webhookPolicy(): MercadoPagoWebhookPolicy {
  const configuredAge = Number(process.env.MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS);

  return {
    devWebhookMode: false,
    lookupFallbackEnabled: false,
    maxSignatureAgeSeconds:
      Number.isFinite(configuredAge) && configuredAge > 0
        ? configuredAge
        : DEFAULT_MAX_SIGNATURE_AGE_SECONDS,
  };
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

  const webhookKey = req.query.webhookKey;

  if (typeof webhookKey !== "string" || !WEBHOOK_KEY_PATTERN.test(webhookKey)) {
    return res.status(404).json({ error: "not_found" });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRole) {
    console.error("[mp-webhook] server_misconfigured", {
      traceId,
      hasSupabaseUrl: Boolean(supabaseUrl),
      hasServiceRole: Boolean(serviceRole),
    });
    return res.status(500).json({ error: "server_misconfigured" });
  }

  const supabase = createClient(supabaseUrl, serviceRole, {
    auth: { persistSession: false },
  });

  const lookup = await loadMercadoPagoStoreRow(supabase, { column: "webhook_key", value: webhookKey });

  if (lookup.ok === false) {
    return respondStoreLookupFailed(res, traceId);
  }

  if (!lookup.row) {
    console.log("[mp-webhook] store_not_found", { traceId });
    return res.status(404).json({ error: "not_found" });
  }

  return processStoreDelivery({
    req,
    res,
    traceId,
    supabase,
    row: lookup.row,
    policy: webhookPolicy(),
    acceptUnstampedAttempts: false,
  });
}
