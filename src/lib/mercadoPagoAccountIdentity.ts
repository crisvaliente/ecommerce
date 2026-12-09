// Server-authenticated identity only: never infer TEST from a token prefix or
// a webhook field. No persistence/cache; callers decide whether to retry.
export type MercadoPagoTestIdentityResult = "verified" | "rejected" | "unavailable";

export async function verifyMercadoPagoTestIdentity(
  accessToken: string,
  expectedSellerId: number,
): Promise<MercadoPagoTestIdentityResult> {
  if (!accessToken || !Number.isSafeInteger(expectedSellerId) || expectedSellerId <= 0) return "rejected";
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Race includes reading/parsing the body, not just receiving headers. Abort
    // also closes the transport; even a non-cooperative transport cannot delay
    // the caller past this deadline. Never propagate raw provider errors.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("identity_deadline"));
      }, 3000);
    });
    return await Promise.race([
      (async (): Promise<MercadoPagoTestIdentityResult> => {
        const response = await fetch("https://api.mercadopago.com/users/me", {
          method: "GET",
          headers: { Authorization: `Bearer ${accessToken}` },
          redirect: "error",
          signal: controller.signal,
        });
        if (!response.ok) return "unavailable";
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || Array.isArray(body)) return "rejected";
        const identity = body as Record<string, unknown>;
        return (
          (typeof identity.id === "number" || typeof identity.id === "string") &&
          String(identity.id) === String(expectedSellerId) &&
          identity.site_id === "MLU" &&
          Array.isArray(identity.tags) && identity.tags.includes("test_user")
        ) ? "verified" : "rejected";
      })(),
      deadline,
    ]);
  } catch {
    return "unavailable";
  } finally {
    clearTimeout(timer);
    controller.abort(); // Also close unread bodies on HTTP rejection.
  }
}
