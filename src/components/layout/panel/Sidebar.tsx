import Link from "next/link";
import { useRouter } from "next/router";
import React from "react";
import { useAuth } from "../../../context/AuthContext";
import { useBrand } from "../../../lib/brandContext";
import { decidePanelAdmission } from "../../../lib/panelRouteCapabilities";

type PanelLink = {
  href: string;
  label: string;
};

type PanelSidebarProps = {
  open?: boolean;
  onClose?: () => void;
};

const links: PanelLink[] = [
  { href: "/panel", label: "Inicio" },
  { href: "/panel/productos", label: "Productos" },
  { href: "/panel/categorias", label: "Categorías" },
  { href: "/panel/pedidos", label: "Pedidos" },
  { href: "/panel/payments", label: "Pagos" },
];

const PanelSidebar: React.FC<PanelSidebarProps> = ({ open = false, onClose }) => {
  const router = useRouter();
  const brand = useBrand();
  const { dbUser, sessionUser, loading } = useAuth();

  const visibleLinks = links.filter((link) =>
    decidePanelAdmission({
      loading,
      pathname: link.href,
      sessionUser,
      dbUser,
    }).kind === "allow"
  );

  const isActiveLink = (href: string) => {
    if (href === "/panel") {
      return router.pathname === "/panel";
    }

    return router.pathname === href || router.pathname.startsWith(`${href}/`);
  };

  return (
    <aside
      id="panel-sidebar-nav"
      className={"rz-sidebar" + (open ? " rz-sidebar--open" : "")}
      aria-label="Navegación del panel"
    >
      <div className="rz-sidebar-header">
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <span className="rz-sidebar-brand">{brand.name}</span>
            <span className="rz-sidebar-subtitle">Panel administrativo</span>
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rz-panel-nav-close"
              aria-label="Cerrar menú de navegación"
            >
              ×
            </button>
          )}
        </div>
      </div>

      <nav className="rz-sidebar-nav">
        {visibleLinks.map((link) => {
          const active = isActiveLink(link.href);

          return (
            <Link
              key={link.href}
              href={link.href}
              onClick={onClose}
              className={
                "rz-sidebar-link " +
                (active ? "rz-sidebar-link--active" : "")
              }
            >
              {link.label}
            </Link>
          );
        })}

        {visibleLinks.length === 0 && (
          <p className="rz-sidebar-link text-xs opacity-60">
            No tenés secciones disponibles con tu rol actual.
          </p>
        )}
      </nav>

      <div className="rz-sidebar-footer">
        {dbUser && (
          <>
            <div>{dbUser?.nombre || sessionUser?.email}</div>
            <div className="uppercase tracking-wide">{dbUser?.rol}</div>
          </>
        )}
      </div>
    </aside>
  );
};

export default PanelSidebar;
