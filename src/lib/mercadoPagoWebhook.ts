import type { NextApiRequest, NextApiResponse } from "next";
import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

// Shared processing of a Mercado Pago payment notification, parameterized by
// the store it belongs to. The legacy route (global credentials, no store) and
// the per-store route both call it. See odd/tasks/mercadopago-per-store.md,
// "W2 — Shared core" and "W3 — Per-store route".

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
  };
  date_created?: string;
  id?: string | number;
  live_mode?: boolean;
  type?: string;
  user_id?: string | number;
};

type MpPaymentResponse = {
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
        | "payment_lookup_failed"
        | "payment_without_external_reference"
        | "payment_not_correlatable"
        | "payment_status_ignored"
        | "tienda_inactiva"
        | "cuenta_no_coincide"
        | "intento_de_otra_tienda";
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

// The store a notification is processed for. `empresaId: null` is the legacy
// (global credentials) context: nothing is filtered by store or account.
// Otherwise `mpUserId` and `liveMode` are required and every account, payment
// and attempt check is scoped to that store.
export type MercadoPagoStoreContext = {
  empresaId: string | null;
  mpUserId: number | null;
  liveMode: boolean | null;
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
  if (store.empresaId === null) return;

  if (
    !Number.isSafeInteger(store.mpUserId) ||
    store.mpUserId <= 0 ||
    typeof store.liveMode !== "boolean"
  ) {
    throw new Error("invalid_store_context");
  }
}

// Fields every trace line of a store-scoped delivery carries. Legacy lines
// keep their exact shape.
function companyScope(store: Pick<MercadoPagoStoreContext, "empresaId">): { empresaId?: string } {
  return store.empresaId === null ? {} : { empresaId: store.empresaId };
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

  // The full computed signature is a debugging aid for the legacy route only.
  if (store.empresaId === null && process.env.MP_WEBHOOK_DEBUG_FULL === "true") {
    console.log("[mp-webhook] signature_compare_full", {
      xSignatureRaw: xSignatureValue,
      xRequestIdRaw: xRequestIdValue,
      tsParsed: ts,
      v1Raw: v1,
      calculated,
      manifest,
      signatureMatch,
    });
  }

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
    throw new Error("Missing MERCADOPAGO_ACCESS_TOKEN");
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
  scope: { empresaId?: string } = {}
): Promise<void> {
  if (!xRequestId) return;

  const { error } = await supabase
    .from("webhook_recepcion_mp")
    .update({
      estado,
      detalle,
      procesado_en: new Date().toISOString(),
    })
    .eq("x_request_id", xRequestId);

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

function accountMatchesNotification(store: MercadoPagoStoreContext, body: MpWebhookBody): boolean {
  return (
    body.user_id != null &&
    String(body.user_id) === String(store.mpUserId) &&
    body.live_mode === store.liveMode
  );
}

function accountMatchesPayment(store: MercadoPagoStoreContext, payment: MpPaymentResponse): boolean {
  return (
    payment.collector_id != null &&
    String(payment.collector_id) === String(store.mpUserId) &&
    payment.live_mode === store.liveMode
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
  const scoped = store.empresaId !== null;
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

  // Absorbs a delivery of a store-scoped route and records why on its receipt.
  async function absorbScoped(reason: "cuenta_no_coincide" | "intento_de_otra_tienda" | "payment_lookup_failed") {
    await updateWebhookReceiptStatus(supabase, signatureResult.xRequestId, "absorbido", reason, scope);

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
        ...(store.empresaId === null ? {} : { empresa_id: store.empresaId }),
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
        return res.status(200).json({
          ok: true,
          absorbed: true,
          reason: "duplicate_delivery",
          paymentId,
        });
      }
    }

    if (scoped && !accountMatchesNotification(store, body)) {
      return await absorbScoped("cuenta_no_coincide");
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
        // A store's token can only read its own account's payments: Mercado
        // Pago answers "not found" for anyone else's payment id.
        if (scoped && err instanceof MpPaymentLookupError && (err.status === 404 || err.status === 403)) {
          return await absorbScoped("payment_lookup_failed");
        }

        // A scoped route never echoes or logs the upstream error body.
        const detail = scoped && err instanceof MpPaymentLookupError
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
          signatureResult.xRequestId,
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

    if (scoped && !accountMatchesPayment(store, mpPayment)) {
      return await absorbScoped("cuenta_no_coincide");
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
        signatureResult.xRequestId,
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

    let attemptQuery = supabase
      .from("intento_pago")
      .select("id")
      .eq("id", externalReference);

    if (scoped) {
      attemptQuery = attemptQuery.eq("empresa_id", store.empresaId);
      attemptQuery = store.acceptUnstampedAttempts
        ? attemptQuery.or(`mp_user_id.is.null,mp_user_id.eq.${store.mpUserId}`)
        : attemptQuery.eq("mp_user_id", store.mpUserId);
    }

    const { data: existingIntent, error: existingIntentErr } = await attemptQuery.maybeSingle();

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
        signatureResult.xRequestId,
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
      if (scoped) {
        return await absorbScoped("intento_de_otra_tienda");
      }

      await updateWebhookReceiptStatus(
        supabase,
        signatureResult.xRequestId,
        "absorbido",
        "payment_not_correlatable"
      );

      console.log("[mp-webhook] absorbed", {
        traceId,
        reason: "payment_not_correlatable",
        externalReference,
      });
      return res.status(200).json({
        ok: true,
        absorbed: true,
        reason: "payment_not_correlatable",
      });
    }

    const nowIso = new Date().toISOString();

    let snapshotUpdate = supabase
      .from("intento_pago")
      .update({
        external_id: externalId,
        notificado_en: nowIso,
        ultimo_evento_tipo: body.action ?? "payment.webhook",
        ultimo_evento_payload: mpPayment, // snapshot confirmado del pago
      })
      .eq("id", externalReference);

    if (scoped) {
      snapshotUpdate = snapshotUpdate.eq("empresa_id", store.empresaId);
    }

    const { error: updateErr } = await snapshotUpdate;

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
        signatureResult.xRequestId,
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
        signatureResult.xRequestId,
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
        signatureResult.xRequestId,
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
        signatureResult.xRequestId,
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
        signatureResult.xRequestId,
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
      signatureResult.xRequestId,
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
      signatureResult.xRequestId,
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
