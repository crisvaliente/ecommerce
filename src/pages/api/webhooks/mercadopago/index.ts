import type { NextApiRequest, NextApiResponse } from "next";
import { createClient } from "@supabase/supabase-js";
import { applyRateLimitHeaders, checkRateLimit } from "../../../../lib/apiSecurity";
import {
  getTraceId,
  processMercadoPagoWebhook,
  type MercadoPagoStoreContext,
  type MercadoPagoWebhookPolicy,
} from "../../../../lib/mercadoPagoWebhook.ts";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const MP_ACCESS_TOKEN = process.env.MERCADOPAGO_ACCESS_TOKEN;
const MP_WEBHOOK_SECRET = process.env.MERCADOPAGO_WEBHOOK_SECRET;
const DEV_WEBHOOK_MODE = process.env.MP_WEBHOOK_DEV_MODE === "1";
const LOOKUP_FALLBACK_ENABLED =
  process.env.NODE_ENV !== "production" &&
  process.env.MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK === "1";
const MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS = Number(
  process.env.MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS ?? "300"
);

const WEBHOOK_POLICY: MercadoPagoWebhookPolicy = {
  devWebhookMode: DEV_WEBHOOK_MODE,
  lookupFallbackEnabled: LOOKUP_FALLBACK_ENABLED,
  maxSignatureAgeSeconds: MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS,
};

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

  if (!SUPABASE_URL || !SERVICE_ROLE || !MP_ACCESS_TOKEN || !MP_WEBHOOK_SECRET) {
    console.error("[mp-webhook] server_misconfigured", {
      traceId,
      hasSupabaseUrl: Boolean(SUPABASE_URL),
      hasServiceRole: Boolean(SERVICE_ROLE),
      hasMpAccessToken: Boolean(MP_ACCESS_TOKEN),
      hasWebhookSecret: Boolean(MP_WEBHOOK_SECRET),
    });
    return res.status(500).json({ error: "server_misconfigured" });
  }

  // Global credentials, no store: nothing is filtered by company or account
  // until the legacy route is pinned to one store.
  const store: MercadoPagoStoreContext = {
    empresaId: null,
    mpUserId: null,
    liveMode: null,
    accessToken: MP_ACCESS_TOKEN,
    webhookSecret: MP_WEBHOOK_SECRET,
    previousWebhookSecret: null,
    acceptUnstampedAttempts: true,
  };

  return processMercadoPagoWebhook({
    req,
    res,
    traceId,
    store,
    policy: WEBHOOK_POLICY,
    createSupabaseClient: () =>
      createClient(SUPABASE_URL, SERVICE_ROLE, {
        auth: { persistSession: false },
      }),
  });
}
