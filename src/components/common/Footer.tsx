import React from "react";
import Link from "next/link";
import { useBrand } from "../../lib/brandContext";
import { brandLogoSrc } from "../../lib/brandUi";

const Footer: React.FC = () => {
  const brand = useBrand();
  const { name, description } = brand;
  const logoSrc = brandLogoSrc(brand);

  return (
    <footer className="bg-background p-8 text-foreground">
      <div className="container mx-auto grid grid-cols-1 gap-8 md:grid-cols-2">
        <div>
          <h3 className="mb-4 text-xl font-bold text-[var(--color-accent-text)]">
            {logoSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={logoSrc}
                alt={`Logo ${name}`}
                width={40}
                height={40}
                className="h-10 w-auto"
              />
            ) : (
              <span>{name}</span>
            )}
          </h3>
          {description && <p>{description}</p>}
        </div>
        <div>
          <h4 className="mb-4 font-semibold">Enlaces</h4>
          <ul className="space-y-2">
            <li><Link href="/" className="hover:text-[var(--color-accent-text)]">Inicio</Link></li>
            <li><Link href="/coleccion" className="hover:text-[var(--color-accent-text)]">Colección</Link></li>
            <li><Link href="/nosotros" className="hover:text-[var(--color-accent-text)]">Nosotros</Link></li>
            <li><Link href="/contacto" className="hover:text-[var(--color-accent-text)]">Contacto</Link></li>
          </ul>
        </div>
      </div>
      <div className="mt-8 border-t border-primary pt-8 text-center">
        <p>&copy; {new Date().getFullYear()} {name}. Todos los derechos reservados.</p>
      </div>
    </footer>
  );
};

export default Footer;
