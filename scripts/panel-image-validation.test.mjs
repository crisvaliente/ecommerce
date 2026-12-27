import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  MAX_PRODUCT_IMAGE_BYTES,
  PRODUCT_IMAGE_CONTENT_ERROR,
  PRODUCT_IMAGE_FORMAT_ERROR,
  PRODUCT_IMAGE_SIZE_ERROR,
  detectImageFormatFromBytes,
  validateProductImage,
  validateProductImageFile,
} from "../src/lib/imageValidation.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

function fileLike(name, type, bytes, size = bytes.byteLength) {
  return { name, type, size, bytes };
}

test("detects real PNG, JPEG and WebP magic bytes", () => {
  assert.equal(detectImageFormatFromBytes(PNG), "png");
  assert.equal(detectImageFormatFromBytes(JPEG), "jpeg");
  assert.equal(detectImageFormatFromBytes(WEBP), "webp");

  for (const bytes of [
    new Uint8Array([0x00, 0x01, 0x02]),
    SVG,
    new Uint8Array([0xff, 0xd8]),
    new TextEncoder().encode("RIFFxxxxAVI "),
  ]) {
    assert.equal(detectImageFormatFromBytes(bytes), null);
  }
});

test("accepts real matching files and normalizes extensions/MIME", () => {
  assert.deepEqual(validateProductImage(fileLike("foto.png", "image/png", PNG)), {
    format: "png",
    ext: "png",
    mimeType: "image/png",
  });
  assert.deepEqual(validateProductImage(fileLike("foto.JPEG", "image/jpeg", JPEG)), {
    format: "jpeg",
    ext: "jpg",
    mimeType: "image/jpeg",
  });
  assert.deepEqual(validateProductImage(fileLike("foto.webp", "image/webp", WEBP)), {
    format: "webp",
    ext: "webp",
    mimeType: "image/webp",
  });
  // Some browsers leave the MIME empty; magic bytes + extension still decide.
  assert.equal(validateProductImage(fileLike("foto.jpg", "", JPEG)).ext, "jpg");
});

test("rejects fake signatures even with an image extension", () => {
  for (const [name, type] of [
    ["foto.png", "image/png"],
    ["foto.jpg", "image/jpeg"],
    ["foto.webp", "image/webp"],
  ]) {
    assert.throws(
      () => validateProductImage(fileLike(name, type, new TextEncoder().encode("not an image"))),
      (error) => error instanceof Error && error.message === PRODUCT_IMAGE_CONTENT_ERROR,
      name,
    );
  }
  assert.throws(
    () => validateProductImage(fileLike("foto.png", "image/png", new Uint8Array([0x89, 0x50]))),
    /no es una imagen/i,
  );
});

test("rejects a misleading extension or declared MIME", () => {
  assert.throws(
    () => validateProductImage(fileLike("foto.png", "image/jpeg", JPEG)),
    /no coincide con la extensión \.png/i,
  );
  assert.throws(
    () => validateProductImage(fileLike("foto.jpg", "image/jpeg", PNG)),
    /no coincide con la extensión \.jpg/i,
  );
  assert.throws(
    () => validateProductImage(fileLike("foto.webp", "image/webp", PNG)),
    /no coincide con la extensión \.webp/i,
  );
  assert.throws(
    () => validateProductImage(fileLike("foto.png", "image/jpeg", PNG)),
    /tipo de archivo declarado no coincide/i,
  );
});

test("rejects SVG by extension, MIME or disguised content", () => {
  assert.throws(
    () => validateProductImage(fileLike("logo.svg", "image/svg+xml", SVG)),
    (error) => error instanceof Error && error.message === PRODUCT_IMAGE_FORMAT_ERROR,
  );
  assert.throws(
    () => validateProductImage(fileLike("logo.png", "image/svg+xml", SVG)),
    (error) => error instanceof Error && error.message === PRODUCT_IMAGE_FORMAT_ERROR,
  );
  assert.throws(
    () => validateProductImage(fileLike("logo.png", "image/png", SVG)),
    (error) => error instanceof Error && error.message === PRODUCT_IMAGE_CONTENT_ERROR,
  );
});

test("rejects files above the 5 MB limit and empty files", () => {
  assert.equal(MAX_PRODUCT_IMAGE_BYTES, 5 * 1024 * 1024);
  assert.throws(
    () => validateProductImage(fileLike("grande.png", "image/png", PNG, MAX_PRODUCT_IMAGE_BYTES + 1)),
    (error) => error instanceof Error && error.message === PRODUCT_IMAGE_SIZE_ERROR,
  );
  assert.doesNotThrow(() =>
    validateProductImage(fileLike("limite.png", "image/png", PNG, MAX_PRODUCT_IMAGE_BYTES)),
  );
  assert.throws(
    () => validateProductImage(fileLike("vacio.png", "image/png", PNG, 0)),
    /vacío/i,
  );
});

test("async file validator reads bytes and rejects before upload", async () => {
  const valid = await validateProductImageFile({
    name: "foto.jpeg",
    type: "image/jpeg",
    size: JPEG.byteLength,
    arrayBuffer: async () => JPEG.buffer.slice(JPEG.byteOffset, JPEG.byteOffset + JPEG.byteLength),
  });
  assert.deepEqual(valid, { format: "jpeg", ext: "jpg", mimeType: "image/jpeg" });

  await assert.rejects(
    validateProductImageFile({
      name: "falso.png",
      type: "image/png",
      size: SVG.byteLength,
      arrayBuffer: async () => SVG.buffer.slice(SVG.byteOffset, SVG.byteOffset + SVG.byteLength),
    }),
    /no es una imagen/i,
  );

  await assert.rejects(
    validateProductImageFile({
      name: "grande.png",
      type: "image/png",
      size: MAX_PRODUCT_IMAGE_BYTES + 1,
      arrayBuffer: async () => {
        throw new Error("must not read oversized files");
      },
    }),
    /5 MB/,
  );
});

test("panel upload flow validates files before storage and aligns the input accept list", async () => {
  const storage = await readFile(
    new URL("../src/utils/storageProductoImagen.ts", import.meta.url),
    "utf8",
  );
  assert.match(storage, /validateProductImageFile\(file\)/);
  assert.ok(storage.indexOf("validateProductImageFile(file)") < storage.indexOf("supabase.storage"));

  const form = await readFile(
    new URL("../src/pages/panel/productos/ProductForm.tsx", import.meta.url),
    "utf8",
  );
  assert.match(form, /accept="image\/jpeg,image\/png,image\/webp"/);
  assert.match(form, /5 MB/);
});
