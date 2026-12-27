// src/pages/index.tsx
import React from "react";
import type { GetServerSideProps, InferGetServerSidePropsType } from "next";
import HomeLayout from "../components/ui/HomeLayout";
import FgV2Home from "../components/fg/home/FgV2Home";
import { supabaseServer } from "../lib/supabaseServer";
import { createStoreDomainLookup } from "../lib/storeRequest";
import { loadStoreBrand, type BrandConfig } from "../lib/storeBrand";
import {
  loadStorefrontCatalog,
  loadStorefrontCategories,
  resolveStorefrontServerSideProps,
  type CategoriaStorefront,
  type ProductoStorefront,
} from "../lib/storefrontCatalog";
import { resolveStorefrontHome } from "../lib/storefrontHome";
import { usePresentation } from "../lib/presentationContext";

type PageProps = {
  empresaId: string | null;
  productos: ProductoStorefront[];
  categorias: CategoriaStorefront[];
  hasCategories: boolean;
  brand: BrandConfig;
  error: string | null;
};

export const getServerSideProps: GetServerSideProps<PageProps> = async (context) => {
  const result = await resolveStorefrontServerSideProps(context, {
    findByHostname: createStoreDomainLookup(supabaseServer),
    loadCatalog: (empresaId) => loadStorefrontCatalog(empresaId, supabaseServer),
    loadCategories: (empresaId) => loadStorefrontCategories(empresaId, supabaseServer),
    loadBrand: (empresaId) => loadStoreBrand(supabaseServer, empresaId),
    logLookupFailure: (hostname) => {
      console.error("[storefront-tenant] lookup_failed", { hostname });
    },
  });

  if ("notFound" in result && result.notFound) {
    return { notFound: true };
  }

  const resolvedProps = result.props as {
    empresaId: string | null;
    productos: ProductoStorefront[];
    categorias?: CategoriaStorefront[];
    brand: BrandConfig;
    error: string | null;
  };

  const categorias = resolvedProps.categorias ?? [];

  return {
    props: {
      empresaId: resolvedProps.empresaId,
      productos: resolvedProps.productos ?? [],
      categorias,
      hasCategories: categorias.length > 0,
      brand: resolvedProps.brand,
      error: resolvedProps.error,
    },
  };
};

const Home: React.FC<InferGetServerSidePropsType<typeof getServerSideProps>> = ({
  empresaId,
  productos,
  categorias,
}) => {
  const home = resolveStorefrontHome(empresaId);
  const presentation = usePresentation();

  if (presentation?.variant === "fg-v2") {
    return (
      <FgV2Home
        home={home}
        empresaId={empresaId}
        productos={productos}
        categorias={categorias}
      />
    );
  }

  return (
    <HomeLayout
      home={home}
      empresaId={empresaId}
      productos={productos}
      categorias={categorias}
    />
  );
};

export default Home;
