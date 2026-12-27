import React from "react";
import Link from "next/link";
import RayzSection from "./RayzSection";
import CategoryGrid from "./CategoryGrid";
import ProductGrid from "./ProductGrid";
import {
  isInternalHref,
  sanitizeStorefrontHome,
  selectCategories,
  selectFeaturedProducts,
  type StorefrontHome,
} from "../../lib/storefrontHome";
import type { CategoriaStorefront, ProductoStorefront } from "../../lib/storefrontCatalog";

export type HomeLayoutProps = {
  home: StorefrontHome;
  empresaId: string | null;
  productos?: readonly ProductoStorefront[];
  categorias?: readonly CategoriaStorefront[];
};

const HomeLayout: React.FC<HomeLayoutProps> = ({
  home,
  empresaId,
  productos = [],
  categorias = [],
}) => {
  const safeHome = sanitizeStorefrontHome(home);
  const scopeEmpresaId = typeof empresaId === "string" ? empresaId : "";

  return (
    <>
      {safeHome.blocks.map((block, index) => {
        const key = `${block.kind}-${index}`;

        switch (block.kind) {
          case "hero":
            return (
              <RayzSection
                key={key}
                title={block.title}
                subtitle={block.subtitle}
                ctaLabel={block.ctaLabel}
                ctaHref={block.ctaHref}
                image={block.image}
              />
            );
          case "categories": {
            const selected = selectCategories(scopeEmpresaId, categorias, {
              limit: block.limit,
            });
            return (
              <section key={key} className="py-12 px-4">
                <div className="container mx-auto">
                  {block.title && (
                    <h2 className="text-3xl font-bold mb-8 text-center font-raleway">
                      {block.title}
                    </h2>
                  )}
                  <CategoryGrid categorias={selected} />
                </div>
              </section>
            );
          }
          case "featured": {
            const selected = selectFeaturedProducts(scopeEmpresaId, productos, {
              limit: block.limit,
              productoIds: block.productoIds,
            });
            return (
              <section key={key} className="py-16 px-4">
                <div className="container mx-auto">
                  {block.title && (
                    <h2 className="text-3xl font-bold mb-10 text-center font-raleway">
                      {block.title}
                    </h2>
                  )}
                  <ProductGrid productos={selected} />
                </div>
              </section>
            );
          }
          case "catalogCta": {
            const href = isInternalHref(block.href) ? block.href : "/coleccion";
            return (
              <section key={key} className="py-10 px-4">
                <div className="container mx-auto text-center">
                  <Link
                    href={href}
                    className="inline-flex items-center justify-center rounded-full bg-dark px-6 py-3 text-sm font-semibold text-text-inverse transition hover:opacity-90"
                  >
                    {block.label}
                  </Link>
                </div>
              </section>
            );
          }
        }
      })}
    </>
  );
};

export default HomeLayout;
