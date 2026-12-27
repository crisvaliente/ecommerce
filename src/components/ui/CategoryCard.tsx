import React from "react";
import Link from "next/link";
import { isInternalHref } from "../../lib/storefrontHome";

export type CategoryCardProps = {
  nombre?: string;
  categoria?: { nombre?: string | null } | null;
  href?: string;
};

const CategoryCard: React.FC<CategoryCardProps> = ({ nombre, categoria, href = "/coleccion" }) => {
  const candidate = typeof nombre === "string" ? nombre : categoria?.nombre;
  const label = typeof candidate === "string" ? candidate.trim() : "";
  if (!label) return null;

  const safeHref = isInternalHref(href) ? href : "/coleccion";

  return (
    <Link
      href={safeHref}
      className="group flex h-full flex-col justify-between rounded-[24px] border border-border bg-surface p-5 text-text shadow-sm transition hover:-translate-y-0.5 hover:shadow-md"
    >
      <span className="font-raleway text-lg font-semibold leading-6">{label}</span>
      <span className="mt-4 text-xs font-semibold uppercase tracking-[0.18em] text-muted">
        Ver categoría
      </span>
    </Link>
  );
};

export default CategoryCard;
