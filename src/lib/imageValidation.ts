// src/lib/imageValidation.ts
// Validación de imágenes de producto del panel.
//
// Los límites y formatos se alinean con lo que el panel necesita para el
// bucket privado `producto-imagenes`: las policies de Storage validan la ruta
// `empresa/{empresaId}/producto/{productoId}/{archivo}.{ext}` pero no el MIME
// ni el tamaño. La validación real ocurre en el navegador antes de subir:
//   - Tamaño máximo: 5 MB por archivo.
//   - Formatos permitidos: JPEG, PNG y WebP (sin SVG ni GIF).
//   - El contenido real (magic bytes) debe coincidir con la extensión y el MIME
//     declarado; un archivo renombrado a .png/.jpg se rechaza.

export const MAX_PRODUCT_IMAGE_MB = 5;
export const MAX_PRODUCT_IMAGE_BYTES = MAX_PRODUCT_IMAGE_MB * 1024 * 1024;

export const ALLOWED_PRODUCT_IMAGE_FORMATS = ["jpeg", "png", "webp"] as const;
export type ProductImageFormat = (typeof ALLOWED_PRODUCT_IMAGE_FORMATS)[number];

const FORMAT_TO_MIME: Record<ProductImageFormat, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

const EXTENSION_TO_FORMAT: Record<string, ProductImageFormat> = {
  jpg: "jpeg",
  jpeg: "jpeg",
  png: "png",
  webp: "webp",
};

const MIME_TO_FORMAT: Record<string, ProductImageFormat> = {
  "image/jpeg": "jpeg",
  "image/jpg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};

export const PRODUCT_IMAGE_FORMAT_ERROR =
  "Formato no permitido. Subí una imagen JPG, PNG o WebP.";
export const PRODUCT_IMAGE_SIZE_ERROR = `La imagen supera el máximo permitido de ${MAX_PRODUCT_IMAGE_MB} MB.`;
export const PRODUCT_IMAGE_CONTENT_ERROR =
  "El archivo no es una imagen JPEG, PNG o WebP válida.";

export type ValidatedProductImage = {
  format: ProductImageFormat;
  ext: "jpg" | "png" | "webp";
  mimeType: string;
};

export type ProductImageMeta = {
  name: string;
  type?: string | null;
  size: number;
};

export type ProductImageInput = ProductImageMeta & {
  bytes: Uint8Array;
};

export type ProductImageFileLike = ProductImageMeta & {
  arrayBuffer: () => Promise<ArrayBuffer>;
};

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let value = "";
  for (let index = start; index < start + length; index += 1) {
    value += String.fromCharCode(bytes[index] ?? 0);
  }
  return value;
}

// Firmas reales de los formatos permitidos.
export function detectImageFormatFromBytes(bytes: Uint8Array): ProductImageFormat | null {
  if (!(bytes instanceof Uint8Array)) return null;

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }

  if (
    bytes.length >= 12 &&
    ascii(bytes, 0, 4) === "RIFF" &&
    ascii(bytes, 8, 4) === "WEBP"
  ) {
    return "webp";
  }

  return null;
}

function extensionOf(name: string): string {
  const normalized = (name || "").trim();
  const dot = normalized.lastIndexOf(".");
  if (dot === -1 || dot === normalized.length - 1) return "";
  return normalized.slice(dot + 1).toLowerCase();
}

function validateMeta({ name, type, size }: ProductImageMeta): {
  expectedFormat: ProductImageFormat;
  declaredFormat: ProductImageFormat | null;
} {
  if (!Number.isFinite(size) || size <= 0) {
    throw new Error("El archivo está vacío.");
  }

  if (size > MAX_PRODUCT_IMAGE_BYTES) {
    throw new Error(PRODUCT_IMAGE_SIZE_ERROR);
  }

  const extension = extensionOf(name);
  const expectedFormat = EXTENSION_TO_FORMAT[extension];
  if (!expectedFormat) {
    throw new Error(PRODUCT_IMAGE_FORMAT_ERROR);
  }

  const declaredMime = (type || "").trim().toLowerCase();
  let declaredFormat: ProductImageFormat | null = null;
  if (declaredMime.length > 0) {
    declaredFormat = MIME_TO_FORMAT[declaredMime] ?? null;
    if (!declaredFormat) {
      throw new Error(PRODUCT_IMAGE_FORMAT_ERROR);
    }
  }

  return { expectedFormat, declaredFormat };
}

// Validación síncrona con los bytes ya leídos. Útil para tests y para
// reutilizar la lógica sin File/Blob.
export function validateProductImage({
  name,
  type,
  size,
  bytes,
}: ProductImageInput): ValidatedProductImage {
  const { expectedFormat, declaredFormat } = validateMeta({ name, type, size });
  const detectedFormat = detectImageFormatFromBytes(bytes);

  if (!detectedFormat) {
    throw new Error(PRODUCT_IMAGE_CONTENT_ERROR);
  }

  if (detectedFormat !== expectedFormat) {
    throw new Error(
      `El contenido del archivo no coincide con la extensión .${extensionOf(name)}.`,
    );
  }

  if (declaredFormat && declaredFormat !== detectedFormat) {
    throw new Error("El tipo de archivo declarado no coincide con el contenido.");
  }

  return {
    format: detectedFormat,
    ext: detectedFormat === "jpeg" ? "jpg" : detectedFormat,
    mimeType: FORMAT_TO_MIME[detectedFormat],
  };
}

export async function validateProductImageFile(
  file: ProductImageFileLike,
): Promise<ValidatedProductImage> {
  // Rechaza tamaño/extensión/MIME antes de leer el contenido completo.
  validateMeta({ name: file.name, type: file.type, size: file.size });

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new Error("No se pudo leer el archivo.");
  }

  return validateProductImage({
    name: file.name,
    type: file.type,
    size: typeof file.size === "number" ? file.size : bytes.byteLength,
    bytes,
  });
}
