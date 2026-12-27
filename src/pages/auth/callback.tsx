// /src/pages/auth/callback.tsx
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import { getSafeAuthReturn } from "../../lib/buyerCheckout";
import { supabase } from "../../lib/supabaseClient";

const RECOVERY_DESTINATION = "/auth/restablecer";

export default function Callback() {
  const router = useRouter();
  const [msg, setMsg] = useState("Procesando login...");
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    const run = async () => {
      try {
        const url = new URL(window.location.href);
        const searchType = url.searchParams.get("type");
        const requestedNext = url.searchParams.get("next");
        const hashRaw = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
        const hashParams = new URLSearchParams(hashRaw);
        const hashType = hashParams.get("type");

        const isRecovery =
          searchType === "recovery" ||
          hashType === "recovery" ||
          requestedNext === RECOVERY_DESTINATION;
        const returnTo = isRecovery
          ? RECOVERY_DESTINATION
          : getSafeAuthReturn(requestedNext);
        const loginUrl = `/auth/login?next=${encodeURIComponent(returnTo)}`;

        const err =
          url.searchParams.get("error_description") ??
          hashParams.get("error_description");
        if (err) {
          setMsg(`Error: ${err}`);
          router.replace(
            isRecovery
              ? `/auth/recuperar?error=${encodeURIComponent(err)}`
              : `${loginUrl}&error=${encodeURIComponent(err)}`,
          );
          return;
        }

        // Retorno de recuperación con tokens en el hash (flujo implícito):
        // fijamos la sesión de recuperación antes de llevar a restablecer.
        const hashAccessToken = hashParams.get("access_token");
        const hashRefreshToken = hashParams.get("refresh_token");
        if (isRecovery && hashAccessToken && hashRefreshToken) {
          const { error: sessionError } = await supabase.auth.setSession({
            access_token: hashAccessToken,
            refresh_token: hashRefreshToken,
          });
          if (sessionError) {
            setMsg(`No se pudo iniciar la recuperación: ${sessionError.message}`);
            router.replace(
              `/auth/recuperar?error=${encodeURIComponent(sessionError.message)}`,
            );
            return;
          }
          setMsg("Enlace verificado. Redirigiendo a nueva contraseña…");
          router.replace(RECOVERY_DESTINATION);
          return;
        }

        // Si no viene code, no intentes exchange (evita el 400).
        // Un retorno de recuperación por enlace (type=recovery) ya puede
        // dirigirse a /auth/restablecer aunque no traiga code.
        const code = url.searchParams.get("code");
        if (!code) {
          if (isRecovery) {
            setMsg("Redirigiendo a nueva contraseña…");
            router.replace(RECOVERY_DESTINATION);
            return;
          }
          setMsg("Callback sin code. Volviendo a la colección…");
          router.replace(returnTo);
          return;
        }

        const { data, error } = await supabase.auth.exchangeCodeForSession(
          window.location.href
        );

        console.log("[CALLBACK] exchange result", { data, error });

        if (error) {
          setMsg(`No se pudo finalizar el login: ${error.message}`);
          router.replace(
            isRecovery
              ? `/auth/recuperar?error=${encodeURIComponent(error.message)}`
              : `${loginUrl}&error=${encodeURIComponent(error.message)}`,
          );
          return;
        }

        router.replace(returnTo);
      } catch (e) {
        const err =
          e instanceof Error ? e.message : typeof e === "string" ? e : "Error inesperado";
        setMsg(err);
        const returnTo = getSafeAuthReturn(router.query?.next);
        router.replace(`/auth/login?next=${encodeURIComponent(returnTo)}&error=${encodeURIComponent(err)}`);
      }
    };

    void run();
  }, [router]);

  return <p style={{ textAlign: "center", marginTop: 40 }}>{msg}</p>;
}
