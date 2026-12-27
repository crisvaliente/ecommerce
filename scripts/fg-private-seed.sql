-- FG private seed (Supabase Cloud, proyecto nuevo FGHerramientas).
--
-- Creates / converges the FG tenant on a brand-new database initialized with the
-- full supabase/migrations chain:
--
--   * public.empresa          -> id 34f72f79-8a9c-44a9-aa4f-a881a354f3a2, slug 'fg'
--   * public.empresa_dominio  -> 'fg.tiendaro.com' -> FG
--   * public.usuario          -> the OWNER's existing profile promoted to admin of FG
--
-- It intentionally does NOT create a public.empresa_mercadopago row: payments stay
-- disabled until the operator loads sealed credentials for FG.
--
-- The owner's Supabase Auth user is created by the operator (Dashboard / Admin API)
-- BEFORE running this file. The auth trigger on_auth_user_created creates a fresh
-- 'cliente' profile for it; this seed only promotes that exact profile to
-- admin of FG (rol='admin', empresa_id=FG, onboarding=false). If the profile is
-- already bound to another company the seed fails closed instead of stealing it.
--
-- Usage (psql variables; the owner email is NEVER stored in this repository):
--
--   psql "$SUPABASE_DB_URL" -v owner_email="<EMAIL_DEL_DUENO>" -f scripts/fg-private-seed.sql
--
--   owner_email  required. Exact email of the Auth user created for the owner.
--
-- Idempotent: safe to run repeatedly; a second run changes nothing.
-- No secrets are required or written by this file.

\set ON_ERROR_STOP on

\if :{?owner_email}
\else
do $$
begin
  raise exception 'fg_seed_owner_email_required: pass -v owner_email=<EMAIL_DEL_DUENO>';
end
$$;
\endif

begin;

set local lock_timeout = '5s';
set local statement_timeout = '30s';
-- psql does not substitute :'var' inside dollar-quoted bodies, so the value is
-- passed to the DO block through a transaction-local setting.
set local fg_seed.owner_email to :'owner_email';

do $seed$
declare
  -- FG tenant identity (exact, provided by the owner).
  c_empresa_id constant uuid := '34f72f79-8a9c-44a9-aa4f-a881a354f3a2';
  c_hostname constant text := 'fg.tiendaro.com';
  c_nombre constant text := 'FG | La Casa de la Herramienta';
  c_slug constant text := 'fg';

  v_email text := lower(btrim(current_setting('fg_seed.owner_email')));
  v_auth_uid uuid;
  v_profile public.usuario%rowtype;
  v_rows bigint;
begin
  if v_email is null or v_email = '' or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'fg_seed_owner_email_invalid';
  end if;

  -- 1) Company. nombre/slug converge on re-run; a conflicting slug owned by
  --    another company aborts the transaction (unique index empresa_slug_key).
  insert into public.empresa (id, nombre, slug, descripcion)
  values (c_empresa_id, c_nombre, c_slug, null)
  on conflict (id) do nothing;

  update public.empresa
     set nombre = c_nombre,
         slug = c_slug
   where id = c_empresa_id
     and (nombre is distinct from c_nombre or slug is distinct from c_slug);

  if not exists (select 1 from public.empresa where id = c_empresa_id and slug = c_slug) then
    raise exception 'fg_seed_empresa_not_converged:%', c_empresa_id;
  end if;

  -- 2) Domain. hostname is the primary key; an existing row for another company
  --    is a hard conflict, never a silent re-assignment.
  insert into public.empresa_dominio (hostname, empresa_id)
  values (c_hostname, c_empresa_id)
  on conflict (hostname) do nothing;

  if not exists (
    select 1 from public.empresa_dominio
    where hostname = c_hostname and empresa_id = c_empresa_id
  ) then
    raise exception 'fg_seed_dominio_conflict:%', c_hostname;
  end if;

  -- 3) Owner Auth user must already exist (operator created it beforehand).
  select a.id into v_auth_uid
  from auth.users a
  where lower(btrim(a.email)) = v_email;

  if v_auth_uid is null then
    raise exception 'fg_seed_auth_user_missing: create the Auth user for % first (Dashboard or Admin API)', v_email;
  end if;

  -- 4) Profile created by the auth trigger on_auth_user_created.
  select * into v_profile
  from public.usuario u
  where u.supabase_uid = v_auth_uid
  for update;

  if not found then
    raise exception 'fg_seed_profile_missing: no public.usuario row for auth user % (auth trigger did not run)', v_auth_uid;
  end if;

  if lower(btrim(v_profile.correo)) <> v_email then
    raise exception 'fg_seed_profile_email_mismatch:%', v_profile.id;
  end if;

  -- 5) Promote only a fresh default profile; converge an already-promoted one.
  if v_profile.rol = 'admin'
     and v_profile.empresa_id = c_empresa_id
     and v_profile.onboarding = false then
    -- already desired: idempotent no-op
    null;
  elsif v_profile.rol = 'cliente'
        and v_profile.empresa_id is null
        and v_profile.onboarding = true then
    update public.usuario
       set rol = 'admin',
           empresa_id = c_empresa_id,
           onboarding = false,
           updated_at = now()
     where id = v_profile.id
       and supabase_uid = v_auth_uid
       and rol = 'cliente'
       and empresa_id is null
       and onboarding = true;
    get diagnostics v_rows = row_count;
    if v_rows <> 1 then
      raise exception 'fg_seed_profile_promotion_ambiguous:% rows=%', v_profile.id, v_rows;
    end if;
  else
    raise exception 'fg_seed_profile_conflict:% rol=% empresa_id=%',
      v_profile.id, v_profile.rol, coalesce(v_profile.empresa_id::text, 'null');
  end if;

  -- Final invariants inside the transaction.
  select * into v_profile from public.usuario where supabase_uid = v_auth_uid;
  if v_profile.rol <> 'admin'
     or v_profile.empresa_id <> c_empresa_id
     or v_profile.onboarding is distinct from false then
    raise exception 'fg_seed_profile_not_converged:%', v_profile.id;
  end if;

  if exists (
    select 1 from public.usuario u
    where u.supabase_uid = v_auth_uid and u.empresa_id is distinct from c_empresa_id
  ) then
    raise exception 'fg_seed_owner_bound_to_other_company';
  end if;
end
$seed$;

commit;

-- ---------------------------------------------------------------------------
-- Post-seed verification (read-only). Expected values are the literal results;
-- any other value means the seed did not converge and must be investigated.
-- ---------------------------------------------------------------------------

\echo '== empresa (expected: 34f72f79-8a9c-44a9-aa4f-a881a354f3a2 | fg | FG | La Casa de la Herramienta) =='
select id, slug, nombre
from public.empresa
where id = '34f72f79-8a9c-44a9-aa4f-a881a354f3a2';

\echo '== empresa_dominio (expected: fg.tiendaro.com | 34f72f79-8a9c-44a9-aa4f-a881a354f3a2) =='
select hostname, empresa_id
from public.empresa_dominio
where hostname = 'fg.tiendaro.com';

\echo '== owner profile (expected: admin | FG uuid | onboarding=false) =='
select u.id, u.supabase_uid, u.correo, u.rol, u.empresa_id, u.onboarding
from public.usuario u
join auth.users a on a.id = u.supabase_uid
where lower(btrim(a.email)) = lower(btrim(:'owner_email'));

\echo '== FG admins/staff (expected: exactly 1) =='
select count(*) as fg_admin_staff
from public.usuario
where empresa_id = '34f72f79-8a9c-44a9-aa4f-a881a354f3a2'
  and rol in ('admin', 'staff');

\echo '== owner rows bound outside FG (expected: 0) =='
select count(*) as owner_outside_fg
from public.usuario u
join auth.users a on a.id = u.supabase_uid
where lower(btrim(a.email)) = lower(btrim(:'owner_email'))
  and (u.empresa_id is null or u.empresa_id <> '34f72f79-8a9c-44a9-aa4f-a881a354f3a2');

\echo '== empresa_mercadopago for FG (expected: 0 -> payments disabled) =='
select count(*) as fg_mercadopago_rows
from public.empresa_mercadopago
where empresa_id = '34f72f79-8a9c-44a9-aa4f-a881a354f3a2';

\echo '== empresa_marca for FG (expected: 0 rows -> storefront uses the FG code seed) =='
select count(*) as fg_marca_rows
from public.empresa_marca
where empresa_id = '34f72f79-8a9c-44a9-aa4f-a881a354f3a2';
