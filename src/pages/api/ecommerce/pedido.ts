import type { NextApiRequest, NextApiResponse } from "next";
import { createClient } from "@supabase/supabase-js";
import { supabaseServer } from "../../../lib/supabaseServer";
import {
  createCheckoutRequestFingerprint,
  parseIdempotencyKey,
} from "../../../lib/checkoutIdempotency";
import {
  applyRateLimitHeaders,
  checkRateLimit,
  hasBearerAuthorization,
  hasSessionAccessCookie,
} from "../../../lib/apiSecurity";
import {
  createStoreDomainLookup,
  resolveRequestStore,
  validateStoreOrigin,
} from "../../../lib/storeRequest";
import { isStorefrontCheckoutEnabled } from "../../../lib/checkoutAvailability.ts";

const DOMAIN_ERROR_STATUS: Record<string, number> = {
  empresa_id_required: 400,
  direccion_envio_id_required: 400,
  direccion_envio_no_disponible: 409,
  items_required: 400,
  items_must_be_array: 400,
  pedido_sin_items: 400,
  producto_id_required: 400,
  cantidad_required: 400,
  cantidad_invalida: 400,
  direccion_no_existe: 400,
  direccion_no_pertenece_al_usuario: 400,
  producto_no_existe: 400,
  producto_no_pertenece_a_empresa: 400,
  producto_no_disponible: 409,
  stock_insuficiente: 409,
  variante_id_required: 400,
  variante_no_pertenece_al_producto: 400,
  variante_inactiva: 400,
  variante_sin_stock: 400,
  variantes_no_soportadas_en_v1: 400,
};

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY;

function getErrorMessage(error: unknown): string | null {
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }

  return null;
}

function toRpcItem(item: unknown): Record<string, unknown> {
  if (!item || typeof item !== "object") {
    return { variante_id: null };
  }

  const record = item as Record<string, unknown>;

  return {
    ...record,
    variante_id:
      typeof record.variante_id === "string" && record.variante_id.trim().length > 0
        ? record.variante_id.trim()
        : null,
  };
}

function getAccessToken(req: NextApiRequest): string | null {
  const auth = req.headers.authorization;

  if (auth && typeof auth === "string") {
    const match = auth.match(/^Bearer\s+(.+)$/i);

    if (match?.[1]) {
      return match[1].trim();
    }
  }

  const cookie = req.headers.cookie;

  if (!cookie || typeof cookie !== "string") {
    return null;
  }

  const match = cookie.match(/(?:^|;\s*)sb-access-token=([^;]+)/);

  if (match?.[1]) {
    return decodeURIComponent(match[1]);
  }

  return null;
}

async function resolveDireccionEnvioId(usuarioId: string): Promise<string | null> {
  const { data, error } = await supabaseServer
    .from("direccion_usuario")
    .select("id")
    .eq("usuario_id", usuarioId)
    .order("fecha_creacion", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string }>();

  if (error) {
    throw error;
  }

  return data?.id ?? null;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const rateLimit = checkRateLimit(req, {
    key: "api:ecommerce:pedido:create",
    limit: 20,
    windowMs: 60_000,
  });

  applyRateLimitHeaders(res, rateLimit);

  if (!rateLimit.ok) {
    return res.status(429).json({ error: "rate_limit_exceeded" });
  }

  const storeResolution = await resolveRequestStore(req, createStoreDomainLookup(supabaseServer));

  if (storeResolution.ok === false) {
    if (storeResolution.status === 503) {
      res.setHeader("Cache-Control", "no-store");
      console.error("[pedido] store_lookup_failed", { hostname: storeResolution.hostname });
    }
    return res.status(storeResolution.status).json({ error: storeResolution.error });
  }

  const { store } = storeResolution;
  const originValidation = validateStoreOrigin(req, store.hostname, {
    allowWithoutOrigin: hasBearerAuthorization(req) || !hasSessionAccessCookie(req),
  });

  if (originValidation.ok === false) {
    return res.status(403).json({ error: originValidation.reason });
  }

  if (!isStorefrontCheckoutEnabled(store.empresaId)) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(409).json({ error: "compra_deshabilitada" });
  }

  if (!SUPABASE_URL || !ANON_KEY || !SERVICE_ROLE) {
    return res.status(500).json({ error: "server_misconfigured" });
  }

  try {
    const { empresa_id, direccion_envio_id, items } = req.body ?? {};

    if (
      empresa_id != null &&
      (typeof empresa_id !== "string" ||
        empresa_id.trim().toLowerCase() !== store.empresaId.toLowerCase())
    ) {
      return res.status(400).json({ error: "empresa_no_coincide_con_dominio" });
    }

    const rawIdempotencyKey = req.headers["idempotency-key"];
    if (rawIdempotencyKey === undefined) {
      return res.status(400).json({ error: "idempotency_key_required" });
    }

    const idempotencyKey = parseIdempotencyKey(rawIdempotencyKey);
    if (!idempotencyKey) {
      return res.status(400).json({ error: "idempotency_key_invalid" });
    }

    const accessToken = getAccessToken(req);

    if (!accessToken) {
      return res.status(401).json({ error: "unauthorized" });
    }

    const authClient = createClient(SUPABASE_URL, ANON_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      global: {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
    });

    const { data: authData, error: authError } = await authClient.auth.getUser();

    if (authError || !authData.user) {
      return res.status(401).json({ error: "unauthorized" });
    }

    const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    const { data: usuarioRow, error: usuarioError } = await serviceClient
      .from("usuario")
      .select("id")
      .eq("supabase_uid", authData.user.id)
      .single();

    if (usuarioError || !usuarioRow?.id) {
      return res.status(401).json({ error: "unauthorized" });
    }

    const usuarioId = usuarioRow.id;

    let direccionEnvioId =
      typeof direccion_envio_id === "string" && direccion_envio_id.trim().length > 0
        ? direccion_envio_id.trim()
        : null;

    if (!direccionEnvioId) {
      direccionEnvioId = await resolveDireccionEnvioId(usuarioId);
    }

    if (!direccionEnvioId) {
      return res.status(DOMAIN_ERROR_STATUS.direccion_envio_no_disponible).json({
        error: "direccion_envio_no_disponible",
      });
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "items_required" });
    }

    const rpcItems = items.map(toRpcItem);
    const requestFingerprint = createCheckoutRequestFingerprint({
      empresaId: store.empresaId,
      direccionEnvioId: direccion_envio_id,
      items: rpcItems,
    });

    const { data, error } = await supabaseServer.rpc(
      "crear_pedido_con_items_idempotente",
      {
        p_usuario_id: usuarioId,
        p_empresa_id: store.empresaId,
        p_direccion_envio_id: direccionEnvioId,
        p_items: rpcItems,
        p_idempotency_key: idempotencyKey,
        p_request_fingerprint: requestFingerprint,
      },
    );

    if (error) {
      const message = getErrorMessage(error);

      if (message === "idempotency_key_reused") {
        return res.status(409).json({ error: message });
      }

      if (message && DOMAIN_ERROR_STATUS[message]) {
        return res.status(DOMAIN_ERROR_STATUS[message]).json({
          error: message,
        });
      }

      console.error("RPC ERROR:", error);

      return res.status(500).json({
        error: "pedido_creation_failed",
      });
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.pedido_id || typeof row.reutilizado !== "boolean") {
      return res.status(500).json({ error: "pedido_creation_failed" });
    }

    return res.status(200).json({
      pedido_id: row.pedido_id,
      reutilizado: row.reutilizado,
    });
  } catch (err) {
    console.error("UNEXPECTED ERROR:", err);

    return res.status(500).json({
      error: "unexpected_error",
    });
  }
}
