-- Disposable PostgreSQL only. Referenced production column names/types and unique constraints.
create role anon;
create role authenticated;
create role service_role;
create type public.pedido_estado as enum ('pendiente_pago','pagado','bloqueado','en_preparacion','enviado','entregado','cancelado');
create type public.intento_pago_estado as enum ('iniciado','aprobado','rechazado','expirado','cancelado');
create type public.canal_pago_tipo as enum ('mercadopago','transferencia','efectivo');
create table public.empresa (id uuid primary key);
create table public.producto (
 id uuid primary key, empresa_id uuid not null references empresa, usa_variantes boolean not null,
 stock integer not null check (stock >= 0)
);
create table public.producto_variante (
 id uuid primary key, producto_id uuid not null references producto,
 empresa_id uuid not null references empresa, stock integer not null check (stock >= 0)
);
create table public.pedido (
 id uuid primary key, empresa_id uuid not null references empresa,
 estado pedido_estado not null default 'pendiente_pago', total numeric(10,2) not null,
 creado_en timestamptz not null, actualizado_en timestamptz not null default now(),
 expira_en timestamptz not null, bloqueado_por_stock boolean not null default false,
 intento_pago_consolidado_id uuid,
 check (estado <> 'pagado' or intento_pago_consolidado_id is not null),
 check (not bloqueado_por_stock or estado = 'bloqueado')
);
create table public.intento_pago (
 id uuid primary key, pedido_id uuid not null references pedido,
 empresa_id uuid not null references empresa, estado intento_pago_estado not null default 'iniciado',
 canal_pago canal_pago_tipo not null default 'mercadopago', external_id text,
 creado_en timestamptz not null default now(), actualizado_en timestamptz not null default now(),
 preference_id text, notificado_en timestamptz, ultimo_evento_tipo text, ultimo_evento_payload jsonb
);
alter table public.pedido add foreign key (intento_pago_consolidado_id) references intento_pago;
create unique index ux_intento_pago_external on intento_pago(canal_pago,external_id) where external_id is not null;
create unique index ux_intento_pago_aprobado_por_pedido on intento_pago(pedido_id) where estado='aprobado';
create table public.pedido_item (
 id uuid primary key default gen_random_uuid(), pedido_id uuid not null references pedido,
 empresa_id uuid not null references empresa, producto_id uuid references producto,
 variante_id uuid references producto_variante, nombre_producto text not null default 'fixture',
 talle text, precio_unitario numeric(10,2) not null default 34,
 cantidad integer not null check (cantidad > 0),
 subtotal numeric(10,2) generated always as (round(precio_unitario*cantidad,2)) stored
);
-- Create real receipt/credential relations with their production migrations after this fixture.
insert into empresa values ('10000000-0000-4000-8000-000000000001'),('10000000-0000-4000-8000-000000000002');
insert into producto values ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',false,34),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002',false,34);
insert into pedido(id,empresa_id,total,creado_en,expira_en) values
 ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',34,'2020-01-01T00:00:00.000001Z','2020-01-01T01:00:00.011360Z');
insert into intento_pago(id,pedido_id,empresa_id) values
 ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001');
insert into pedido_item(pedido_id,empresa_id,producto_id,cantidad) values
 ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',1);
