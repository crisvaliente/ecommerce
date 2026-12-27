import React from "react";
import CategoryCard from "./CategoryCard";
import type { CategoriaStorefront } from "../../lib/storefrontCatalog";

export type CategoryGridProps = {
  categorias?: readonly CategoriaStorefront[];
};

const CategoryGrid: React.FC<CategoryGridProps> = ({ categorias = [] }) => {
  if (categorias.length === 0) return null;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {categorias.map((categoria) => (
        <CategoryCard
          key={categoria.categoria_id || categoria.nombre}
          categoria={categoria}
          nombre={categoria.nombre}
          href="/coleccion"
        />
      ))}
    </div>
  );
};

export default CategoryGrid;
