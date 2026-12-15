-- Source/tests only. Application requires separate human authorization.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table public.mp_test_recovery_proof (
  empresa_id uuid not null references public.empresa(id),
  pedido_id uuid not null unique references public.pedido(id),
  intento_id uuid primary key references public.intento_pago(id),
  receipt_id uuid not null unique references public.webhook_recepcion_mp(id),
  payment_id text not null unique check (payment_id ~ '^[1-9][0-9]{0,24}$'),
  seller_id bigint not null check (seller_id > 0),
  amount numeric(10,2) not null check (amount > 0),
  currency text not null check (currency = 'UYU'),
  approved_at timestamptz not null,
  original_created_at timestamptz not null,
  original_expires_at timestamptz not null,
  provider_live_mode boolean not null,
  credential_hash text not null,
  receipt_hash text not null,
  expected_snapshot text not null,
  transaction_id bigint not null default txid_current(),
  operator_role text not null default current_user check (operator_role = 'postgres'),
  recorded_at timestamptz not null default clock_timestamp(),
  check (original_created_at <= approved_at and approved_at <= original_expires_at)
);
alter table public.mp_test_recovery_proof owner to postgres;
alter table public.mp_test_recovery_proof enable row level security;
alter table public.mp_test_recovery_proof force row level security;
-- Explicitly override default Supabase grants, including service_role.
revoke all on public.mp_test_recovery_proof from public, anon, authenticated, service_role;

create function public.mp_test_recovery_immutable()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  raise exception 'recovery_proof_immutable';
end;
$$;
revoke all on function public.mp_test_recovery_immutable() from public, anon, authenticated, service_role;
create trigger mp_test_recovery_immutable before update or delete or truncate
on public.mp_test_recovery_proof for each statement execute function public.mp_test_recovery_immutable();

-- Restated canonical 20260410120000 body; ONLY expiry eligibility changes.
create or replace function public.consolidar_pago_pedido(
  p_intento_pago_id uuid
)
returns table (
  ok boolean,
  codigo_resultado text,
  pedido_id uuid,
  estado_final pedido_estado,
  intento_pago_consolidado_id uuid
)
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  -- intento
  v_intento_id uuid;
  v_pedido_id uuid;
  v_empresa_id uuid;
  v_intento_estado intento_pago_estado;

  -- pedido
  v_pedido_estado pedido_estado;
  v_pedido_empresa_id uuid;
  v_pedido_expira_en timestamptz;
  v_pedido_intento_pago_consolidado_id uuid;

  -- control general
  v_rows_updated bigint;
  v_falta_stock boolean;

  -- control sets / locking
  v_simple_count bigint;
  v_variante_count bigint;
  v_simple_locked_count bigint;
  v_variante_locked_count bigint;
begin
  select
    ip.id,
    ip.pedido_id,
    ip.empresa_id,
    ip.estado
  into
    v_intento_id,
    v_pedido_id,
    v_empresa_id,
    v_intento_estado
  from public.intento_pago ip
  where ip.id = p_intento_pago_id;

  if not found then
    return query
    select
      false::boolean,
      'intento_no_existe'::text,
      null::uuid,
      null::pedido_estado,
      null::uuid;
    return;
  end if;

  if v_intento_estado <> 'aprobado'::intento_pago_estado then
    return query
    select
      false::boolean,
      'intento_no_aprobado'::text,
      v_pedido_id,
      null::pedido_estado,
      null::uuid;
    return;
  end if;

  select
    p.estado,
    p.empresa_id,
    p.expira_en,
    p.intento_pago_consolidado_id
  into
    v_pedido_estado,
    v_pedido_empresa_id,
    v_pedido_expira_en,
    v_pedido_intento_pago_consolidado_id
  from public.pedido p
  where p.id = v_pedido_id
  for update;

  if not found then
    raise exception
      'integridad_inesperada: pedido % inexistente para intento_pago %',
      v_pedido_id,
      v_intento_id;
  end if;

  if v_pedido_empresa_id <> v_empresa_id then
    return query
    select
      false::boolean,
      'intento_pedido_inconsistente'::text,
      v_pedido_id,
      v_pedido_estado,
      null::uuid;
    return;
  end if;

  if v_pedido_intento_pago_consolidado_id is not null
     and v_pedido_estado <> 'pagado'::pedido_estado then
    raise exception
      'integridad_inesperada: pedido % tiene intento consolidado % pero estado=%',
      v_pedido_id,
      v_pedido_intento_pago_consolidado_id,
      v_pedido_estado;
  end if;

  if v_pedido_intento_pago_consolidado_id is not null then
    if v_pedido_intento_pago_consolidado_id = p_intento_pago_id then
      return query
      select
        true::boolean,
        'idempotente'::text,
        v_pedido_id,
        v_pedido_estado,
        v_pedido_intento_pago_consolidado_id;
      return;
    end if;

    return query
    select
      false::boolean,
      'pedido_ya_consolidado_por_otro_intento'::text,
      v_pedido_id,
      v_pedido_estado,
      v_pedido_intento_pago_consolidado_id;
    return;
  end if;

  if v_pedido_estado <> 'pendiente_pago'::pedido_estado then
    return query
    select
      false::boolean,
      'pedido_no_consolidable'::text,
      v_pedido_id,
      v_pedido_estado,
      null::uuid;
    return;
  end if;

  if v_pedido_expira_en is null then
    raise exception
      'integridad_inesperada: pedido % sin expira_en',
      v_pedido_id;
  end if;

  if now() > v_pedido_expira_en and not exists (
    select 1
    from public.mp_test_recovery_proof proof
    join public.pedido p on p.id = proof.pedido_id
    join public.intento_pago i on i.id = proof.intento_id
    join public.webhook_recepcion_mp r on r.id = proof.receipt_id
    join public.empresa_mercadopago c on c.empresa_id = proof.empresa_id
    where proof.transaction_id = txid_current()
      and proof.intento_id = p_intento_pago_id
      and proof.pedido_id = v_pedido_id and proof.empresa_id = v_empresa_id
      and p.empresa_id = proof.empresa_id and i.empresa_id = proof.empresa_id
      and i.pedido_id = p.id and i.external_id = proof.payment_id
      and i.canal_pago = 'mercadopago' and i.mp_user_id = proof.seller_id
      and r.empresa_id = proof.empresa_id and r.payment_id = proof.payment_id
      and r.verification_mode = 'signature' and r.estado = 'absorbido'
      and r.detalle = 'cuenta_no_coincide'
      and c.mp_user_id = proof.seller_id and c.live_mode = false and c.estado = 'activo'
      and md5((to_jsonb(c) || jsonb_build_object('_xmin',c.xmin::text))::text) = proof.credential_hash
      and md5((to_jsonb(r) || jsonb_build_object('_xmin',r.xmin::text))::text) = proof.receipt_hash
      and p.total = proof.amount and proof.currency = 'UYU'
      and p.creado_en = proof.original_created_at and p.expira_en = proof.original_expires_at
      and proof.approved_at between p.creado_en and p.expira_en
  ) then
    return query
    select
      false::boolean,
      'pedido_expirado'::text,
      v_pedido_id,
      v_pedido_estado,
      null::uuid;
    return;
  end if;

  if not exists (
    select 1
    from public.pedido_item pi
    where pi.pedido_id = v_pedido_id
  ) then
    raise exception
      'integridad_inesperada: pedido % no tiene items',
      v_pedido_id;
  end if;

  if exists (
    select 1
    from public.pedido_item pi
    where pi.pedido_id = v_pedido_id
      and pi.producto_id is null
  ) then
    raise exception
      'integridad_inesperada: pedido % tiene items sin producto_id',
      v_pedido_id;
  end if;

  if exists (
    select 1
    from public.pedido_item pi
    where pi.pedido_id = v_pedido_id
      and pi.cantidad <= 0
  ) then
    raise exception
      'integridad_inesperada: pedido % tiene items con cantidad <= 0',
      v_pedido_id;
  end if;

  create temporary table if not exists pg_temp.tmp_stock_simple_requerido (
    producto_id uuid primary key,
    cantidad_requerida integer not null
  ) on commit drop;

  truncate pg_temp.tmp_stock_simple_requerido;

  create temporary table if not exists pg_temp.tmp_stock_variante_requerido (
    producto_variante_id uuid primary key,
    producto_id uuid not null,
    cantidad_requerida integer not null
  ) on commit drop;

  truncate pg_temp.tmp_stock_variante_requerido;

  if exists (
    select 1
    from public.pedido_item pi
    join public.producto pr
      on pr.id = pi.producto_id
    left join public.producto_variante pv
      on pv.id = pi.variante_id
    where pi.pedido_id = v_pedido_id
      and pr.usa_variantes = true
      and (
        pi.variante_id is null
        or pv.id is null
        or pv.producto_id <> pi.producto_id
        or pv.empresa_id <> v_empresa_id
      )
  ) then
    raise exception
      'integridad_inesperada: pedido % tiene items con variante inválida o inconsistente',
      v_pedido_id;
  end if;

  if exists (
    select 1
    from public.pedido_item pi
    join public.producto pr
      on pr.id = pi.producto_id
    where pi.pedido_id = v_pedido_id
      and pr.usa_variantes = false
      and pi.variante_id is not null
  ) then
    raise exception
      'integridad_inesperada: pedido % tiene items simples con variante_id informado',
      v_pedido_id;
  end if;

  insert into pg_temp.tmp_stock_simple_requerido (
    producto_id,
    cantidad_requerida
  )
  select
    pi.producto_id,
    sum(pi.cantidad)::integer
  from public.pedido_item pi
  join public.producto pr
    on pr.id = pi.producto_id
  where pi.pedido_id = v_pedido_id
    and pr.usa_variantes = false
  group by pi.producto_id;

  insert into pg_temp.tmp_stock_variante_requerido (
    producto_variante_id,
    producto_id,
    cantidad_requerida
  )
  select
    pv.id as producto_variante_id,
    pv.producto_id,
    sum(pi.cantidad)::integer
  from public.pedido_item pi
  join public.producto pr
    on pr.id = pi.producto_id
  join public.producto_variante pv
    on pv.id = pi.variante_id
   and pv.producto_id = pi.producto_id
   and pv.empresa_id = v_empresa_id
  where pi.pedido_id = v_pedido_id
    and pr.usa_variantes = true
  group by pv.id, pv.producto_id;

  if not exists (select 1 from pg_temp.tmp_stock_simple_requerido)
     and not exists (select 1 from pg_temp.tmp_stock_variante_requerido) then
    raise exception
      'integridad_inesperada: pedido % no produjo fuentes válidas de stock',
      v_pedido_id;
  end if;

  select count(*)
  into v_simple_count
  from pg_temp.tmp_stock_simple_requerido;

  select count(*)
  into v_variante_count
  from pg_temp.tmp_stock_variante_requerido;

  select count(*)
  into v_simple_locked_count
  from (
    select p.id
    from public.producto p
    join pg_temp.tmp_stock_simple_requerido req
      on req.producto_id = p.id
    order by p.id
    for update
  ) s;

  if v_simple_locked_count <> v_simple_count then
    raise exception
      'integridad_inesperada: lock de producto en pedido % esperaba % filas y bloqueó %',
      v_pedido_id,
      v_simple_count,
      v_simple_locked_count;
  end if;

  select count(*)
  into v_variante_locked_count
  from (
    select pv.id
    from public.producto_variante pv
    join pg_temp.tmp_stock_variante_requerido req
      on req.producto_variante_id = pv.id
    order by pv.id
    for update
  ) s;

  if v_variante_locked_count <> v_variante_count then
    raise exception
      'integridad_inesperada: lock de producto_variante en pedido % esperaba % filas y bloqueó %',
      v_pedido_id,
      v_variante_count,
      v_variante_locked_count;
  end if;

  select
    (
      exists (
        select 1
        from public.producto p
        join pg_temp.tmp_stock_simple_requerido req
          on req.producto_id = p.id
        where p.stock < req.cantidad_requerida
      )
      or
      exists (
        select 1
        from public.producto_variante pv
        join pg_temp.tmp_stock_variante_requerido req
          on req.producto_variante_id = pv.id
        where pv.stock < req.cantidad_requerida
      )
    )
  into v_falta_stock;

  if v_falta_stock then
    update public.pedido p
    set
      estado = 'bloqueado'::pedido_estado,
      bloqueado_por_stock = true,
      intento_pago_consolidado_id = null
    where p.id = v_pedido_id;

    get diagnostics v_rows_updated = row_count;

    if v_rows_updated <> 1 then
      raise exception
        'integridad_inesperada: update bloqueo pedido % afectó % filas',
        v_pedido_id,
        v_rows_updated;
    end if;

    return query
    select
      false::boolean,
      'bloqueado_sin_stock'::text,
      v_pedido_id,
      'bloqueado'::pedido_estado,
      null::uuid;
    return;
  end if;

  update public.producto p
  set stock = p.stock - req.cantidad_requerida
  from pg_temp.tmp_stock_simple_requerido req
  where p.id = req.producto_id;

  get diagnostics v_rows_updated = row_count;

  if v_rows_updated <> v_simple_count then
    raise exception
      'integridad_inesperada: update stock simple en pedido % esperaba % filas y afectó %',
      v_pedido_id,
      v_simple_count,
      v_rows_updated;
  end if;

  if exists (
    select 1
    from public.producto p
    join pg_temp.tmp_stock_simple_requerido req
      on req.producto_id = p.id
    where p.stock < 0
  ) then
    raise exception
      'integridad_inesperada: stock simple negativo post-descuento en pedido %',
      v_pedido_id;
  end if;

  update public.producto_variante pv
  set stock = pv.stock - req.cantidad_requerida
  from pg_temp.tmp_stock_variante_requerido req
  where pv.id = req.producto_variante_id;

  get diagnostics v_rows_updated = row_count;

  if v_rows_updated <> v_variante_count then
    raise exception
      'integridad_inesperada: update stock variante en pedido % esperaba % filas y afectó %',
      v_pedido_id,
      v_variante_count,
      v_rows_updated;
  end if;

  if exists (
    select 1
    from public.producto_variante pv
    join pg_temp.tmp_stock_variante_requerido req
      on req.producto_variante_id = pv.id
    where pv.stock < 0
  ) then
    raise exception
      'integridad_inesperada: stock variante negativo post-descuento en pedido %',
      v_pedido_id;
  end if;

  update public.pedido p
  set
    estado = 'pagado'::pedido_estado,
    intento_pago_consolidado_id = p_intento_pago_id,
    bloqueado_por_stock = false
  where p.id = v_pedido_id;

  get diagnostics v_rows_updated = row_count;

  if v_rows_updated <> 1 then
    raise exception
      'integridad_inesperada: update pago pedido % afectó % filas',
      v_pedido_id,
      v_rows_updated;
  end if;

  return query
  select
    true::boolean,
    'consolidado'::text,
    v_pedido_id,
    'pagado'::pedido_estado,
    p_intento_pago_id;
  return;
end;
$$;


-- Invoker privilege check plus explicit revokes: no API escape hatch.
create function public.reconciliar_pago_test_local(
  p_empresa uuid, p_pedido uuid, p_intento uuid, p_receipt uuid,
  p_payment text, p_expected text, p_seller bigint, p_amount numeric,
  p_currency text, p_approved text, p_provider_mode boolean
) returns text language plpgsql security invoker
set search_path = pg_catalog, public, pg_temp as $$
declare
  c public.empresa_mercadopago%rowtype;
  r public.webhook_recepcion_mp%rowtype;
  i public.intento_pago%rowtype;
  p public.pedido%rowtype;
  proof public.mp_test_recovery_proof%rowtype;
  ch text; rh text; ih text; ph text;
  approval timestamptz;
  outcome record;
begin
  if current_user <> 'postgres' then raise exception 'recovery_denied'; end if;
  -- Same lock order as the normal RPC, then config/receipt snapshot locks.
  select * into i from public.intento_pago where id=p_intento for update;
  select * into p from public.pedido where id=p_pedido for update;
  select * into c from public.empresa_mercadopago where empresa_id=p_empresa for update;
  select * into r from public.webhook_recepcion_mp where id=p_receipt for update;
  select md5((to_jsonb(x) || jsonb_build_object('_xmin',x.xmin::text))::text) into ch from public.empresa_mercadopago x where x.empresa_id=p_empresa;
  select md5((to_jsonb(x) || jsonb_build_object('_xmin',x.xmin::text))::text) into rh from public.webhook_recepcion_mp x where x.id=p_receipt;
  select md5((to_jsonb(x) || jsonb_build_object('_xmin',x.xmin::text))::text) into ih from public.intento_pago x where x.id=p_intento;
  select md5((to_jsonb(x) || jsonb_build_object('_xmin',x.xmin::text))::text) into ph from public.pedido x where x.id=p_pedido;
  if p_expected is null or p_expected !~ '^[a-f0-9]{32}(:[a-f0-9]{32}){3}$'
     or c.empresa_id is distinct from p_empresa or c.estado is distinct from 'activo' or c.live_mode is distinct from false
     or c.mp_user_id is distinct from p_seller
     or i.empresa_id is distinct from p_empresa or i.pedido_id is distinct from p_pedido
     or i.canal_pago is distinct from 'mercadopago' or i.mp_user_id is distinct from p_seller
     or p.empresa_id is distinct from p_empresa
     or r.empresa_id is distinct from p_empresa or r.payment_id is distinct from p_payment
     or r.verification_mode is distinct from 'signature' or r.estado is distinct from 'absorbido'
     or r.detalle is distinct from 'cuenta_no_coincide'
     or p_payment is null or p_payment !~ '^[1-9][0-9]{0,24}$'
     or p_amount is null or p_amount <= 0 or p.total is distinct from p_amount
     or p_currency is distinct from 'UYU' or p_provider_mode is null
     or p_approved is null or p_approved !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$'
  then raise exception 'recovery_refused'; end if;
  approval := p_approved::timestamptz;
  if not isfinite(approval) or approval < p.creado_en or approval > p.expira_en then
    raise exception 'recovery_refused';
  end if;
  select * into proof from public.mp_test_recovery_proof where intento_id=p_intento;
  if found then
    if proof.empresa_id=p_empresa and proof.pedido_id=p_pedido and proof.receipt_id=p_receipt
       and proof.payment_id=p_payment and proof.seller_id=p_seller and proof.amount=p_amount
       and proof.currency=p_currency and proof.approved_at=approval
       and proof.provider_live_mode=p_provider_mode and proof.credential_hash=ch and proof.receipt_hash=rh
       and proof.expected_snapshot=p_expected
       and proof.original_created_at=p.creado_en and proof.original_expires_at=p.expira_en
       and p.estado='pagado' and p.intento_pago_consolidado_id=p_intento
       and i.estado='aprobado' and i.external_id=p_payment then
      return 'already_reconciled';
    end if;
    raise exception 'recovery_refused';
  end if;
  if p_expected is distinct from concat_ws(':',ch,rh,ih,ph)
     or i.estado is distinct from 'iniciado' or (i.external_id is not null and i.external_id<>p_payment)
     or p.estado is distinct from 'pendiente_pago' or p.intento_pago_consolidado_id is not null
  then raise exception 'recovery_state_changed'; end if;

  insert into public.mp_test_recovery_proof (
    empresa_id,pedido_id,intento_id,receipt_id,payment_id,seller_id,amount,currency,approved_at,
    original_created_at,original_expires_at,provider_live_mode,credential_hash,receipt_hash,expected_snapshot
  ) values (
    p_empresa,p_pedido,p_intento,p_receipt,p_payment,p_seller,p_amount,p_currency,approval,
    p.creado_en,p.expira_en,p_provider_mode,ch,rh,p_expected
  );
  update public.intento_pago set
    external_id=p_payment, notificado_en=clock_timestamp(),
    ultimo_evento_tipo='local_test_reconciliation',
    ultimo_evento_payload=jsonb_build_object('payment_id',p_payment,'receipt_id',p_receipt)
  where id=p_intento;
  select * into outcome from public.procesar_notificacion_intento_pago(p_intento,'aprobado');
  -- Normal RPC refusals may already have changed state: raise to roll back ALL effects.
  if outcome.ok is distinct from true or outcome.consolidacion_ok is distinct from true
     or outcome.pedido_estado_final is distinct from 'pagado'
     or outcome.intento_pago_consolidado_id is distinct from p_intento then
    raise exception 'recovery_not_consolidated';
  end if;
  return 'reconciled';
end;
$$;
revoke all on function public.reconciliar_pago_test_local(uuid,uuid,uuid,uuid,text,text,bigint,numeric,text,text,boolean)
from public, anon, authenticated, service_role;
commit;
