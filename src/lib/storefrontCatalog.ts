import {
  resolveStorefrontTenant,
  type DirectHostRequest,
  type TenantDomainLookup,
} from "./storefrontTenant.ts";
import { NEUTRAL_BRAND, type BrandConfig } from "./storeBrand.ts";

const BUCKET_PRODUCTO_IMAGENES = "producto-imagenes";

type ProductoRow = {
  id: string;
  nombre: string;
  descripcion: string | null;
  precio: number;
  estado: "draft" | "published";
  stock: number | null;
  empresa_id?: string;
};

type CategoriaRow = {
  id: string;
  nombre: string;
  empresa_id?: string;
};

type StockResumenRow = { producto_id: string; stock_total: number; usa_variantes: boolean };
type ProductoVarianteRow = { id: string; producto_id: string; talle: string; stock: number };
export type ImagenProductoRow = {
  producto_id: string;
  path: string | null;
  url_imagen: string | null;
  es_principal?: boolean | null;
  creado_en?: string | null;
};

export type ProductoStorefront = {
  producto_id: string;
  nombre: string;
  descripcion: string | null;
  precio: number;
  stock_efectivo: number;
  usa_variantes: boolean;
  variantes: Array<{ variante_id: string; talle: string; stock: number }>;
  imagen_url: string | null;
  estado?: "draft" | "published";
  empresa_id?: string;
};

export type CategoriaStorefront = {
  categoria_id: string;
  nombre: string;
  empresa_id?: string;
};

type SearchableStorefrontProduct = {
  nombre?: string | null;
  marca?: string | null;
  descripcion?: string | null;
};

export function normalizeStorefrontSearchTerm(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function filterStorefrontProducts<T extends SearchableStorefrontProduct>(
  products: T[],
  term: string | null | undefined,
): T[] {
  const normalizedTerm = normalizeStorefrontSearchTerm(term);
  if (!normalizedTerm) return products;

  const tokens = normalizedTerm.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return products;

  return products.filter((product) => {
    const haystack = normalizeStorefrontSearchTerm(
      [product.nombre, product.marca, product.descripcion]
        .filter((value): value is string => typeof value === 'string')
        .join(' '),
    );
    return tokens.every((token) => haystack.includes(token));
  });
}

type StorefrontClient = Pick<
  typeof import("./supabaseServer").supabaseServer,
  "from" | "storage"
>;

type StorefrontCategoryClient = Pick<
  typeof import("./supabaseServer").supabaseServer,
  "from"
>;

type ServerContext = {
  req: DirectHostRequest;
  res: { statusCode: number; setHeader(name: string, value: string): void };
};

type ServerDependencies = {
  findByHostname: TenantDomainLookup;
  loadCatalog: (empresaId: string) => Promise<ProductoStorefront[]>;
  loadCategories?: (empresaId: string) => Promise<CategoriaStorefront[]>;
  loadBrand?: (empresaId: string) => Promise<BrandConfig>;
  logLookupFailure: (hostname: string) => void;
};

export function resolveStorefrontImageObjectPath(
  empresaId: string,
  scopedProductIds: ReadonlySet<string>,
  row: ImagenProductoRow,
): string | null {
  if (!scopedProductIds.has(row.producto_id)) return null;

  const pathPresent = row.path !== null;
  const legacyPresent = row.url_imagen !== null;
  if (pathPresent && legacyPresent && row.path !== row.url_imagen) return null;

  const candidate = pathPresent ? row.path : row.url_imagen;
  if (!candidate) return null;

  const allowedPrefix = `empresa/${empresaId}/producto/${row.producto_id}/`;
  if (!candidate.startsWith(allowedPrefix)) return null;

  const filename = candidate.slice(allowedPrefix.length);
  if (!filename || filename === "." || filename === ".." || /[\\/?#\x00-\x1f\x7f]/.test(filename)) {
    return null;
  }
  return candidate;
}

export async function loadStorefrontCatalog(
  empresaId: string,
  client: StorefrontClient,
): Promise<ProductoStorefront[]> {
  const { data: productosData, error: productosError } = await client
    .from("producto")
    .select("id, nombre, descripcion, precio, estado, stock, empresa_id")
    .eq("empresa_id", empresaId)
    .eq("estado", "published")
    .order("nombre", { ascending: true })
    .returns<ProductoRow[]>();

  if (productosError) throw new Error("product_read_failed");

  const productos = (productosData ?? []).filter(
    (producto) => producto.empresa_id === undefined || producto.empresa_id === empresaId,
  );
  const productoIds = productos.map((producto) => producto.id);
  const scopedProductIds = new Set(productoIds);

  const { data: resumenData } = await client
    .from("producto_stock_resumen")
    .select("producto_id, stock_total, usa_variantes")
    .eq("empresa_id", empresaId)
    .returns<StockResumenRow[]>();
  const resumenMap = new Map<string, StockResumenRow>(
    (resumenData ?? []).filter((row: StockResumenRow) => scopedProductIds.has(row.producto_id)).map((row: StockResumenRow) => [row.producto_id, row]),
  );

  let variantesData: ProductoVarianteRow[] = [];
  let imagenesData: ImagenProductoRow[] = [];
  if (productoIds.length > 0) {
    const variantesResult = await client
      .from("producto_variante")
      .select("id, producto_id, talle, stock")
      .eq("empresa_id", empresaId)
      .in("producto_id", productoIds)
      .eq("activo", true)
      .order("talle", { ascending: true })
      .returns<ProductoVarianteRow[]>();
    variantesData = variantesResult.data ?? [];

    const imagenesResult = await client
      .from("imagen_producto")
      .select("producto_id, path, url_imagen, es_principal, creado_en")
      .in("producto_id", productoIds)
      .is("deleted_at", null)
      .order("es_principal", { ascending: false })
      .order("creado_en", { ascending: true })
      .returns<ImagenProductoRow[]>();
    imagenesData = imagenesResult.data ?? [];
  }

  const variantesMap = new Map<string, ProductoStorefront["variantes"]>();
  for (const variante of variantesData) {
    if (!scopedProductIds.has(variante.producto_id) || !(variante.stock > 0)) continue;
    const current = variantesMap.get(variante.producto_id) ?? [];
    current.push({ variante_id: variante.id, talle: variante.talle, stock: variante.stock });
    variantesMap.set(variante.producto_id, current);
  }

  const imageMap = new Map<string, string>();
  for (const imagen of imagenesData) {
    if (imageMap.has(imagen.producto_id)) continue;
    const objectPath = resolveStorefrontImageObjectPath(empresaId, scopedProductIds, imagen);
    if (!objectPath) continue;
    try {
      const { data } = await client.storage
        .from(BUCKET_PRODUCTO_IMAGENES)
        .createSignedUrl(objectPath, 60 * 60);
      if (data?.signedUrl) imageMap.set(imagen.producto_id, data.signedUrl);
    } catch {
      // A failed signature omits this image and preserves catalog availability.
    }
  }

  return productos.map((producto: ProductoRow) => {
    const resumen = resumenMap.get(producto.id);
    const variantes = variantesMap.get(producto.id) ?? [];
    const stockBase = typeof producto.stock === "number" ? producto.stock : 0;
    return {
      producto_id: producto.id,
      nombre: producto.nombre,
      descripcion: producto.descripcion,
      precio: Number(producto.precio),
      stock_efectivo: resumen?.usa_variantes
        ? variantes.reduce((total, variante) => total + variante.stock, 0)
        : typeof resumen?.stock_total === "number" ? resumen.stock_total : stockBase,
      usa_variantes: resumen?.usa_variantes ?? false,
      variantes,
      imagen_url: imageMap.get(producto.id) ?? null,
      estado: producto.estado,
      empresa_id: producto.empresa_id ?? empresaId,
    };
  });
}

export async function loadStorefrontCategories(
  empresaId: string,
  client: StorefrontCategoryClient,
): Promise<CategoriaStorefront[]> {
  const { data, error } = await client
    .from("categoria")
    .select("id, nombre, empresa_id")
    .eq("empresa_id", empresaId)
    .order("nombre", { ascending: true })
    .returns<CategoriaRow[]>();

  if (error) throw new Error("category_read_failed");

  return (data ?? [])
    .filter(
      (row): row is CategoriaRow & { id: string; nombre: string } =>
        typeof row?.id === "string" &&
        typeof row?.nombre === "string" &&
        row.nombre.trim().length > 0 &&
        (row.empresa_id === undefined || row.empresa_id === empresaId),
    )
    .map((row) => ({
      categoria_id: row.id,
      nombre: row.nombre,
      empresa_id: typeof row.empresa_id === "string" ? row.empresa_id : empresaId,
    }));
}

export async function resolveStorefrontServerSideProps(
  context: ServerContext,
  dependencies: ServerDependencies,
) {
  const loadCategories = dependencies.loadCategories;
  const includeCategories = loadCategories !== undefined;
  const withCategories = <T extends Record<string, unknown>>(props: T) =>
    includeCategories ? { ...props, categorias: [] as CategoriaStorefront[] } : props;

  const resolution = await resolveStorefrontTenant(context.req, dependencies.findByHostname);
  if (resolution.ok === false) {
    if (resolution.reason === "invalid_host" || resolution.reason === "unknown_host") {
      return { notFound: true as const };
    }
    context.res.statusCode = 503;
    context.res.setHeader("Cache-Control", "no-store");
    dependencies.logLookupFailure(resolution.hostname);
    return {
      props: withCategories({
        empresaId: null,
        productos: [],
        brand: NEUTRAL_BRAND,
        error: "storefront_unavailable" as const,
      }),
    };
  }

  const empresaId = resolution.tenant.empresaId;
  // Brand resolution is best effort: a failed brand read degrades to the
  // neutral identity, it never replaces the catalog with a 503.
  const loadBrand = dependencies.loadBrand;
  const brandPromise: Promise<BrandConfig> = loadBrand
    ? Promise.resolve()
        .then(() => loadBrand(empresaId))
        .then((brand) => brand ?? NEUTRAL_BRAND)
        .catch(() => NEUTRAL_BRAND)
    : Promise.resolve(NEUTRAL_BRAND);

  try {
    const categoriesPromise: Promise<CategoriaStorefront[]> =
      loadCategories !== undefined
        ? Promise.resolve().then(() => loadCategories(empresaId))
        : Promise.resolve([]);
    const [productos, brand, categorias] = await Promise.all([
      dependencies.loadCatalog(empresaId),
      brandPromise,
      categoriesPromise,
    ]);
    const props = includeCategories
      ? { empresaId, productos, brand, categorias, error: null }
      : { empresaId, productos, brand, error: null };
    return { props };
  } catch {
    const brand = await brandPromise;
    return {
      props: withCategories({
        empresaId,
        productos: [],
        brand,
        error: "product_read_failed" as const,
      }),
    };
  }
}
