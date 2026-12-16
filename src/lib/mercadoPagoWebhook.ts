import type { NextApiRequest, NextApiResponse } from "next";
import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { openCredential } from "./mercadoPagoCredentials.ts";
import { verifyMercadoPagoTestIdentity } from "./mercadoPagoAccountIdentity.ts";

// Shared processing of a Mercado Pago payment notification, always on behalf
// of one store. The per-store route (store from its webhook key) and the legacy
// route (store pinned by MP_LEGACY_WEBHOOK_EMPRESA_ID) both call it. See
// odd/tasks/mercadopago-per-store.md, "W2 — Shared core", "W3 — Per-store
// route" and "W5 — Legacy route pinned to Raeyz".

type MpWebhookBody = {
  action?: string;
  api_version?: string;
  data?: {
    id?: string | number;
  };
  dev_mock_payment?: {
    id?: string | number;
    status?: string | null;
    status_detail?: string | null;
    external_reference?: string | null;
    collector_id?: string | number | null;
    live_mode?: boolean | null;
  };
  date_created?: string;
  id?: string | number;
  live_mode?: boolean;
  type?: string;
  user_id?: string | number;
};

type MpPaymentResponse = {
  transaction_amount?: number;
  currency_id?: string;
  id: string | number;
  status: string | null;
  status_detail?: string | null;
  external_reference?: string | null;
  collector_id?: string | number | null;
  live_mode?: boolean | null;
};

type WebhookReceiptInsert = {
  provider_event_id: string | null;
  x_request_id: string;
  payment_id: string;
  topic: string | null;
  action: string | null;
  signature_ts: number;
  trace_id: string;
  verification_mode: "signature";
  empresa_id?: string;
};

type WebhookReceiptRegistration =
  | {
      ok: true;
      duplicate: false;
    }
  | {
      ok: true;
      duplicate: true;
      reason: "duplicate_x_request_id" | "duplicate_provider_event_id";
    }
  | {
      ok: false;
      duplicate: false;
      detail: string;
    };

type SignatureValidationResult = {
  ok: boolean;
  reason:
    | "ok"
    | "missing_secret"
    | "missing_inputs"
    | "invalid_ts"
    | "stale_ts"
    | "future_ts"
    | "invalid_signature";
  ts: string | null;
  tsUnix: number | null;
  xRequestId: string | null;
  usedPreviousSecret: boolean;
};

type RpcRow = {
  ok: boolean;
  codigo_resultado: string;
  intento_pago_id: string | null;
  pedido_id: string | null;
  estado_anterior: string | null;
  estado_actual: string | null;
  consolidacion_ejecutada: boolean | null;
  consolidacion_ok: boolean | null;
  consolidacion_codigo: string | null;
  pedido_estado_final: string | null;
  intento_pago_consolidado_id: string | null;
};

type ApiOk =
  | {
      ok: true;
      absorbed: true;
      reason:
        | "not_payment_event"
        | "missing_payment_id"
        | "duplicate_delivery"
        | "payment_without_external_reference"
        | "payment_status_ignored"
        | "tienda_inactiva"
        | "cuenta_no_coincide"
        | "intento_de_otra_tienda"
        | "payment_order_mismatch";
      paymentId?: string;
    }
  | {
      ok: true;
      absorbed: true;
      reason: "payment_processed";
      payment_id: string;
      intento_pago_id: string;
      mp_status: string | null;
      signature_verified: boolean;
      fallback_used: boolean;
      verification_mode: "signature" | "lookup_fallback" | "dev_bypass";
      rpc: RpcRow | null;
    };

type ApiErr = {
  error: string;
  detail?: string;
  consolidacion_codigo?: string | null;
  pedido_estado_final?: string | null;
  intento_pago_consolidado_id?: string | null;
};

// The store a notification is processed for: every account, payment and
// attempt check is scoped to its company and seller account.
export type MercadoPagoStoreContext = {
  empresaId: string;
  mpUserId: number;
  liveMode: boolean;
  accessToken: string;
  webhookSecret: string;
  // Only set while the store's previous secret is still inside its window.
  previousWebhookSecret: string | null;
  acceptUnstampedAttempts: boolean;
};

export type MercadoPagoWebhookPolicy = {
  devWebhookMode: boolean;
  lookupFallbackEnabled: boolean;
  maxSignatureAgeSeconds: number;
};

type ProcessParams = {
  req: NextApiRequest;
  res: NextApiResponse<ApiOk | ApiErr>;
  traceId: string;
  store: MercadoPagoStoreContext;
  policy: MercadoPagoWebhookPolicy;
  createSupabaseClient: () => SupabaseClient;
};

const MP_WEBHOOK_MAX_FUTURE_SKEW_SECONDS = 30;

class MpPaymentLookupError extends Error {
  readonly status: number;

  constructor(paymentId: string, status: number, text: string) {
    super(`MercadoPago GET /v1/payments/${paymentId} failed: ${status} ${text}`);
    this.name = "MpPaymentLookupError";
    this.status = status;
  }
}

function assertStoreContext(store: MercadoPagoStoreContext): void {
  if (
    !Number.isSafeInteger(store.mpUserId) ||
    store.mpUserId <= 0 ||
    typeof store.liveMode !== "boolean"
  ) {
    throw new Error("invalid_store_context");
  }
}

// Field every trace line of a resolved store carries.
function companyScope(store: Pick<MercadoPagoStoreContext, "empresaId">): { empresaId: string } {
  return { empresaId: store.empresaId };
}

function getSingleQueryValue(
  value: string | string[] | undefined
): string | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

function parseHeaderSignature(headerValue: string | null): {
  ts: string | null;
  v1: string | null;
} {
  if (!headerValue) return { ts: null, v1: null };

  let ts: string | null = null;
  let v1: string | null = null;

  for (const rawPart of headerValue.split(",")) {
    const [rawKey, rawValue] = rawPart.split("=", 2);
    const key = rawKey?.trim();
    const value = rawValue?.trim();

    if (!key || !value) continue;
    if (key === "ts") ts = value;
    if (key === "v1") v1 = value;
  }

  return { ts, v1 };
}

function safeCompareHex(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "hex");
  const bBuf = Buffer.from(b, "hex");

  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function normalizeSignatureDataId(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return /^[a-z0-9]+$/i.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

function buildWebhookManifest(params: {
  dataId: string | null;
  xRequestId: string;
  ts: string;
}): string {
  const parts: string[] = [];

  if (params.dataId) {
    parts.push(`id:${params.dataId}`);
  }

  parts.push(`request-id:${params.xRequestId}`);
  parts.push(`ts:${params.ts}`);

  return `${parts.join(";")};`;
}

function parseUnixTimestamp(ts: string | null): number | null {
  if (!ts) return null;
  if (!/^\d+$/.test(ts)) return null;

  const parsed = Number(ts);

  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

function isUniqueViolation(error: { code?: string } | null | undefined): boolean {
  return error?.code === "23505";
}

function getDuplicateReason(message: string): "duplicate_x_request_id" | "duplicate_provider_event_id" {
  if (message.includes("ux_mp_webhook_recepcion_provider_event_id")) {
    return "duplicate_provider_event_id";
  }

  return "duplicate_x_request_id";
}

function resolveWebhookPaymentId(
  req: NextApiRequest,
  body?: MpWebhookBody
): string | null {
  return (
    getSingleQueryValue(req.query["data.id"]) ??
    (body?.data?.id != null ? String(body.data.id) : null) ??
    getSingleQueryValue(req.query.id) ??
    null
  );
}

type SignatureStore = Pick<MercadoPagoStoreContext, "empresaId" | "webhookSecret" | "previousWebhookSecret">;

function validateMpWebhookSignature(
  req: NextApiRequest,
  paymentId: string | null,
  store: SignatureStore,
  maxSignatureAgeSeconds: number
): SignatureValidationResult {
  const scope = companyScope(store);

  if (!store.webhookSecret) {
    return {
      ok: false,
      reason: "missing_secret",
      ts: null,
      tsUnix: null,
      xRequestId: null,
      usedPreviousSecret: false,
    };
  }

  const xSignature = req.headers["x-signature"];
  const xRequestId = req.headers["x-request-id"];

  const xSignatureValue =
    typeof xSignature === "string" ? xSignature : xSignature?.[0] ?? null;
  const xRequestIdValue =
    typeof xRequestId === "string" ? xRequestId : xRequestId?.[0] ?? null;

  const { ts, v1 } = parseHeaderSignature(xSignatureValue);

  const body = (req.body ?? {}) as MpWebhookBody;
  const queryDataId = normalizeSignatureDataId(getSingleQueryValue(req.query["data.id"]));
  const queryId = getSingleQueryValue(req.query.id);
  const bodyDataId = body.data?.id != null ? String(body.data.id) : null;
  const signatureDataId = queryDataId;
  const v1Preview = v1 ? `${v1.slice(0, 8)}...${v1.slice(-4)}` : null;
  const xRequestIdPreview = xRequestIdValue
    ? `${xRequestIdValue.slice(0, 12)}...`
    : null;
  const tsUnix = parseUnixTimestamp(ts);

  console.log("[mp-webhook] signature_inputs", {
    ...scope,
    tsParsed: ts,
    tsUnix,
    v1Preview,
    xRequestIdPreview,
    queryDataId,
    bodyDataId,
    queryId,
    signatureDataId,
    hasSecret: Boolean(store.webhookSecret),
  });

  if (!ts || !v1 || !xRequestIdValue) {
    console.log("[mp-webhook] signature_missing_inputs", {
      ...scope,
      tsParsed: ts,
      tsUnix,
      v1Preview,
      xRequestIdPreview,
      queryDataId,
      bodyDataId,
      queryId,
      signatureDataId,
      hasSecret: Boolean(store.webhookSecret),
    });
    return {
      ok: false,
      reason: "missing_inputs",
      ts,
      tsUnix,
      xRequestId: xRequestIdValue,
      usedPreviousSecret: false,
    };
  }

  if (tsUnix == null) {
    console.warn("[mp-webhook] signature_invalid_ts", {
      ...scope,
      tsParsed: ts,
      xRequestIdPreview,
      paymentId,
    });

    return {
      ok: false,
      reason: "invalid_ts",
      ts,
      tsUnix: null,
      xRequestId: xRequestIdValue,
      usedPreviousSecret: false,
    };
  }

  const nowUnix = Math.floor(Date.now() / 1000);

  if (tsUnix < nowUnix - maxSignatureAgeSeconds) {
    console.warn("[mp-webhook] signature_stale", {
      ...scope,
      tsUnix,
      nowUnix,
      maxAgeSeconds: maxSignatureAgeSeconds,
      xRequestIdPreview,
      paymentId,
    });

    return {
      ok: false,
      reason: "stale_ts",
      ts,
      tsUnix,
      xRequestId: xRequestIdValue,
      usedPreviousSecret: false,
    };
  }

  if (tsUnix > nowUnix + MP_WEBHOOK_MAX_FUTURE_SKEW_SECONDS) {
    console.warn("[mp-webhook] signature_future_ts", {
      ...scope,
      tsUnix,
      nowUnix,
      maxFutureSkewSeconds: MP_WEBHOOK_MAX_FUTURE_SKEW_SECONDS,
      xRequestIdPreview,
      paymentId,
    });

    return {
      ok: false,
      reason: "future_ts",
      ts,
      tsUnix,
      xRequestId: xRequestIdValue,
      usedPreviousSecret: false,
    };
  }

  const manifest = buildWebhookManifest({
    dataId: signatureDataId,
    xRequestId: xRequestIdValue,
    ts,
  });

  const calculated = crypto
    .createHmac("sha256", store.webhookSecret)
    .update(manifest)
    .digest("hex");

  const currentSecretMatch = safeCompareHex(calculated, v1);
  const previousSecretMatch =
    !currentSecretMatch &&
    Boolean(store.previousWebhookSecret) &&
    safeCompareHex(
      crypto.createHmac("sha256", store.previousWebhookSecret as string).update(manifest).digest("hex"),
      v1
    );
  const signatureMatch = currentSecretMatch || previousSecretMatch;

  console.log("[mp-webhook] signature_compare", {
    ...scope,
    tsParsed: ts,
    tsUnix,
    v1Preview,
    xRequestIdPreview,
    queryDataId,
    bodyDataId,
    queryId,
    signatureDataId,
    manifest,
    calculatedPreview: `${calculated.slice(0, 8)}...${calculated.slice(-4)}`,
    receivedPreview: `${v1.slice(0, 8)}...${v1.slice(-4)}`,
    signatureMatch,
  });

  return {
    ok: signatureMatch,
    reason: signatureMatch ? "ok" : "invalid_signature",
    ts,
    tsUnix,
    xRequestId: xRequestIdValue,
    usedPreviousSecret: previousSecretMatch,
  };
}

function isRpcSemanticSuccess(rpcRow: RpcRow | null): boolean {
  if (!rpcRow?.ok) return false;

  switch (rpcRow.codigo_resultado) {
    case "sin_cambios_idempotente":
    case "intento_actualizado":
    case "intento_aprobado_y_consolidado":
      return true;
    default:
      return false;
  }
}

function isRpcNonConsolidatedApproved(rpcRow: RpcRow | null): boolean {
  return rpcRow?.codigo_resultado === "intento_aprobado_no_consolidado";
}

function getVerificationMode(params: {
  devBypass: boolean;
  signatureOk: boolean;
  fallbackUsed: boolean;
}): "signature" | "lookup_fallback" | "dev_bypass" {
  if (params.devBypass) return "dev_bypass";
  return params.signatureOk && !params.fallbackUsed ? "signature" : "lookup_fallback";
}

export function getTraceId(req: NextApiRequest): string {
  const xRequestId = req.headers["x-request-id"];
  const value = typeof xRequestId === "string" ? xRequestId : xRequestId?.[0] ?? null;
  return value?.trim() || crypto.randomUUID();
}

function isDevBypassEnabled(req: NextApiRequest, policy: MercadoPagoWebhookPolicy): boolean {
  if (process.env.NODE_ENV === "production" || !policy.devWebhookMode) {
    return false;
  }

  const raw = req.headers["x-dev-webhook-bypass"];
  const value = typeof raw === "string" ? raw : raw?.[0] ?? null;
  return value === "1";
}

function getMockPaymentFromBody(body: MpWebhookBody): MpPaymentResponse | null {
  const mock = body.dev_mock_payment;

  if (!mock?.id) return null;

  return {
    id: mock.id,
    status: mock.status ?? null,
    status_detail: mock.status_detail ?? null,
    external_reference: mock.external_reference?.trim() ?? null,
    collector_id: mock.collector_id ?? null,
    live_mode: mock.live_mode ?? null,
  };
}

function mapMpStatusToInternal(
  mpStatus: string | null | undefined
): "aprobado" | "rechazado" | "cancelado" | null {
  switch ((mpStatus ?? "").toLowerCase()) {
    case "approved":
      return "aprobado";
    case "rejected":
      return "rechazado";
    case "cancelled":
      return "cancelado";
    default:
      return null;
  }
}

async function fetchMpPayment(paymentId: string, accessToken: string): Promise<MpPaymentResponse> {
  if (!accessToken) {
    throw new Error("Missing access token");
  }

  const resp = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new MpPaymentLookupError(paymentId, resp.status, text);
  }

  return (await resp.json()) as MpPaymentResponse;
}

async function registerWebhookReceipt(
  supabase: SupabaseClient,
  payload: WebhookReceiptInsert
): Promise<WebhookReceiptRegistration> {
  const { error } = await supabase.from("webhook_recepcion_mp").insert(payload);

  if (!error) {
    return { ok: true, duplicate: false };
  }

  if (isUniqueViolation(error)) {
    return {
      ok: true,
      duplicate: true,
      reason: getDuplicateReason(error.message ?? ""),
    };
  }

  return {
    ok: false,
    duplicate: false,
    detail: error.message,
  };
}

async function updateWebhookReceiptStatus(
  supabase: SupabaseClient,
  xRequestId: string | null,
  estado: "procesado" | "absorbido" | "error",
  detalle: string,
  scope: { empresaId: string }
): Promise<void> {
  if (!xRequestId) return;

  const { error } = await supabase
    .from("webhook_recepcion_mp")
    .update({
      estado,
      detalle,
      procesado_en: new Date().toISOString(),
    })
    .eq("x_request_id", xRequestId)
    .eq("empresa_id", scope.empresaId);

  if (error) {
    console.error("[mp-webhook] receipt_status_update_failed", {
      ...scope,
      xRequestId,
      estado,
      detalle,
      error: error.message,
    });
  }
}

// A receipt that is still waiting for its delivery to be finished: the
// response that left it so asked Mercado Pago to retry. 'procesado' and
// 'absorbido' are final; a delivery that collides with one is a true duplicate.
const UNFINISHED_RECEIPT_STATES: readonly string[] = ["recibido", "error"];

type DuplicateReceiptLookup = {
  receipt: { xRequestId: string; estado: string } | null;
  readError: string | null;
};

// Reads the receipt a duplicate collided with, by the column that collided and
// scoped to the store: a receipt of another company, one recorded before
// empresa_id existed, or an absent receipt looks like "not found". A failed
// read is distinct: its processing state is unknown and the delivery must retry.
async function readDuplicateReceipt(
  supabase: SupabaseClient,
  column: "x_request_id" | "provider_event_id",
  value: string,
  empresaId: string
): Promise<DuplicateReceiptLookup> {
  try {
    const { data, error } = await supabase
      .from("webhook_recepcion_mp")
      .select("x_request_id, estado")
      .eq(column, value)
      .eq("empresa_id", empresaId)
      .maybeSingle();

    if (error) return { receipt: null, readError: error.message };
    if (!data) return { receipt: null, readError: null };

    const row = data as { x_request_id: string; estado: string };
    return { receipt: { xRequestId: row.x_request_id, estado: row.estado }, readError: null };
  } catch (err) {
    return { receipt: null, readError: err instanceof Error ? err.message : "unknown_error" };
  }
}

function duplicateDecision(
  existing: DuplicateReceiptLookup
): "reprocess" | "absorb_terminal" | "absorb_not_found" | "retry_read_failed" {
  if (existing.receipt) {
    return UNFINISHED_RECEIPT_STATES.includes(existing.receipt.estado) ? "reprocess" : "absorb_terminal";
  }

  return existing.readError !== null ? "retry_read_failed" : "absorb_not_found";
}

function accountMatchesNotification(store: MercadoPagoStoreContext, body: MpWebhookBody, providerMode = store.liveMode): boolean {
  return (
    body.user_id != null &&
    String(body.user_id) === String(store.mpUserId) &&
    body.live_mode === providerMode
  );
}

function accountMatchesPayment(store: MercadoPagoStoreContext, payment: MpPaymentResponse, providerMode = store.liveMode): boolean {
  return (
    payment.collector_id != null &&
    String(payment.collector_id) === String(store.mpUserId) &&
    payment.live_mode === providerMode
  );
}

// An inactive store never processes a payment and never fetches one. Its
// deliveries stay auditable only when authentic: the signature is verified with
// the store's own secret (current, or previous inside its window) exactly as
// for an active store, and only then is the receipt recorded with empresa_id.
// A non-payment event, or a verified one without a payment id, is absorbed
// without a receipt (the receipt needs a payment id).
export async function absorbInactiveStoreDelivery(params: {
  req: NextApiRequest;
  res: NextApiResponse<ApiOk | ApiErr>;
  traceId: string;
  empresaId: string;
  webhookSecret: string;
  previousWebhookSecret: string | null;
  policy: MercadoPagoWebhookPolicy;
  supabase: SupabaseClient;
}) {
  const { req, res, traceId, empresaId, supabase } = params;
  const body = (req.body ?? {}) as MpWebhookBody;
  const paymentId = resolveWebhookPaymentId(req, body);
  const eventType =
    body.type ??
    getSingleQueryValue(req.query.type) ??
    getSingleQueryValue(req.query.topic);
  const absorbed = (receiptRecorded: boolean) => {
    console.log("[mp-webhook] absorbed", {
      traceId,
      empresaId,
      reason: "tienda_inactiva",
      receiptRecorded,
    });
    return res.status(200).json({ ok: true, absorbed: true, reason: "tienda_inactiva" });
  };

  if (eventType !== "payment") return absorbed(false);

  const signatureResult = validateMpWebhookSignature(
    req,
    paymentId,
    {
      empresaId,
      webhookSecret: params.webhookSecret,
      previousWebhookSecret: params.previousWebhookSecret,
    },
    params.policy.maxSignatureAgeSeconds
  );

  console.log("[mp-webhook] signature", {
    traceId,
    empresaId,
    signatureOk: signatureResult.ok,
    signatureReason: signatureResult.reason,
  });

  if (!signatureResult.ok) {
    return res.status(401).json({ error: "invalid_webhook_signature" });
  }

  if (!paymentId) return absorbed(false);

  const registration = await registerWebhookReceipt(supabase, {
    provider_event_id: body.id != null ? String(body.id) : null,
    x_request_id: signatureResult.xRequestId as string,
    payment_id: paymentId,
    topic: eventType,
    action: body.action ?? null,
    signature_ts: signatureResult.tsUnix as number,
    trace_id: traceId,
    verification_mode: "signature",
    empresa_id: empresaId,
  });

  console.log("[mp-webhook] receipt_registration", {
    traceId,
    empresaId,
    paymentId,
    xRequestId: signatureResult.xRequestId,
    registration,
  });

  if (!registration.ok) {
    return res.status(500).json({
      error: "webhook_receipt_registration_failed",
      detail: "detail" in registration ? registration.detail : "unknown_error",
    });
  }

  if (!registration.duplicate) {
    await updateWebhookReceiptStatus(
      supabase,
      signatureResult.xRequestId,
      "absorbido",
      "tienda_inactiva",
      { empresaId }
    );
  }

  return absorbed(!registration.duplicate);
}

export async function processMercadoPagoWebhook(params: ProcessParams) {
  const { req, res, traceId, store, policy, createSupabaseClient } = params;

  assertStoreContext(store);

  const scope = companyScope(store);
  const body = (req.body ?? {}) as MpWebhookBody;
  const paymentId = resolveWebhookPaymentId(req, body);

  const eventType =
    body.type ??
    getSingleQueryValue(req.query.type) ??
    getSingleQueryValue(req.query.topic);

  console.log("[mp-webhook] incoming", {
    traceId,
    ...scope,
    method: req.method,
    eventType,
    bodyType: body.type ?? null,
    bodyAction: body.action ?? null,
    queryDataId: getSingleQueryValue(req.query["data.id"]),
    bodyDataId: body.data?.id != null ? String(body.data.id) : null,
    devBypass: isDevBypassEnabled(req, policy),
  });

  if (eventType !== "payment") {
    console.log("[mp-webhook] absorbed", {
      traceId,
      ...scope,
      reason: "not_payment_event",
      eventType,
    });
    return res.status(200).json({
      ok: true,
      absorbed: true,
      reason: "not_payment_event",
    });
  }

  const devBypass = isDevBypassEnabled(req, policy);
  const signatureResult: SignatureValidationResult = devBypass
    ? {
        ok: true,
        reason: "ok" as const,
        ts: null,
        tsUnix: null,
        xRequestId: null,
        usedPreviousSecret: false,
      }
    : validateMpWebhookSignature(req, paymentId, store, policy.maxSignatureAgeSeconds);
  const signatureOk = signatureResult.ok;
  const lookupFallbackEnabled = !devBypass && policy.lookupFallbackEnabled;
  const shouldAttemptLookupFallback = !signatureOk && lookupFallbackEnabled && Boolean(paymentId);

  console.log("[mp-webhook] signature", {
    traceId,
    ...scope,
    signatureOk,
    signatureReason: signatureResult.reason,
    devBypass,
    lookupFallbackEnabled,
    shouldAttemptLookupFallback,
  });

  if (!signatureOk && !shouldAttemptLookupFallback) {
    return res.status(401).json({ error: "invalid_webhook_signature" });
  }

  if (signatureResult.usedPreviousSecret) {
    console.log("[mp-webhook] signature_previous_secret_used", { traceId, ...scope });
  }

  console.log("[mp-webhook] payment_id", {
    traceId,
    ...scope,
    paymentId,
  });

  if (!paymentId) {
    console.log("[mp-webhook] absorbed", {
      traceId,
      ...scope,
      reason: "missing_payment_id",
    });
    return res.status(200).json({
      ok: true,
      absorbed: true,
      reason: "missing_payment_id",
    });
  }

  const supabase = createSupabaseClient();

  // The receipt this delivery finishes. It is the delivery's own, unless the
  // insert collided with an unfinished receipt recorded under another request id.
  let receiptRequestId = signatureResult.xRequestId;

  // Absorbs a delivery and records why on its receipt.
  async function absorbWithReason(reason: "cuenta_no_coincide" | "intento_de_otra_tienda" | "payment_order_mismatch") {
    await updateWebhookReceiptStatus(supabase, receiptRequestId, "absorbido", reason, scope);

    console.log("[mp-webhook] absorbed", {
      traceId,
      ...scope,
      reason,
      paymentId,
    });
    return res.status(200).json({
      ok: true,
      absorbed: true,
      reason,
    });
  }

  try {
    if (!devBypass && signatureOk && signatureResult.xRequestId && signatureResult.tsUnix != null) {
      const registration = await registerWebhookReceipt(supabase, {
        provider_event_id: body.id != null ? String(body.id) : null,
        x_request_id: signatureResult.xRequestId,
        payment_id: paymentId,
        topic: eventType ?? null,
        action: body.action ?? null,
        signature_ts: signatureResult.tsUnix,
        trace_id: traceId,
        verification_mode: "signature",
        empresa_id: store.empresaId,
      });

      console.log("[mp-webhook] receipt_registration", {
        traceId,
        ...scope,
        paymentId,
        xRequestId: signatureResult.xRequestId,
        providerEventId: body.id != null ? String(body.id) : null,
        registration,
      });

      if (!registration.ok) {
        return res.status(500).json({
          error: "webhook_receipt_registration_failed",
          detail: "detail" in registration ? registration.detail : "unknown_error",
        });
      }

      if (registration.duplicate) {
        const duplicateColumn =
          registration.reason === "duplicate_provider_event_id" ? "provider_event_id" : "x_request_id";
        const existing = await readDuplicateReceipt(
          supabase,
          duplicateColumn,
          duplicateColumn === "provider_event_id" ? String(body.id) : signatureResult.xRequestId,
          store.empresaId
        );
        const decision = duplicateDecision(existing);

        const duplicateLog = decision === "retry_read_failed" ? console.error : console.log;
        duplicateLog("[mp-webhook] receipt_duplicate", {
          traceId,
          ...scope,
          paymentId,
          reason: registration.reason,
          decision,
          receiptEstado: existing.receipt?.estado ?? null,
          readError: existing.readError,
        });

        if (decision === "retry_read_failed") {
          // Do not acknowledge an unknown outcome or mutate a receipt we could
          // not read; a later delivery can determine whether it needs processing.
          return res.status(500).json({ error: "webhook_receipt_lookup_failed" });
        }

        if (decision !== "reprocess") {
          return res.status(200).json({
            ok: true,
            absorbed: true,
            reason: "duplicate_delivery",
            paymentId,
          });
        }

        // The delivery lost the insert to an unfinished receipt: finish that
        // receipt instead of recording a second one. If the winner is still
        // processing, both finish it; the RPC locks the attempt and is
        // idempotent.
        receiptRequestId = existing.receipt.xRequestId;
      }
    }

    // Only the per-store route requires stamped attempts. Legacy, dev bypass
    // and lookup fallback cannot opt into this exception. Seller and HMAC are
    // checked before the authenticated identity call, after receipt dedup.
    const testProviderModeException = !store.acceptUnstampedAttempts &&
      !devBypass && signatureOk && !shouldAttemptLookupFallback &&
      store.liveMode === false && body.live_mode === true &&
      accountMatchesNotification(store, body, true);
    let expectedProviderMode = store.liveMode;
    if (testProviderModeException) {
      const identity = await verifyMercadoPagoTestIdentity(store.accessToken, store.mpUserId);
      if (identity === "unavailable") {
        await updateWebhookReceiptStatus(supabase, receiptRequestId, "error", "account_identity_unavailable", scope);
        return res.status(502).json({ error: "account_identity_unavailable" });
      }
      if (identity !== "verified") return await absorbWithReason("cuenta_no_coincide");
      expectedProviderMode = true;
    }
    if (!accountMatchesNotification(store, body, expectedProviderMode)) {
      return await absorbWithReason("cuenta_no_coincide");
    }

    let mpPayment: MpPaymentResponse;
    const mockPayment = devBypass ? getMockPaymentFromBody(body) : null;

    if (mockPayment) {
      mpPayment = mockPayment;
      console.log("[mp-webhook] payment_lookup_mock", {
        traceId,
        paymentId,
        mpPayment,
      });
    } else {
      try {
        mpPayment = await fetchMpPayment(paymentId, store.accessToken);
        console.log("[mp-webhook] payment_lookup", {
          traceId,
          ...scope,
          paymentId,
          mpPaymentId: String(mpPayment.id),
          mpStatus: mpPayment.status ?? null,
          externalReference: mpPayment.external_reference ?? null,
        });
      } catch (err) {
        // Every lookup failure is retryable, "not found" and "forbidden"
        // included: a just-created payment can be invisible for a moment, and
        // a payment id of another account keeps failing until Mercado Pago
        // gives up, which is safer than losing a real payment.
        // The upstream error body is never echoed or logged.
        const detail = err instanceof MpPaymentLookupError
          ? `MercadoPago GET /v1/payments/${paymentId} failed: ${err.status}`
          : err instanceof Error ? err.message : "unknown_error";

        console.error("[mp-webhook] payment lookup failed", {
          traceId,
          ...scope,
          paymentId,
          eventType,
          action: body.action ?? null,
          reason: "payment_lookup_failed",
          detail,
        });

        await updateWebhookReceiptStatus(
          supabase,
          receiptRequestId,
          "error",
          "payment_lookup_failed",
          scope
        );

        return res.status(502).json({
          error: "payment_lookup_failed",
          detail,
        });
      }
    }

    if (!accountMatchesPayment(store, mpPayment, expectedProviderMode)) {
      return await absorbWithReason("cuenta_no_coincide");
    }

    const externalId = String(mpPayment.id);
    const externalReference = mpPayment.external_reference?.trim() ?? null;
    const mpStatus = mpPayment.status ?? null;
    const internalTargetStatus = mapMpStatusToInternal(mpStatus);
    const verificationMode = getVerificationMode({
      devBypass,
      signatureOk,
      fallbackUsed: shouldAttemptLookupFallback,
    });
    const signatureVerified = !devBypass && signatureOk;

    console.log("[mp-webhook] payment_resolved", {
      traceId,
      ...scope,
      externalId,
      externalReference,
      mpStatus,
      internalTargetStatus,
      signatureOk,
      signatureVerified,
      fallbackUsed: shouldAttemptLookupFallback,
      verificationMode,
    });

    if (shouldAttemptLookupFallback) {
      console.warn("[mp-webhook] processing via lookup fallback", {
        traceId,
        paymentId: externalId,
        externalReference,
        mpStatus,
      });
    }

    if (!externalReference) {
      await updateWebhookReceiptStatus(
        supabase,
        receiptRequestId,
        "absorbido",
        "payment_without_external_reference",
        scope
      );

      console.log("[mp-webhook] absorbed", {
        traceId,
        ...scope,
        reason: "payment_without_external_reference",
        paymentId,
      });
      return res.status(200).json({
        ok: true,
        absorbed: true,
        reason: "payment_without_external_reference",
      });
    }

    const ownAttemptQuery = supabase
      .from("intento_pago")
      .select(testProviderModeException ? "id, pedido_id" : "id")
      .eq("id", externalReference)
      .eq("empresa_id", store.empresaId);
    const attemptQuery = store.acceptUnstampedAttempts
      ? ownAttemptQuery.or(`mp_user_id.is.null,mp_user_id.eq.${store.mpUserId}`)
      : ownAttemptQuery.eq("mp_user_id", store.mpUserId);

    const { data: existingIntent, error: existingIntentErr } = await attemptQuery
      .maybeSingle<{ id: string; pedido_id?: string }>();

    console.log("[mp-webhook] correlation", {
      traceId,
      ...scope,
      externalReference,
      foundIntent: Boolean(existingIntent),
      readError: existingIntentErr?.message ?? null,
      fallbackUsed: shouldAttemptLookupFallback,
    });

    if (existingIntentErr) {
      await updateWebhookReceiptStatus(
        supabase,
        receiptRequestId,
        "error",
        "db_read_failed",
        scope
      );

      return res.status(500).json({
        error: "db_read_failed",
        detail: existingIntentErr.message,
      });
    }

    if (!existingIntent) {
      return await absorbWithReason("intento_de_otra_tienda");
    }

    if (testProviderModeException) {
      // Authoritative payment + tenant-scoped order, never notification money
      // or metadata. Keep all validation before the snapshot/RPC mutations.
      const { data: order, error: orderError } = await supabase
        .from("pedido")
        .select("id, total")
        .eq("id", existingIntent.pedido_id)
        .eq("empresa_id", store.empresaId)
        .maybeSingle();
      if (orderError) {
        await updateWebhookReceiptStatus(supabase, receiptRequestId, "error", "order_lookup_failed", scope);
        return res.status(500).json({ error: "order_lookup_failed" });
      }
      const total = typeof order?.total === "number" || typeof order?.total === "string"
        ? Number(order.total) : NaN;
      if (!existingIntent.pedido_id || !order || String(mpPayment.id) !== paymentId ||
          mpPayment.currency_id !== "UYU" || typeof mpPayment.transaction_amount !== "number" ||
          !Number.isFinite(total) || total <= 0 || mpPayment.transaction_amount !== total) {
        return await absorbWithReason("payment_order_mismatch");
      }
    }

    const nowIso = new Date().toISOString();

    const { error: updateErr } = await supabase
      .from("intento_pago")
      .update({
        external_id: externalId,
        notificado_en: nowIso,
        ultimo_evento_tipo: body.action ?? "payment.webhook",
        ultimo_evento_payload: mpPayment, // snapshot confirmado del pago
      })
      .eq("id", externalReference)
      .eq("empresa_id", store.empresaId);

    console.log("[mp-webhook] snapshot_update", {
      traceId,
      ...scope,
      intentoPagoId: externalReference,
      externalId,
      updateOk: !updateErr,
      updateError: updateErr?.message ?? null,
    });

    if (updateErr) {
      await updateWebhookReceiptStatus(
        supabase,
        receiptRequestId,
        "error",
        "db_update_failed",
        scope
      );

      return res.status(500).json({
        error: "db_update_failed",
        detail: updateErr.message,
      });
    }

    if (!internalTargetStatus) {
      await updateWebhookReceiptStatus(
        supabase,
        receiptRequestId,
        "absorbido",
        "payment_status_ignored",
        scope
      );

      console.log("[mp-webhook] absorbed", {
        traceId,
        ...scope,
        reason: "payment_status_ignored",
        mpStatus,
      });
      return res.status(200).json({
        ok: true,
        absorbed: true,
        reason: "payment_status_ignored",
      });
    }

    const { data: rpcData, error: rpcErr } = await supabase.rpc(
      "procesar_notificacion_intento_pago",
      {
        p_intento_pago_id: externalReference,
        p_estado_objetivo: internalTargetStatus,
      }
    );

    const rpcRow = Array.isArray(rpcData)
      ? ((rpcData[0] ?? null) as RpcRow | null)
      : ((rpcData ?? null) as RpcRow | null);

    console.log("[mp-webhook] rpc", {
      traceId,
      ...scope,
      intentoPagoId: externalReference,
      internalTargetStatus,
      rpcError: rpcErr?.message ?? null,
      verificationMode,
      rpcRow,
    });

    if (rpcErr) {
      await updateWebhookReceiptStatus(
        supabase,
        receiptRequestId,
        "error",
        "rpc_failed",
        scope
      );

      return res.status(500).json({
        error: "rpc_failed",
        detail: rpcErr.message,
      });
    }

    if (!rpcRow) {
      await updateWebhookReceiptStatus(
        supabase,
        receiptRequestId,
        "error",
        "rpc_without_result",
        scope
      );

      console.error("[mp-webhook] rpc semantic failure", {
        traceId,
        ...scope,
        intentoPagoId: externalReference,
        paymentId: externalId,
        reason: "rpc_without_result",
      });

      return res.status(500).json({
        error: "rpc_without_result",
      });
    }

    if (!isRpcSemanticSuccess(rpcRow)) {
      await updateWebhookReceiptStatus(
        supabase,
        receiptRequestId,
        "error",
        `rpc_semantic_failure:${rpcRow.codigo_resultado}`,
        scope
      );

      console.error("[mp-webhook] rpc semantic failure", {
        traceId,
        ...scope,
        intentoPagoId: externalReference,
        paymentId: externalId,
        verificationMode,
        codigoResultado: rpcRow.codigo_resultado,
        rpcOk: rpcRow.ok,
        consolidacionOk: rpcRow.consolidacion_ok,
        consolidacionCodigo: rpcRow.consolidacion_codigo,
        pedidoEstadoFinal: rpcRow.pedido_estado_final,
        intentoPagoConsolidadoId: rpcRow.intento_pago_consolidado_id,
      });

      if (isRpcNonConsolidatedApproved(rpcRow)) {
        return res.status(409).json({
          error: "payment_approved_not_consolidated",
          detail: rpcRow.codigo_resultado,
          consolidacion_codigo: rpcRow.consolidacion_codigo,
          pedido_estado_final: rpcRow.pedido_estado_final,
          intento_pago_consolidado_id: rpcRow.intento_pago_consolidado_id,
        });
      }

      return res.status(409).json({
        error: "rpc_semantic_failure",
        detail: rpcRow.codigo_resultado,
      });
    }

    console.log("[mp-webhook] payment processed", {
      traceId,
      ...scope,
      paymentId: externalId,
      intentoPagoId: externalReference,
      verificationMode,
      signatureVerified,
      fallbackUsed: shouldAttemptLookupFallback,
      mpStatus,
      codigoResultado: rpcRow.codigo_resultado,
    });

    await updateWebhookReceiptStatus(
      supabase,
      receiptRequestId,
      "procesado",
      rpcRow.codigo_resultado,
      scope
    );

    return res.status(200).json({
      ok: true,
      absorbed: true,
      reason: "payment_processed",
      payment_id: externalId,
      intento_pago_id: externalReference,
      mp_status: mpStatus,
      signature_verified: signatureVerified,
      fallback_used: shouldAttemptLookupFallback,
      verification_mode: verificationMode,
      rpc: rpcRow,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown_error";
    console.error("[mp-webhook] unexpected", {
      traceId,
      ...scope,
      detail,
    });

    await updateWebhookReceiptStatus(
      supabase,
      receiptRequestId,
      "error",
      "webhook_processing_failed",
      scope
    );

    return res.status(500).json({
      error: "webhook_processing_failed",
      detail,
    });
  }
}

// --- Store resolution shared by the per-store route and the legacy route -----

export type MercadoPagoStoreRow = {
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

export type MercadoPagoStoreRowFilter = { column: "webhook_key" | "empresa_id"; value: string };

type StoreSecrets =
  | { ok: true; accessToken: string | null; webhookSecret: string; previousWebhookSecret: string | null }
  | { ok: false; reason: "key_missing" | "decryption_failed" };

const STORE_ROW_COLUMNS =
  "empresa_id, mp_user_id, live_mode, access_token_enc, webhook_secret_enc, previous_webhook_secret_enc, previous_secret_valid_until, key_version, estado";

export async function loadMercadoPagoStoreRow(
  supabase: SupabaseClient,
  filter: MercadoPagoStoreRowFilter
): Promise<{ ok: true; row: MercadoPagoStoreRow | null } | { ok: false }> {
  try {
    const { data, error } = await supabase
      .from("empresa_mercadopago")
      .select(STORE_ROW_COLUMNS)
      .eq(filter.column, filter.value)
      .maybeSingle();

    if (error) return { ok: false };
    return { ok: true, row: (data as MercadoPagoStoreRow | null) ?? null };
  } catch {
    return { ok: false };
  }
}

// Mercado Pago retries a 503, so a lookup that failed is never a silent drop.
export function respondStoreLookupFailed(res: NextApiResponse, traceId: string) {
  console.error("[mp-webhook] store_lookup_failed", { traceId });
  res.setHeader("Cache-Control", "no-store");
  return res.status(503).json({ error: "store_lookup_failed" });
}

// The access token is opened only for stores that fetch payments; an inactive
// store needs just its webhook secrets to authenticate a delivery.
function openStoreSecrets(row: MercadoPagoStoreRow, options: { withAccessToken: boolean }): StoreSecrets {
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

function respondSecretsUnavailable(params: {
  res: NextApiResponse;
  traceId: string;
  empresaId: string;
  active: boolean;
  reason: "key_missing" | "decryption_failed";
}) {
  const { res, traceId, empresaId, reason } = params;

  if (!params.active) {
    // Nothing to deliver for a disabled store: absorb, no receipt, no retry.
    console.warn("[mp-webhook] inactive_store_credentials_unavailable", { traceId, empresaId, reason });
    return res.status(200).json({ ok: true, absorbed: true, reason: "tienda_inactiva" });
  }

  console.error("[mp-webhook] credentials_unavailable", { traceId, empresaId, reason });
  res.setHeader("Cache-Control", "no-store");
  return res.status(503).json({ error: "credentials_unavailable" });
}

// Processes a delivery for a resolved store row: opens its sealed secrets
// (failing closed), absorbs an inactive store after authenticating the
// delivery, and otherwise runs the shared processing with its credentials.
export async function processStoreDelivery(params: {
  req: NextApiRequest;
  res: NextApiResponse<ApiOk | ApiErr>;
  traceId: string;
  supabase: SupabaseClient;
  row: MercadoPagoStoreRow;
  policy: MercadoPagoWebhookPolicy;
  acceptUnstampedAttempts: boolean;
}) {
  const { req, res, traceId, supabase, row, policy } = params;
  const active = row.estado === "activo";
  const secrets = openStoreSecrets(row, { withAccessToken: active });

  if (secrets.ok === false) {
    return respondSecretsUnavailable({ res, traceId, empresaId: row.empresa_id, active, reason: secrets.reason });
  }

  if (!active) {
    return absorbInactiveStoreDelivery({
      req,
      res,
      traceId,
      empresaId: row.empresa_id,
      webhookSecret: secrets.webhookSecret,
      previousWebhookSecret: secrets.previousWebhookSecret,
      policy,
      supabase,
    });
  }

  return processMercadoPagoWebhook({
    req,
    res,
    traceId,
    store: {
      empresaId: row.empresa_id,
      mpUserId: Number(row.mp_user_id),
      liveMode: row.live_mode,
      accessToken: secrets.accessToken,
      webhookSecret: secrets.webhookSecret,
      previousWebhookSecret: secrets.previousWebhookSecret,
      acceptUnstampedAttempts: params.acceptUnstampedAttempts,
    },
    policy,
    createSupabaseClient: () => supabase,
  });
}
