// src/pages/auth/restablecer.tsx
import React, { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "../../lib/supabaseClient";
import { useBrand } from "../../lib/brandContext";

// Coherente con la configuración de Supabase Auth (minimum_password_length = 6).
export const MIN_PASSWORD_LENGTH = 6;

const getErrorMessage = (err: unknown): string => {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return "Error desconocido";
  }
};

export default function RestablecerPage() {
  const brand = useBrand();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [checking, setChecking] = useState(true);
  const [hasRecoverySession, setHasRecoverySession] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    let active = true;

    const checkSession = async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (!active) return;
        if (error) console.error("[auth] getSession error:", getErrorMessage(error));
        setHasRecoverySession(Boolean(data?.session));
      } catch (err) {
        console.error("[auth] getSession failed:", getErrorMessage(err));
        if (active) setHasRecoverySession(false);
      } finally {
        if (active) setChecking(false);
      }
    };

    void checkSession();

    const subscription = supabase.auth.onAuthStateChange?.((event, session) => {
      if (!active) return;
      if (event === "PASSWORD_RECOVERY" || (event === "SIGNED_IN" && session)) {
        if (session) {
          setHasRecoverySession(true);
          setChecking(false);
        }
      }
    });

    return () => {
      active = false;
      subscription?.data?.subscription?.unsubscribe?.();
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);

    if (password.length < MIN_PASSWORD_LENGTH) {
      setErrorMsg(`La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.`);
      return;
    }

    if (password !== confirmPassword) {
      setErrorMsg("Las contraseñas no coinciden.");
      return;
    }

    setLoading(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        console.error("[auth] updateUser error:", getErrorMessage(error));
        setErrorMsg("No se pudo actualizar la contraseña. Pedí un nuevo enlace e intentá de nuevo.");
        return;
      }
      setSuccess(true);
    } catch (err) {
      console.error("[auth] updateUser failed:", getErrorMessage(err));
      setErrorMsg("No se pudo actualizar la contraseña. Pedí un nuevo enlace e intentá de nuevo.");
    } finally {
      setLoading(false);
    }
  };

  if (checking) {
    return (
      <div className="mx-auto mt-10 max-w-md rounded border border-border bg-surface p-6 text-text shadow">
        <p className="text-sm text-muted">Validando enlace de recuperación…</p>
      </div>
    );
  }

  if (success) {
    return (
      <div className="mx-auto mt-10 max-w-md rounded border border-border bg-surface p-6 text-text shadow">
        <p
          className="mb-2 text-xs font-semibold uppercase tracking-[0.2em]"
          style={{ color: "var(--color-accent-text)" }}
        >
          {brand.name}
        </p>
        <h1 className="mb-3 text-2xl font-semibold">Contraseña actualizada</h1>
        <p role="status" className="mb-4 text-sm text-text">
          Tu contraseña se actualizó correctamente. Ya podés iniciar sesión.
        </p>
        <div className="flex flex-wrap gap-4 text-sm">
          <Link
            href="/auth/login"
            className="underline"
            style={{ color: "var(--color-accent-text)" }}
          >
            Ir a iniciar sesión
          </Link>
          <Link
            href="/panel"
            className="underline"
            style={{ color: "var(--color-accent-text)" }}
          >
            Ir al panel
          </Link>
        </div>
      </div>
    );
  }

  if (!hasRecoverySession) {
    return (
      <div className="mx-auto mt-10 max-w-md rounded border border-border bg-surface p-6 text-text shadow">
        <p
          className="mb-2 text-xs font-semibold uppercase tracking-[0.2em]"
          style={{ color: "var(--color-accent-text)" }}
        >
          {brand.name}
        </p>
        <h1 className="mb-3 text-2xl font-semibold">Enlace no válido</h1>
        <p role="alert" className="mb-4 text-sm text-text">
          El enlace de recuperación no es válido o expiró. Pedí uno nuevo para restablecer tu contraseña.
        </p>
        <div className="flex flex-wrap gap-4 text-sm">
          <Link
            href="/auth/recuperar"
            className="underline"
            style={{ color: "var(--color-accent-text)" }}
          >
            Pedir nuevo enlace
          </Link>
          <Link
            href="/auth/login"
            className="underline"
            style={{ color: "var(--color-accent-text)" }}
          >
            Volver a iniciar sesión
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto mt-10 max-w-md rounded border border-border bg-surface p-6 text-text shadow">
      <p
        className="mb-2 text-xs font-semibold uppercase tracking-[0.2em]"
        style={{ color: "var(--color-accent-text)" }}
      >
        {brand.name}
      </p>
      <h1 className="mb-4 text-2xl font-semibold">Nueva contraseña</h1>

      {errorMsg && (
        <p role="alert" className="mb-4 rounded border border-border bg-background px-3 py-2 text-sm text-text">
          {errorMsg}
        </p>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col space-y-4">
        <input
          type="password"
          name="password"
          placeholder="Nueva contraseña"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={MIN_PASSWORD_LENGTH}
          className="rounded border border-border bg-surface p-2 text-text"
          autoComplete="new-password"
        />
        <input
          type="password"
          name="confirmPassword"
          placeholder="Confirmá la nueva contraseña"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          required
          minLength={MIN_PASSWORD_LENGTH}
          className="rounded border border-border bg-surface p-2 text-text"
          autoComplete="new-password"
        />
        <button
          type="submit"
          disabled={loading}
          className="rounded bg-primary p-2 font-medium disabled:opacity-60"
          style={{ color: "var(--color-on-primary)" }}
        >
          {loading ? "Guardando..." : "Guardar nueva contraseña"}
        </button>
      </form>

      <div className="mt-4 text-sm">
        <Link
          href="/auth/login"
          className="underline"
          style={{ color: "var(--color-accent-text)" }}
        >
          Volver a iniciar sesión
        </Link>
      </div>
    </div>
  );
}
