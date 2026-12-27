import type { StorefrontHome } from "../lib/storefrontHome.ts";

// Exact company UUIDs (public.empresa). Hostnames and display names are never
// used to select a home manifest.
export const FG_EMPRESA_ID = "34f72f79-8a9c-44a9-aa4f-a881a354f3a2";
export const RAEYZ_EMPRESA_ID = "669feff4-52e4-4d84-9728-1336d6eb3fed";

const FG_DESCRIPTION =
  "Encontrá herramientas eléctricas y manuales, equipos de jardín, pintura y accesorios en FG. Consultá por entrega a domicilio o retiro en el local.";

export const STOREFRONT_HOMES: ReadonlyMap<string, StorefrontHome> = new Map<string, StorefrontHome>([
  [
    FG_EMPRESA_ID,
    {
      blocks: [
        {
          kind: "hero",
          title: "Herramientas para tu taller y tu obra",
          accent: "tu taller y tu obra",
          subtitle: FG_DESCRIPTION,
          ctaLabel: "Ver catálogo",
          ctaHref: "/coleccion",
          image: "/images/fg-hero.webp",
        },
        { kind: "categories", title: "Categorías", limit: 6 },
        { kind: "featured", title: "Productos destacados", limit: 8 },
      ],
    },
  ],
  [
    RAEYZ_EMPRESA_ID,
    {
      blocks: [
        // Brand defaults preserve the current Raeyz hero copy, CTA and asset.
        { kind: "hero" },
        // The current Raeyz home always renders "Productos Destacados" empty.
        { kind: "featured", title: "Productos Destacados", productoIds: [] },
      ],
    },
  ],
]);

export default STOREFRONT_HOMES;
