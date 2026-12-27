import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import LoginMenu from '../../common/LoginMenu';
import { useCart } from '../../ui/CartContext';
import { useAuth } from '../../../context/AuthContext';
import { useBrand } from '../../../lib/brandContext';
import type { StorefrontPresentation } from '../../../lib/storefrontPresentation';
import styles from './FgV2Header.module.css';

type FgV2UserMenuLink = {
  href: string;
  label: string;
};

type FgV2HeaderProps = {
  presentation: StorefrontPresentation;
  userMenuLinks: readonly FgV2UserMenuLink[];
};

type CartDrawerComponent = React.ComponentType<{ isOpen: boolean; onClose: () => void }>;

export function buildFgCatalogSearchHref(rawQuery: string): string {
  const term = rawQuery.trim();
  return term ? `/coleccion?q=${encodeURIComponent(term)}` : '/coleccion';
}

function TruckIcon() {
  return (
    <svg className={styles.topBarIcon} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2 17V5H15V17H8M15 9H19L22 13V17H21M15 17H17M2 17H4M8 17A2 2 0 1 1 4 17A2 2 0 1 1 8 17M21 17A2 2 0 1 1 17 17A2 2 0 1 1 21 17" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg className={styles.topBarIcon} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M20 10Q20 15 12 22Q4 15 4 10A8 8 0 1 1 20 10 M15 10A3 3 0 1 1 9 10A3 3 0 1 1 15 10" />
    </svg>
  );
}

function MenuIcon({ className = styles.menuIcon }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 6H21M3 12H21M3 18H21" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg className={styles.searchIcon} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M18 10A8 8 0 1 1 2 10A8 8 0 1 1 18 10M16 16L22 22" />
    </svg>
  );
}

function CartIcon() {
  return (
    <svg className={styles.actionIcon} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2 3H5L8 16H19L22 7H6M10 20A1 1 0 1 1 8 20A1 1 0 1 1 10 20M20 20A1 1 0 1 1 18 20A1 1 0 1 1 20 20" />
    </svg>
  );
}

const FgV2Header: React.FC<FgV2HeaderProps> = ({ presentation, userMenuLinks }) => {
  const router = useRouter();
  const brand = useBrand();
  const { itemCount } = useCart();
  const { sessionUser, dbUser, signOut } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [CartDrawer, setCartDrawer] = useState<CartDrawerComponent | null>(null);
  const [query, setQuery] = useState('');
  const userMenuRef = useRef<HTMLDivElement>(null);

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

  const handleLogout = async () => {
    await signOut();
    router.push('/');
  };

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    router.push(buildFgCatalogSearchHref(query));
  };

  const openCart = () => {
    setCartOpen(true);
    if (!CartDrawer) {
      void import('../../ui/ShoppingCart')
        .then((module) => setCartDrawer(() => module.default))
        .catch((error) => {
          console.error('No se pudo cargar el carrito:', error);
        });
    }
  };

  return (
    <header className={styles.header} data-fg-v2="true">
      <div className={styles.topBar}>
        <div className={styles.topBarInner}>
          <span className={styles.topBarItem}>
            <TruckIcon />
            {presentation.topBar.delivery}
          </span>
          <span className={`${styles.topBarItem} ${styles.topBarLocation}`}>
            <PinIcon />
            {presentation.topBar.location}
          </span>
        </div>
      </div>

      <div className={styles.bar}>
        <button
          type="button"
          className={styles.menuButton}
          onClick={() => setMenuOpen((open) => !open)}
          aria-label="Menú"
          aria-expanded={menuOpen}
          aria-controls="fg-mobile-menu"
        >
          <MenuIcon />
        </button>

        <Link href="/" className={styles.logo} aria-label="FG Inicio">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/images/fg-logo.png"
            alt={`Logo ${brand.name}`}
            width={518}
            height={284}
            className={styles.logoImage}
          />
        </Link>

        <form
          className={styles.searchForm}
          role="search"
          action="/coleccion"
          method="get"
          onSubmit={handleSearchSubmit}
        >
          <input
            className={styles.searchInput}
            type="search"
            name="q"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar por herramienta, marca o trabajo"
            aria-label="Buscar productos"
          />
          <button type="submit" className={styles.searchButton} aria-label="Buscar">
            <SearchIcon />
          </button>
        </form>

        <div className={styles.actions}>
          {sessionUser ? (
            <div className={styles.account} ref={userMenuRef}>
              <button
                type="button"
                className={styles.accountButton}
                onClick={() => setUserMenuOpen((open) => !open)}
                aria-haspopup="true"
                aria-expanded={userMenuOpen}
              >
                <span>{dbUser?.nombre || sessionUser.email}</span>
                <svg
                  className={`${styles.accountChevron} ${
                    userMenuOpen ? styles.accountChevronOpen : ''
                  }`}
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path d="M6 9L12 15L18 9" />
                </svg>
              </button>

              {userMenuOpen && (
                <div className={styles.userMenu}>
                  {userMenuLinks.map((link) => (
                    <Link key={link.href} href={link.href} className={styles.userMenuLink}>
                      {link.label}
                    </Link>
                  ))}
                  <button type="button" onClick={handleLogout} className={styles.userMenuButton}>
                    Salir
                  </button>
                </div>
              )}
            </div>
          ) : (
            <LoginMenu />
          )}

          <button
            type="button"
            className={styles.actionButton}
            onClick={openCart}
            aria-label="Carrito"
          >
            <CartIcon />
            <span className={styles.actionLabel}>Carrito</span>
            <span className={styles.count} data-cart-item-count={itemCount}>
              {itemCount > 99 ? '99+' : itemCount}
            </span>
          </button>
        </div>
      </div>

      {menuOpen && (
        <div className={styles.mobileMenu} id="fg-mobile-menu" data-fg-mobile-menu="true">
          <nav className={styles.mobileNav} aria-label="Menú móvil">
            {presentation.nav.map((entry) => (
              <Link
                key={entry.href}
                href={entry.href}
                className={styles.mobileLink}
                onClick={() => setMenuOpen(false)}
              >
                {entry.label}
              </Link>
            ))}
          </nav>
        </div>
      )}

      <div className={styles.navBar}>
        <nav className={styles.nav} aria-label="Navegación principal">
          {presentation.nav.map((entry, index) => (
            <Link key={entry.href} href={entry.href} className={styles.navLink}>
              {index === 0 && <MenuIcon className={styles.navIcon} />}
              {entry.label}
            </Link>
          ))}
        </nav>
      </div>

      {CartDrawer && <CartDrawer isOpen={cartOpen} onClose={() => setCartOpen(false)} />}
    </header>
  );
};

export default FgV2Header;
