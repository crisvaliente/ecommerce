// src/components/ui/RayzSection.tsx (versión avanzada)
import React from 'react';
import Link from 'next/link';
import { useBrand } from '../../lib/brandContext';
import { brandHeroSrc } from '../../lib/brandUi';

interface RayzSectionProps {
  title?: string;
  subtitle?: string;
  buttonText?: string;
  buttonLink?: string;
  backgroundImage?: string;
}

const RayzSection: React.FC<RayzSectionProps> = ({
  title,
  subtitle,
  buttonText = "Ver colección",
  buttonLink = "/coleccion",
  backgroundImage
}) => {
  const brand = useBrand();
  const resolvedTitle = title ?? `Bienvenidx a ${brand.name}`;
  const resolvedSubtitle = subtitle ?? brand.description ?? "";
  const resolvedHero = backgroundImage ?? brandHeroSrc(brand) ?? undefined;

  return (
    <section className="relative h-[80vh] flex items-center justify-center bg-dark text-text-inverse overflow-hidden">
      {resolvedHero && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={resolvedHero}
          alt={`Presentación de ${brand.name}`}
          className="absolute inset-0 h-full w-full object-contain object-center opacity-100"
        />
      )}

      <div className="relative z-10 text-center px-4 max-w-4xl">
        <h1 className="text-4xl md:text-6xl font-bold mb-4 font-raleway">{resolvedTitle}</h1>
        <p className="text-lg md:text-xl mb-6">{resolvedSubtitle}</p>
        <Link href={buttonLink}>
          <button className="bg-text-inverse text-dark px-6 py-3 rounded-full font-semibold hover:opacity-90 transition">
            {buttonText}
          </button>
        </Link>
      </div>
    </section>
  );
};

export default RayzSection;
