import { createContext, useContext, type ReactNode } from "react";
import { NEUTRAL_BRAND, type BrandConfig } from "./storeBrand.ts";

// Holds the brand of the company resolved from the request host so every
// public component (Header, Footer, ProductCard, pages) reads the same
// BrandConfig without each one querying or reading instance.config.json.
export const BrandContext = createContext<BrandConfig>(NEUTRAL_BRAND);

export function BrandProvider({
  brand,
  children,
}: {
  brand: BrandConfig;
  children: ReactNode;
}) {
  return <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>;
}

export function useBrand(): BrandConfig {
  return useContext(BrandContext) ?? NEUTRAL_BRAND;
}
