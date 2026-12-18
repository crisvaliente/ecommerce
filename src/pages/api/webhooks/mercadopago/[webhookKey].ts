import type { NextApiRequest, NextApiResponse } from "next";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { applyRateLimitHeaders, checkRateLimit } from "../../../../lib/apiSecurity";
import { openCredential } from "../../../../lib/mercadoPagoCredentials.ts";
import {
  absorbInactiveStoreDelivery,
  getTraceId,
  processMercadoPagoWebhook,
  type MercadoPagoStoreContext,
  type MercadoPagoWebhookPolicy,
} from "../../../../lib/mercadoPagoWebhook.ts";

// One webhook route per store: the key in the path selects the store, whose own
// sealed secret verifies the delivery and whose own token fetches the payment.
// See odd/tasks/mercadopago-per-store.md, "W3 — Per-store route".

type EmpresaMercadoPagoRow = {
  empresa_id: string;
  mp_user_id: number;
  live_mode: boolean;
  access_token_enc: string;
  webhook_secret_enc: string;
  previous_webhook_secret_enc: string | null;
  previous_secret_valid_until: string | null;
  key_version: number;
  estado: "activo" | "inactivo";
};

type StoreSecrets =
  | { ok: true; accessToken: string | null; webhookSecret: string; previousWebhookSecret: string | null }
  | { ok: false; reason: "key_missing" | "decryption_failed" };

const SELECT_COLUMNS =
  "empresa_id, mp_user_id, live_mode, access_token_enc, webhook_secret_enc, previous_webhook_secret_enc, previous_secret_valid_until, key_version, estado";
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

// The access token is opened only for stores that fetch payments; an inactive
// store needs just its webhook secrets to authenticate a delivery.
function openStoreSecrets(row: EmpresaMercadoPagoRow, options: { withAccessToken: boolean }): StoreSecrets {
  const privateKeyPem = process.env[`MP_CREDENTIALS_PRIVATE_KEY_V${row.key_version}`];
  if (!privateKeyPem) return { ok: false, reason: "key_missing" };

  const open = (sealed: string, field: "access_token" | "webhook_secret") =>
    openCredential({
      privateKeyPem,
      sealed,
      empresaId: row.empresa_id,
      field,
      keyVersion: row.key_version,
    });
  const previousSecretStillValid =
    row.previous_webhook_secret_enc != null &&
    Date.parse(row.previous_secret_valid_until ?? "") > Date.now();

  try {
    return {
      ok: true,
      accessToken: options.withAccessToken ? open(row.access_token_enc, "access_token") : null,
      webhookSecret: open(row.webhook_secret_enc, "webhook_secret"),
      previousWebhookSecret: previousSecretStillValid
        ? open(row.previous_webhook_secret_enc as string, "webhook_secret")
        : null,
    };
  } catch {
    return { ok: false, reason: "decryption_failed" };
  }
}

async function loadStoreRow(
  supabase: SupabaseClient,
  webhookKey: string
): Promise<{ ok: true; row: EmpresaMercadoPagoRow | null } | { ok: false }> {
  try {
    const { data, error } = await supabase
      .from("empresa_mercadopago")
      .select(SELECT_COLUMNS)
      .eq("webhook_key", webhookKey)
      .maybeSingle();

    if (error) return { ok: false };
    return { ok: true, row: (data as EmpresaMercadoPagoRow | null) ?? null };
  } catch {
    return { ok: false };
  }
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

  const lookup = await loadStoreRow(supabase, webhookKey);

  if (!lookup.ok) {
    console.error("[mp-webhook] store_lookup_failed", { traceId });
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ error: "store_lookup_failed" });
  }

  const row = lookup.row;

  if (!row) {
    console.log("[mp-webhook] store_not_found", { traceId });
    return res.status(404).json({ error: "not_found" });
  }

  const active = row.estado === "activo";
  const secrets = openStoreSecrets(row, { withAccessToken: active });

  if (secrets.ok === false) {
    if (!active) {
      // Nothing to deliver for a disabled store: absorb, no receipt, no retry.
      console.warn("[mp-webhook] inactive_store_credentials_unavailable", {
        traceId,
        empresaId: row.empresa_id,
        reason: secrets.reason,
      });
      return res.status(200).json({ ok: true, absorbed: true, reason: "tienda_inactiva" });
    }

    console.error("[mp-webhook] credentials_unavailable", {
      traceId,
      empresaId: row.empresa_id,
      reason: secrets.reason,
    });
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ error: "credentials_unavailable" });
  }

  if (!active) {
    return absorbInactiveStoreDelivery({
      req,
      res,
      traceId,
      empresaId: row.empresa_id,
      webhookSecret: secrets.webhookSecret,
      previousWebhookSecret: secrets.previousWebhookSecret,
      policy: webhookPolicy(),
      supabase,
    });
  }

  const store: MercadoPagoStoreContext = {
    empresaId: row.empresa_id,
    mpUserId: Number(row.mp_user_id),
    liveMode: row.live_mode,
    accessToken: secrets.accessToken,
    webhookSecret: secrets.webhookSecret,
    previousWebhookSecret: secrets.previousWebhookSecret,
    acceptUnstampedAttempts: false,
  };

  return processMercadoPagoWebhook({
    req,
    res,
    traceId,
    store,
    policy: webhookPolicy(),
    createSupabaseClient: () => supabase,
  });
}
