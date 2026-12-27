import { createContext, useContext, type ReactNode } from "react";
import type { StorefrontPresentation } from "./storefrontPresentation.ts";

// Holds the presentation (top bar + navigation) of the company resolved from
// the request host. null means the company has no explicit presentation and
// the current storefront behavior must render unchanged (Raeyz and any company
// without an entry in the presentation registry).
export const PresentationContext = createContext<StorefrontPresentation | null>(null);

export function PresentationProvider({
  presentation,
  children,
}: {
  presentation: StorefrontPresentation | null;
  children: ReactNode;
}) {
  return (
    <PresentationContext.Provider value={presentation ?? null}>
      {children}
    </PresentationContext.Provider>
  );
}

export function usePresentation(): StorefrontPresentation | null {
  return useContext(PresentationContext) ?? null;
}
