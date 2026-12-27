import React from "react";
import ProductCard from "./ProductCard";
import type { ProductoStorefront } from "../../lib/storefrontCatalog";

export type ProductGridProps = {
  productos?: readonly ProductoStorefront[];
};

function formatStockLabel(stock: number): string {
  if (stock <= 0) return "Sin stock";
  if (stock === 1) return "1 unidad disponible";
  return `${stock} unidades disponibles`;
}

const ProductGrid: React.FC<ProductGridProps> = ({ productos = [] }) => {
  if (productos.length === 0) return null;

  return (
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
      {productos.map((producto) => (
        <ProductCard
          key={producto.producto_id}
          nombre={producto.nombre}
          descripcion={producto.descripcion}
          precio={producto.precio}
          stockLabel={formatStockLabel(producto.stock_efectivo)}
          disponible={producto.stock_efectivo > 0}
          canBuy={producto.stock_efectivo > 0 && producto.precio > 0}
          imageUrl={producto.imagen_url}
          imageAlt={producto.nombre}
          action={{ label: "Ver en catálogo", href: "/coleccion" }}
        />
      ))}
    </div>
  );
};

export default ProductGrid;
