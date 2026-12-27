import React, { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import NavLink from '../ui/NavLink';
import SearchBar from './SearchBar';
import { useRouter } from 'next/router';
import CartButton from '../ui/CartButton';
import { useCart } from '../ui/CartContext';
import LoginMenu from './LoginMenu';
import { useAuth } from '../../context/AuthContext';
import { useBrand } from '../../lib/brandContext';
import { brandLogoSrc } from '../../lib/brandUi';
import { usePresentation } from '../../lib/presentationContext';
import FgV2Header from '../fg/header/FgV2Header';

const SEARCH_RESULTS_PATH = '/busqueda';

// Rutas del storefront que todavía no existen como páginas: se ocultan hasta
// que estén disponibles. Para reactivar una entrada alcanza con quitarla de acá.
export const HIDDEN_STOREFRONT_HREFS = new Set<string>([
  SEARCH_RESULTS_PATH,
  '/mis-ordenes',
  '/mi-billetera',
  '/rastrear-pedido',
  '/sorteo-mensual',
  '/devoluciones',
]);

export const isStorefrontHrefEnabled = (href: string): boolean =>
  !HIDDEN_STOREFRONT_HREFS.has(href);

const USER_MENU_LINKS = [
  { href: '/mis-ordenes', label: 'Mis órdenes' },
  { href: '/mi-cuenta', label: 'Mi cuenta' },
  { href: '/mi-billetera', label: 'Mi Billetera' },
  { href: '/rastrear-pedido', label: 'Rastrear pedido' },
  { href: '/sorteo-mensual', label: 'Sorteo mensual' },
  { href: '/devoluciones', label: 'Devoluciones' },
].filter((link) => isStorefrontHrefEnabled(link.href));

const Header: React.FC = () => {
  const presentation = usePresentation();
  const router = useRouter();
  const brand = useBrand();
  const logoSrc = brandLogoSrc(brand);
  const { itemCount } = useCart();
  const [menuOpen, setMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);

  const { sessionUser, dbUser, signOut } = useAuth();
  const searchEnabled = isStorefrontHrefEnabled(SEARCH_RESULTS_PATH);

  const handleLogout = async () => {
    await signOut();
    router.push('/');
  };

  const handleSearch = (query: string) => {
    if (searchEnabled && query.trim()) {
      router.push(`${SEARCH_RESULTS_PATH}?q=${encodeURIComponent(query)}`);
    }
  };

  const toggleMenu = () => {
    setMenuOpen(!menuOpen);
  };

  const toggleUserMenu = () => {
    setUserMenuOpen(!userMenuOpen);
  };

  // Cerrar menú usuario al hacer clic fuera
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setUserMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  if (presentation?.variant === 'fg-v2') {
    return <FgV2Header presentation={presentation} userMenuLinks={USER_MENU_LINKS} />;
  }

  return (
    <header className="bg-background text-text p-4 font-raleway">
      <div className="container mx-auto flex flex-wrap items-center justify-between">

        {/* Logo */}
        <div className="flex-shrink-0 bg-background p-1 rounded">
          <Link href="/">
            {logoSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={logoSrc}
                alt={`Logo ${brand.name}`}
                width={40}
                height={40}
                className="h-10 w-auto"
              />
            ) : (
              <span className="block px-1 text-lg font-semibold leading-10 text-[var(--color-accent-text)]">
                {brand.name}
              </span>
            )}
          </Link>
        </div>

        {/* Botón hamburguesa (mobile) */}
        <button
          className="block md:hidden text-text focus:outline-none"
          onClick={toggleMenu}
          aria-label="Toggle menu"
        >
          <svg className="h-6 w-6 fill-current" viewBox="0 0 24 24">
            {menuOpen ? (
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M18.364 5.636a1 1 0 00-1.414-1.414L12 9.172 7.05 4.222a1 1 0 10-1.414 1.414L10.828 12l-5.192 5.192a1 1 0 101.414 1.414L12 14.828l4.95 4.95a1 1 0 001.414-1.414L13.172 12l5.192-5.192z"
              />
            ) : (
              <path
                fillRule="evenodd"
                d="M4 5h16v2H4V5zm0 6h16v2H4v-2zm0 6h16v2H4v-2z"
              />
            )}
          </svg>
        </button>

        {/* NAV principal */}
        <nav
          className={`w-full md:flex md:items-center md:w-auto ${
            menuOpen ? 'block' : 'hidden'
          } md:block`}
        >
          <ul className="flex flex-col md:flex-row md:justify-center md:space-x-8 text-lg">
            {/* Links públicos */}
            <li>
              <NavLink href="/">Inicio</NavLink>
            </li>
            <li>
              <NavLink href="/coleccion">Colección</NavLink>
            </li>
            <li>
              <NavLink href="/nosotros">Nosotros</NavLink>
            </li>
            <li>
              <NavLink href="/contacto">Contacto</NavLink>
            </li>

            {/* Acceso al panel solo para admin/staff */}
            {(dbUser?.rol === 'admin' || dbUser?.rol === 'staff') && (
              <li>
                <NavLink href="/panel">Panel</NavLink>
              </li>
            )}

            {/* Extra para usuarios logueados con rol cliente */}
            {dbUser?.rol === 'cliente' && (
              <>
                <li>
                  <NavLink href="/coleccion">Catálogo</NavLink>
                </li>
                {isStorefrontHrefEnabled('/mis-ordenes') && (
                  <li>
                    <NavLink href="/mis-ordenes">Mis Órdenes</NavLink>
                  </li>
                )}
                <li>
                  <NavLink href="/mi-cuenta">Mi Cuenta</NavLink>
                </li>
              </>
            )}
          </ul>
        </nav>

        {/* Search + User + Cart */}
        <div className="flex items-center gap-4 flex-shrink-0 mt-4 md:mt-0 w-full md:w-auto">
          {searchEnabled && (
            <SearchBar onSearch={handleSearch} placeholder="Buscar..." />
          )}

          {sessionUser ? (
            <div className="relative" ref={userMenuRef}>
              <button
                onClick={toggleUserMenu}
                className="flex items-center space-x-2 text-text hover:underline focus:outline-none"
                aria-haspopup="true"
                aria-expanded={userMenuOpen}
              >
                <span>{dbUser?.nombre || sessionUser.email}</span>
                <svg
                  className={`w-4 h-4 transition-transform duration-200 ${
                    userMenuOpen ? 'transform rotate-180' : ''
                  }`}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {userMenuOpen && (
                <div className="absolute right-0 mt-2 w-48 bg-white rounded-md shadow-lg z-50 text-gray-800">
                  {USER_MENU_LINKS.map((link) => (
                    <Link
                      key={link.href}
                      href={link.href}
                      className="block px-4 py-2 hover:bg-gray-100 cursor-pointer"
                    >
                      {link.label}
                    </Link>
                  ))}
                  <button
                    onClick={handleLogout}
                    className="w-full text-left px-4 py-2 hover:bg-gray-100 cursor-pointer"
                  >
                    Salir
                  </button>
                </div>
              )}
            </div>
          ) : (
            <LoginMenu />
          )}

          <CartButton itemCount={itemCount} />
        </div>
      </div>
    </header>
  );
};

export default Header;
