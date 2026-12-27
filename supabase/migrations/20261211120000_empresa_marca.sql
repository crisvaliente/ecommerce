begin;

set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- ADR 0001 §3 + ADR 0004: per-company visual identity. Columns intentionally
-- have no business defaults (no Raeyz colors, name or fonts): a NULL column
-- means "not customized", and the resolver in src/lib/storeBrand.ts applies
-- NEUTRAL_BRAND in code. Reads happen through service_role (SSR); writes are
-- performed by the operator as the postgres role, which bypasses RLS.
create table public.empresa_marca (
  empresa_id uuid primary key references public.empresa (id) on delete cascade,
  nombre text not null,
  descripcion text,
  logo_path text,
  hero_path text,
  favicon_path text,
  color_bg text,
  color_surface text,
  color_dark text,
  color_text text,
  color_text_inverse text,
  color_primary text,
  color_border text,
  color_muted text,
  font_title text,
  font_body text,
  version bigint not null default 1,
  actualizado_en timestamptz not null default now(),
  constraint empresa_marca_nombre_length
    check (char_length(nombre) between 1 and 255),
  constraint empresa_marca_descripcion_length
    check (descripcion is null or char_length(descripcion) <= 1000),
  constraint empresa_marca_color_bg_hex
    check (color_bg is null or color_bg ~ '^#[0-9a-fA-F]{6}$'),
  constraint empresa_marca_color_surface_hex
    check (color_surface is null or color_surface ~ '^#[0-9a-fA-F]{6}$'),
  constraint empresa_marca_color_dark_hex
    check (color_dark is null or color_dark ~ '^#[0-9a-fA-F]{6}$'),
  constraint empresa_marca_color_text_hex
    check (color_text is null or color_text ~ '^#[0-9a-fA-F]{6}$'),
  constraint empresa_marca_color_text_inverse_hex
    check (color_text_inverse is null or color_text_inverse ~ '^#[0-9a-fA-F]{6}$'),
  constraint empresa_marca_color_primary_hex
    check (color_primary is null or color_primary ~ '^#[0-9a-fA-F]{6}$'),
  constraint empresa_marca_color_border_hex
    check (color_border is null or color_border ~ '^#[0-9a-fA-F]{6}$'),
  constraint empresa_marca_color_muted_hex
    check (color_muted is null or color_muted ~ '^#[0-9a-fA-F]{6}$'),
  constraint empresa_marca_font_title_allowed
    check (font_title is null or font_title in ('Inter', 'Raleway')),
  constraint empresa_marca_font_body_allowed
    check (font_body is null or font_body in ('Inter', 'Raleway')),
  -- Every non-null asset path must belong to the row's own company:
  -- empresa/<empresa_id>/marca/<safe filename>, with no traversal segments.
  constraint empresa_marca_asset_paths_scoped
    check (
      (logo_path is null or (
        logo_path like 'empresa/' || empresa_id::text || '/marca/%'
        and logo_path ~ ('^empresa/' || empresa_id::text || '/marca/[A-Za-z0-9._-]+$')
        and logo_path !~ '/[.][.]?(/|$)'
      ))
      and (hero_path is null or (
        hero_path like 'empresa/' || empresa_id::text || '/marca/%'
        and hero_path ~ ('^empresa/' || empresa_id::text || '/marca/[A-Za-z0-9._-]+$')
        and hero_path !~ '/[.][.]?(/|$)'
      ))
      and (favicon_path is null or (
        favicon_path like 'empresa/' || empresa_id::text || '/marca/%'
        and favicon_path ~ ('^empresa/' || empresa_id::text || '/marca/[A-Za-z0-9._-]+$')
        and favicon_path !~ '/[.][.]?(/|$)'
      ))
    )
);

alter table public.empresa_marca enable row level security;
alter table public.empresa_marca force row level security;

revoke all on table public.empresa_marca from public, anon, authenticated, service_role;
grant select on table public.empresa_marca to service_role;

commit;
