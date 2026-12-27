import React, { useState } from "react";
import Link from "next/link";
import { useBrand } from "../../../lib/brandContext";
import { brandHeroSrc, NEUTRAL_IMAGE_PLACEHOLDER } from "../../../lib/brandUi";
import { formatCurrency } from "../../../lib/formatters";
import {
  isInternalHref,
  sanitizeStorefrontHome,
  selectCategories,
  selectFeaturedProducts,
  sortFeaturedProducts,
  splitHeroTitle,
  type CategoriesBlock,
  type FeaturedBlock,
  type FeaturedSortMode,
  type HeroBlock,
  type StorefrontHome,
} from "../../../lib/storefrontHome";
import type { CategoriaStorefront, ProductoStorefront } from "../../../lib/storefrontCatalog";
import { useCart } from "../../ui/CartContext";
import styles from "./FgV2Home.module.css";

export type FgV2HomeProps = {
  home: StorefrontHome;
  empresaId: string | null;
  productos?: readonly ProductoStorefront[];
  categorias?: readonly CategoriaStorefront[];
};

// Only safe, quote-free URL shapes are accepted as an inline CSS background.
function cssBackgroundUrl(image: string | undefined): string | undefined {
  if (typeof image !== "string" || image.length === 0) return undefined;
  if (/[\s"'\\<>()]/.test(image)) return undefined;
  return `url(${image})`;
}

const ArrowIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 12H21M14 5L21 12L14 19" />
  </svg>
);

const CartIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 3H5L8 16H19L22 7H6M10 20A1 1 0 1 1 8 20A1 1 0 1 1 10 20M20 20A1 1 0 1 1 18 20A1 1 0 1 1 20 20" />
  </svg>
);

const ON_PRIMARY_STYLE = {
  background: "var(--color-primary)",
  color: "var(--color-on-primary)",
} as const;

export type FgProductCardProps = {
  empresaId: string;
  producto: ProductoStorefront;
  selectedVarianteId?: string | null;
  onSelectVariante?: (varianteId: string) => void;
};

// Commercial card faithful to the prototype: real name, real price and a "+"
// wired to the existing cart. No favorite/heart control (there is no favorites
// engine) and no invented brand line (the catalog has no brand field).
export const FgProductCard: React.FC<FgProductCardProps> = ({
  empresaId,
  producto,
  selectedVarianteId = null,
  onSelectVariante,
}) => {
  const cart = useCart();
  const disponible = producto.stock_efectivo > 0 && producto.precio > 0;
  const imageSrc = producto.imagen_url ?? NEUTRAL_IMAGE_PLACEHOLDER;
  const usaVariantes = producto.usa_variantes === true;
  // Same selection rule as /coleccion: a variant product is only added with a
  // real active variant from its catalog list; products without variants keep
  // the direct add with varianteId null.
  const varianteSeleccionada = usaVariantes
    ? producto.variantes.find(
        (variante) => variante.variante_id === selectedVarianteId,
      ) ?? null
    : null;
  const puedeAgregar =
    disponible && Boolean(empresaId) && (!usaVariantes || varianteSeleccionada !== null);

  const handleAdd = () => {
    if (!puedeAgregar || !empresaId) return;
    cart.addItem(empresaId, {
      productoId: producto.producto_id,
      varianteId: varianteSeleccionada?.variante_id ?? null,
      name: varianteSeleccionada
        ? `${producto.nombre} - Talle ${varianteSeleccionada.talle}`
        : producto.nombre,
      price: producto.precio,
      image: imageSrc,
    });
  };

  return (
    <article className={styles.card} data-fg-v2="product-card">
      <div className={styles.cardMedia}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={imageSrc} alt={producto.nombre} className={styles.cardImage} loading="lazy" />
      </div>
      <h3 className={styles.cardName}>{producto.nombre}</h3>
      <div className={styles.cardRow}>
        <span className={styles.cardPrice}>{formatCurrency(producto.precio)}</span>
        <button
          type="button"
          className={styles.plus}
          onClick={handleAdd}
          disabled={!puedeAgregar}
          aria-label={
            usaVariantes && !varianteSeleccionada
              ? `Elegir talle de ${producto.nombre}`
              : `Agregar ${producto.nombre} al carrito`
          }
          style={ON_PRIMARY_STYLE}
        >
          <CartIcon />
        </button>
      </div>
      {usaVariantes && (
        <div style={{ marginTop: 10 }}>
          <label
            htmlFor={`fg-variante-${producto.producto_id}`}
            style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 600 }}
          >
            Talle
          </label>
          <select
            id={`fg-variante-${producto.producto_id}`}
            className={styles.sort}
            style={{ width: "100%", maxWidth: "none" }}
            value={varianteSeleccionada?.variante_id ?? ""}
            onChange={(event) => onSelectVariante?.(event.target.value)}
            disabled={producto.stock_efectivo <= 0}
            aria-label={`Talle de ${producto.nombre}`}
          >
            <option value="">Elegi un talle</option>
            {producto.variantes.map((variante) => (
              <option key={variante.variante_id} value={variante.variante_id}>
                {variante.talle}
              </option>
            ))}
          </select>
          {producto.variantes.length === 0 && (
            <p style={{ margin: "6px 0 0", fontSize: 12, color: "#666666" }}>
              No hay variantes activas disponibles ahora.
            </p>
          )}
        </div>
      )}
    </article>
  );
};

const FgV2Home: React.FC<FgV2HomeProps> = ({
  home,
  empresaId,
  productos = [],
  categorias = [],
}) => {
  const brand = useBrand();
  const scopeEmpresaId = typeof empresaId === "string" ? empresaId : "";
  const [sortMode, setSortMode] = useState<FeaturedSortMode>("featured");
  const [selectedVarianteByProducto, setSelectedVarianteByProducto] = useState<
    Record<string, string>
  >({});

  const safeBlocks = sanitizeStorefrontHome(home).blocks;
  const heroBlock = safeBlocks.find((block): block is HeroBlock => block.kind === "hero");
  const categoriesBlock = safeBlocks.find(
    (block): block is CategoriesBlock => block.kind === "categories",
  );
  const featuredBlock = safeBlocks.find(
    (block): block is FeaturedBlock => block.kind === "featured",
  );

  const heroTitle = heroBlock?.title ?? brand.name;
  const heroSubtitle = heroBlock?.subtitle ?? brand.description ?? "";
  const heroImage = heroBlock?.image ?? brandHeroSrc(brand) ?? undefined;
  const heroBackground = cssBackgroundUrl(heroImage);
  const ctaLabel = heroBlock?.ctaLabel ?? "Ver catálogo";
  const requestedCtaHref = heroBlock?.ctaHref;
  const ctaHref = isInternalHref(requestedCtaHref) ? requestedCtaHref : "/coleccion";
  const titleParts = splitHeroTitle(heroTitle, heroBlock?.accent);

  // Real categories only, isolated by company. No taxonomy of uses exists, so
  // the prototype's guides/jobs section is intentionally not rendered.
  const scopedCategories = selectCategories(scopeEmpresaId, categorias, {
    limit: categoriesBlock?.limit,
  });

  // Real published in-stock products only, isolated by company.
  const featuredProducts = selectFeaturedProducts(scopeEmpresaId, productos, {
    limit: featuredBlock?.limit,
    productoIds: featuredBlock?.productoIds,
  });
  const orderedProducts = sortFeaturedProducts(featuredProducts, sortMode);
  const featuredTitle = featuredBlock?.title ?? "Productos destacados";

  return (
    <>
      <section
        className={styles.hero}
        data-fg-v2="hero"
        style={heroBackground ? { backgroundImage: heroBackground } : undefined}
      >
        <div className={styles.heroWrap}>
          <h1 className={styles.heroTitle}>
            {titleParts.lead}
            {titleParts.accent && (
              <em
                className={styles.heroTitleAccent}
                style={{ color: "var(--color-primary)", fontStyle: "normal" }}
              >
                {titleParts.accent}
              </em>
            )}
            {titleParts.tail}
          </h1>
          {heroSubtitle && <p className={styles.heroSubtitle}>{heroSubtitle}</p>}
          <Link href={ctaHref} className={styles.cta} style={ON_PRIMARY_STYLE}>
            <span>{ctaLabel}</span>
            <ArrowIcon />
          </Link>
        </div>
      </section>

      {scopedCategories.length > 0 && (
        <section id="categorias" className={styles.section} data-fg-v2="categories">
          <div className={styles.sectionWrap}>
            <div className={styles.heading}>
              <h2 className={styles.sectionTitle}>Comprá por categoría</h2>
              <Link href="/coleccion" className={styles.seeAll}>
                Ver todo
              </Link>
            </div>
            <div className={styles.catGrid}>
              {scopedCategories.map((categoria) => (
                <Link
                  key={categoria.categoria_id || categoria.nombre}
                  href="/coleccion"
                  className={styles.catTile}
                >
                  {categoria.nombre}
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}

      <section id="catalogo" className={styles.section} data-fg-v2="featured">
        <div className={styles.sectionWrap}>
          <div className={styles.heading}>
            <h2 className={styles.sectionTitle}>{featuredTitle}</h2>
            {featuredProducts.length > 0 && (
              <select
                className={styles.sort}
                aria-label="Ordenar productos"
                value={sortMode}
                onChange={(event) => setSortMode(event.target.value as FeaturedSortMode)}
              >
                <option value="featured">Destacados</option>
                <option value="price-asc">Menor precio</option>
                <option value="price-desc">Mayor precio</option>
              </select>
            )}
          </div>
          {orderedProducts.length > 0 ? (
            <div className={styles.productGrid}>
              {orderedProducts.map((producto) => (
                <FgProductCard
                  key={producto.producto_id}
                  empresaId={scopeEmpresaId}
                  producto={producto}
                  selectedVarianteId={
                    selectedVarianteByProducto[producto.producto_id] ?? null
                  }
                  onSelectVariante={(varianteId) => {
                    setSelectedVarianteByProducto((previous) => ({
                      ...previous,
                      [producto.producto_id]: varianteId,
                    }));
                  }}
                />
              ))}
            </div>
          ) : (
            <div className={styles.empty} data-fg-v2="featured-empty">
              <p>No hay productos disponibles para mostrar por ahora.</p>
              <Link href="/coleccion" className={styles.cta} style={ON_PRIMARY_STYLE}>
                <span>Ver catálogo</span>
              </Link>
            </div>
          )}
        </div>
      </section>
    </>
  );
};

export default FgV2Home;
