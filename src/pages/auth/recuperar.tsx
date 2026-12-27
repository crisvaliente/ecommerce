// src/pages/auth/recuperar.tsx
import React, { useState } from "react";
import Link from "next/link";
import { supabase } from "../../lib/supabaseClient";
import { useBrand } from "../../lib/brandContext";

export const RECOVERY_GENERIC_MESSAGE =
  "Si ese correo está registrado, te enviamos un enlace para restablecer tu contraseña.";

const getErrorMessage = (err: unknown): string => {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return "Error desconocido";
  }
};

export default function RecuperarPage() {
  const brand = useBrand();
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setMessage(null);
    setLoading(true);

    try {
      const redirectTo =
        typeof window !== "undefined"
          ? `${window.location.origin}/auth/callback?next=${encodeURIComponent("/auth/restablecer")}`
          : undefined;

      const { error } = await supabase.auth.resetPasswordForEmail(
        email.trim().toLowerCase(),
        { redirectTo },
      );

      // Anti-enumeración: nunca revelamos si el correo existe.
      if (error) {
        console.error("[auth] resetPasswordForEmail error:", getErrorMessage(error));
      }
    } catch (err) {
      console.error("[auth] resetPasswordForEmail failed:", getErrorMessage(err));
    } finally {
      setLoading(false);
      setMessage(RECOVERY_GENERIC_MESSAGE);
    }
  };

  return (
    <div className="mx-auto mt-10 max-w-md rounded border border-border bg-surface p-6 text-text shadow">
      <p
        className="mb-2 text-xs font-semibold uppercase tracking-[0.2em]"
        style={{ color: "var(--color-accent-text)" }}
      >
        {brand.name}
      </p>
      <h1 className="mb-4 text-2xl font-semibold">Recuperar contraseña</h1>

      <p className="mb-4 text-sm text-muted">
        Ingresá tu correo y te enviaremos un enlace para elegir una nueva contraseña.
      </p>

      {message && (
        <p
          role="status"
          className="mb-4 rounded border border-border bg-background px-3 py-2 text-sm text-text"
        >
          {message}
        </p>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col space-y-4">
        <input
          type="email"
          name="email"
          placeholder="Correo electrónico"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          className="rounded border border-border bg-surface p-2 text-text"
          autoComplete="email"
        />
        <button
          type="submit"
          disabled={loading}
          className="rounded bg-primary p-2 font-medium disabled:opacity-60"
          style={{ color: "var(--color-on-primary)" }}
        >
          {loading ? "Enviando..." : "Enviar enlace"}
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
