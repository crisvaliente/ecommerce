import React from "react";
import { useAuth } from "../../../context/AuthContext";
import { useBrand } from "../../../lib/brandContext";

type PanelNavbarProps = {
  onOpenMobileNav?: () => void;
  mobileNavOpen?: boolean;
};

const PanelNavbar: React.FC<PanelNavbarProps> = ({
  onOpenMobileNav,
  mobileNavOpen = false,
}) => {
  const { sessionUser, dbUser } = useAuth();
  const brand = useBrand();

  return (
    <header
      className="
        sticky top-0 z-20
        flex min-h-16 items-center justify-between gap-2
        border-b border-border bg-background
        px-4 py-2 backdrop-blur-md sm:px-6
      "
    >
      {/* Izquierda: menú móvil + marca del host actual */}
      <div className="flex min-w-0 items-center gap-3">
        {onOpenMobileNav && (
          <button
            type="button"
            onClick={onOpenMobileNav}
            className="rz-panel-mobile-toggle h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-text"
            aria-label="Abrir menú"
            aria-expanded={mobileNavOpen}
            aria-controls="panel-sidebar-nav"
          >
            <span aria-hidden="true" className="flex flex-col gap-1">
              <span className="block h-0.5 w-5 bg-current" />
              <span className="block h-0.5 w-5 bg-current" />
              <span className="block h-0.5 w-5 bg-current" />
            </span>
          </button>
        )}

        <div className="flex min-w-0 flex-col">
          <span className="truncate text-xs font-semibold uppercase tracking-wide text-text">
            {brand.name}
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">
            Panel administrativo
          </span>
        </div>
      </div>

      {/* Derecha: Usuario */}
      <div className="flex min-w-0 flex-col items-end">
        <span className="max-w-[160px] truncate text-sm font-medium text-text sm:max-w-none">
          {sessionUser?.email ?? "Invitado"}
        </span>

        {dbUser?.rol && (
          <span
            className="text-[11px] font-semibold uppercase tracking-wide"
            style={{ color: "var(--color-accent-text)" }}
          >
            {dbUser.rol}
          </span>
        )}
      </div>
    </header>
  );
};

export default PanelNavbar;
