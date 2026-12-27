// src/components/layout/AdminLayout.tsx
import React, { ReactNode, useEffect, useState } from "react";
import { useRouter } from "next/router";
import { useAuth } from "../../context/AuthContext";
import { useBrand } from "../../lib/brandContext";
import PanelSidebar from "./panel/Sidebar";
import PanelNavbar from "./panel/Navbar";
import { decidePanelAdmission } from "../../lib/panelRouteCapabilities";

interface AdminLayoutProps {
  children: ReactNode;
}

type InterstitialProps = {
  title: string;
  message: string;
};

const PanelInterstitial: React.FC<InterstitialProps> = ({ title, message }) => {
  const brand = useBrand();

  return (
    <div className="rz-panel flex min-h-screen items-center justify-center bg-background px-6 text-text">
      <div className="w-full max-w-md rounded-[28px] border border-border bg-surface p-8 text-center shadow-sm">
        <p
          className="text-xs font-semibold uppercase tracking-[0.24em]"
          style={{ color: "var(--color-accent-text)" }}
        >
          {brand.name} Admin
        </p>
        <h1 className="mt-3 text-2xl font-semibold text-text">{title}</h1>
        <p className="mt-3 text-sm leading-6 text-muted">{message}</p>
      </div>
    </div>
  );
};

const PanelShell: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const closeMobileNav = () => setMobileNavOpen(false);

  return (
    <div className="rz-panel flex min-h-screen">
      <PanelSidebar open={mobileNavOpen} onClose={closeMobileNav} />

      {mobileNavOpen && (
        <button
          type="button"
          aria-label="Cerrar menú de navegación"
          className="rz-panel-overlay"
          onClick={closeMobileNav}
        />
      )}

      <div className="rz-panel-main flex min-w-0 flex-1 flex-col">
        <PanelNavbar
          onOpenMobileNav={() => setMobileNavOpen(true)}
          mobileNavOpen={mobileNavOpen}
        />

        <main className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
};

const AdminLayout: React.FC<AdminLayoutProps> = ({ children }) => {
  const { sessionUser, dbUser, loading, profileStatus } = useAuth();
  const router = useRouter();
  const admission = decidePanelAdmission({
    loading,
    pathname: router.pathname,
    sessionUser,
    dbUser,
    profileStatus,
  });

  useEffect(() => {
    if (admission.kind === "redirect") router.replace(admission.destination);
  }, [admission, router]);

  if (admission.kind === "loading") {
    return (
      <PanelInterstitial
        title="Cargando panel"
        message="Estamos preparando tu espacio de trabajo. Esto tarda solo un momento."
      />
    );
  }

  if (admission.kind === "redirect") {
    return (
      <PanelInterstitial
        title="Redirigiendo"
        message="Estamos verificando tu acceso y llevandote a la pantalla correcta."
      />
    );
  }

  // PanelRouteGate offers the retry; this layout only fails closed on any non-allow outcome.
  if (admission.kind !== "allow") {
    return (
      <PanelInterstitial
        title="No pudimos cargar tu perfil"
        message="Revisá tu conexión e intentá de nuevo."
      />
    );
  }

  return <PanelShell>{children}</PanelShell>;
};

export default AdminLayout;
