# Entrega privada FG — Supabase Cloud (proyecto FGHerramientas)

Procedimiento reproducible para inicializar la base **nueva** de FG en Supabase Cloud a partir
de la rama `feat/fg-supabase-chain` (HEAD `140c779`), crear la empresa FG, su dominio
`fg.tiendaro.com` y el administrador del dueño **sin** `bootstrap:instance` y **sin** tocar
Raeyz ni el stack local.

> Estado de este documento: **no se ejecutó contra Supabase Cloud**. La cadena completa y el seed
> se validaron en un PostgreSQL descartable aislado (§9). El entorno real será Supabase Cloud,
> donde `auth`/`storage`/roles/extensiones existen nativamente.

## 0. Datos del entorno y reglas

| Dato | Valor |
| --- | --- |
| Proyecto Supabase | FGHerramientas (org Jump, región Ohio, plan Free) |
| Migraciones aplicadas en remoto | ninguna (proyecto vacío) |
| Empresa FG | UUID `34f72f79-8a9c-44a9-aa4f-a881a354f3a2`, slug `fg`, nombre `FG \| La Casa de la Herramienta` |
| Dominio | `fg.tiendaro.com` (fila en `public.empresa_dominio`) |
| Administrador | perfil `public.usuario` `rol='admin'` + `empresa_id` FG (el usuario Auth lo crea el operador) |
| Pagos | desactivados: **no** se inserta fila en `public.empresa_mercadopago` |

Reglas de la entrega:

- El dueño es administrador **solo dentro de la aplicación FG**. **Nunca** se lo agrega como
  miembro de la organización Supabase (Jump) ni accede a infraestructura.
- Su email **no** se guarda en el repositorio: en los comandos se usa el placeholder
  `<EMAIL_DEL_DUENO>` y se pasa en tiempo de ejecución.
- **No** usar `pnpm bootstrap:instance`: `instance.config.json` sigue en slug `raeyz`.
- **No** modificar `supabase/config.toml` (stack local `ecommerce`, puerto 55476) ni
  `supabase/seed.sql` (vacío a propósito).

## 1. Prerrequisitos

- `supabase` CLI (2.x) autenticado en la org Jump, y `psql`.
- `<PROJECT_REF>` y `SUPABASE_DB_URL`: Dashboard → Project Settings → Database
  (conexión directa o session pooler). **No** usar la URL local.
- Variables de entorno de la app (solo nombres; valores en Vercel/entorno del operador):
  `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
  `APP_BASE_URL=https://fg.tiendaro.com`. Ninguna de ellas va al repo.

## 2. Paso 1 — Migraciones (cadena completa, 80 archivos, sin omitir ninguno)

```bash
supabase link --project-ref <PROJECT_REF>
supabase migration list        # remoto vacío
supabase db push --dry-run     # esperado: 80 migraciones pendientes, última 20261211120000
supabase db push
supabase migration list        # esperado: 80 versiones locales = 80 remotas
```

- `supabase db push` aplica `supabase/migrations/*.sql` en orden de nombre (timestamp). En un
  proyecto vacío no hace falta `--include-all`.
- No hay archivos que excluir: el set es exactamente los 80 `.sql` del directorio
  (lista completa en Apéndice A). Las decisiones sobre las dos últimas están en §8.
- Supabase Cloud provee nativamente lo que la cadena necesita: roles `anon`, `authenticated`,
  `service_role`, `postgres`; extensiones `pgcrypto`/`uuid-ossp` (schema `extensions`),
  `pg_stat_statements`, `pg_graphql` (`graphql`), `supabase_vault` (`vault`); schema `auth`
  (`auth.users`, `auth.uid()`, `auth.email()`); schema `storage` (`storage.buckets` con columna
  `public`, `storage.objects`); publication `supabase_realtime`.
- La cadena crea el bucket privado `producto-imagenes` y sus policies (migraciones 28, 29, 34, 61,
  70), y deja `storage.buckets.public = false`.

## 3. Paso 2 — Usuario Auth del dueño (por el operador)

El perfil `public.usuario` lo crea el trigger `on_auth_user_created`
(`public.handle_new_auth_user()`, migración 18 redefinido en 70) en estado inicial:
`rol='cliente'`, `empresa_id=NULL`, `onboarding=true`. **No** insertar el perfil a mano.

Opción A — Dashboard: Authentication → Users → Add user → email `<EMAIL_DEL_DUENO>`, marcar
"Auto Confirm User"; contraseña temporal entregada por canal privado (o invite).

Opción B — Admin API:

```bash
curl -sS -X POST "$NEXT_PUBLIC_SUPABASE_URL/auth/v1/admin/users" \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"<EMAIL_DEL_DUENO>","email_confirm":true,"user_metadata":{"name":"<NOMBRE>"}}'
```

## 4. Paso 3 — Seed FG

```bash
psql "$SUPABASE_DB_URL" -v owner_email="<EMAIL_DEL_DUENO>" -f scripts/fg-private-seed.sql
```

Idempotente y transaccional. Hace:

1. `public.empresa`: inserta/convérge la fila `34f72f79-8a9c-44a9-aa4f-a881a354f3a2` con
   `slug='fg'`, `nombre='FG | La Casa de la Herramienta'`.
2. `public.empresa_dominio`: `fg.tiendaro.com` → FG (`on conflict (hostname) do nothing`, y falla
   si el hostname pertenece a otra empresa).
3. Resuelve el usuario Auth por email normalizado y promueve **su** perfil (creado por el trigger)
   a `rol='admin'`, `empresa_id` FG, `onboarding=false`.
4. **No** inserta `empresa_mercadopago` (pagos desactivados).

Falla cerrado (aborta la transacción) si: falta `-v owner_email` o es inválido, no existe el
usuario Auth, no existe el perfil, el perfil ya está vinculado a otra empresa (`fg_seed_profile_conflict`),
o el slug/hostname están ocupados por otra empresa.

## 5. Paso 4 — Verificación post-seed (read-only)

El seed imprime estas consultas; se pueden repetir a mano (reemplazar `<EMAIL_DEL_DUENO>`):

```sql
-- 1) empresa: 1 fila, FG
select id, slug, nombre from public.empresa;

-- 2) dominio: 1 fila
select hostname, empresa_id from public.empresa_dominio;

-- 3) perfil del dueño: admin | FG | onboarding=false
select u.id, u.supabase_uid, u.correo, u.rol, u.empresa_id, u.onboarding
from public.usuario u join auth.users a on a.id = u.supabase_uid
where lower(btrim(a.email)) = lower(btrim('<EMAIL_DEL_DUENO>'));

-- 4) conteos esperados
select
  (select count(*) from public.empresa)                            as empresas,              -- 1
  (select count(*) from public.empresa_dominio)                    as dominios,              -- 1
  (select count(*) from public.usuario
     where empresa_id = '34f72f79-8a9c-44a9-aa4f-a881a354f3a2'
       and rol in ('admin','staff'))                               as fg_admins,             -- 1
  (select count(*) from public.usuario
     where empresa_id is not null
       and empresa_id <> '34f72f79-8a9c-44a9-aa4f-a881a354f3a2')   as perfiles_otras,        -- 0
  (select count(*) from public.empresa_mercadopago)                as pagos_configurados,    -- 0
  (select count(*) from public.empresa_marca)                      as marcas,                -- 0
  (select count(*) from public.membresia)                          as membresias;            -- 0

-- 5) bucket privado y policies de Storage
select id, public from storage.buckets where id = 'producto-imagenes';      -- producto-imagenes | false
select count(*) from pg_policies where schemaname='storage' and tablename='objects';  -- 3

-- 6) RLS habilitado en tablas clave (esperado: 0 filas)
select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
  and c.relname in ('empresa','empresa_dominio','usuario','producto','categoria',
                    'producto_variante','imagen_producto','pedido','pedido_item',
                    'intento_pago','empresa_mercadopago','webhook_recepcion_mp',
                    'checkout_pedido_idempotencia','empresa_marca');
```

Aislamiento y admin exclusivo de FG:

- El panel autoriza por `public.usuario` (`rol` admin/staff + `empresa_id`) y RLS deriva la empresa
  del perfil (`can_mutate_catalog_empresa(empresa_id)` compara `u.empresa_id`), así que un perfil
  FG no ve ni modifica datos de otra empresa. Acá Raeyz no existe: la base tiene una sola empresa.
- El dueño tiene exactamente **una** fila de perfil, `empresa_id` FG, `rol='admin'`, sin filas en
  otras empresas y sin filas en `membresia` (legado sin autoridad tras la migración 70).
- `authenticated` solo tiene `SELECT` sobre `empresa`/`usuario`; las escrituras de esos flujos
  pasan por el servidor con `service_role`.

## 6. Paso 5 — Supabase Auth (URLs y recuperación de contraseña)

- Authentication → URL Configuration:
  - Site URL: `https://fg.tiendaro.com`
  - Redirect URLs: `https://fg.tiendaro.com/auth/callback`
  - Cada host que sirva la tienda debe estar en `empresa_dominio` y en Redirect URLs.
- Recuperación de contraseña (el dueño nunca entra a Supabase):
  - **Preentrega — asistida por operador**: el operador genera el link de recovery o fija una
    contraseña temporal desde Dashboard/Admin API (service role) y se lo entrega por canal privado.
  - **Autoservicio futuro (opcional)**: configurar SMTP propio (p. ej. Resend/Brevo free) en
    Supabase Auth con los registros DNS en `tiendaro.com`; el flujo `/auth/recuperar` funcionará
    cuando ese SMTP exista. Límites del plan y verificación de dominio, a confirmar.
- **No** agregar al dueño a la organización Jump.

## 7. Paso 6 — Pagos desactivados (checkout falla cerrado)

- Sin fila en `empresa_mercadopago`, `POST /api/ecommerce/intento-pago` responde
  `409 pagos_no_configurados` (`src/lib/storePaymentCredentials.ts`: sin fila o `estado <> 'activo'`)
  y la UI muestra "Esta tienda todavía no puede cobrar online. Probá más tarde."
- El seed no crea la fila. No cargar credenciales hasta la ventana de pagos
  (`docs/operations/salida-mercadopago-por-comercio.md`).
- Verificación: `select count(*) from public.empresa_mercadopago where empresa_id='34f72f79-8a9c-44a9-aa4f-a881a354f3a2';` → `0`.

## 8. Modo preentrega: bloquear pedidos además de pagos (flag de servidor, sin SQL)

Decisión de JUMP: durante la carga de catálogo, FG no debe aceptar pedidos ni intentos de pago.
Eso se resuelve con un **flag de servidor exclusivo de FG** (`presentation.features.checkoutEnabled=false`
para FG, con override por variable de entorno), implementado en código en otro frente.

- **No** usar `REVOKE`/`GRANT` sobre RPCs para bloquear pedidos: no forma parte de este
  procedimiento, y los permisos actuales quedan como están (auditoría read-only en §9).
- Secuencia de verificación cuando el flag esté desplegado:
  1. `POST /api/ecommerce/pedido` con `Host: fg.tiendaro.com` → error controlado; confirmar
     `select count(*) from public.pedido where empresa_id = '34f72f79-8a9c-44a9-aa4f-a881a354f3a2';`
     sin incremento.
  2. `POST /api/ecommerce/intento-pago` con `Host: fg.tiendaro.com` → error controlado;
     `select count(*) from public.intento_pago where empresa_id = '34f72f79-8a9c-44a9-aa4f-a881a354f3a2';`
     sin incremento.
  3. Host Raeyz (o FG con el override por entorno habilitado) → comportamiento normal.
- Nada de SQL de permisos en este paso.

## 9. Validación ejecutada (PostgreSQL descartable)

Todo corre en un contenedor temporal `public.ecr.aws/supabase/postgres:15.8.1.085` con
`--network none`, `--tmpfs`, sin puertos ni montos de host y `--rm`; se elimina al terminar.
La imagen inicializa el plano de plataforma real (`auth.users`, `auth.uid()`, `storage.buckets`,
`storage.objects`, roles y extensiones), por lo que **no** hay stubs de `auth`/`storage`.

| Comando | Resultado |
| --- | --- |
| `node scripts/fg-private-chain-check.mjs` | 80/80 migraciones; RLS/ACL/trigger; seed 1ª y 2ª corrida (idempotencia); seed sin `owner_email` falla cerrado; contenedor eliminado; exit 0 |
| `node scripts/fg-private-chain-check.mjs --omit-test-reconciliation --skip-seed` | 79/79 migraciones; `mp_test_recovery_proof` y `reconciliar_pago_test_local` ausentes; `consolidar_pago_pedido` sin dependencia de la prueba; exit 0 |
| `node --test scripts/store-brand-db.test.mjs` | 5/5 pruebas ok (0 fallas) |
| Baseline local (solo lectura) | `empresa_marca` ausente, `pedido`=7, 79 migraciones aplicadas, última `20261210040000` → intacto |

Diferencia conocida del descartable frente a Cloud: la imagen local trae el schema `storage`
previo a Storage API, así que el harness agrega `storage.buckets.public/file_size_limit/allowed_mime_types`
como *shim* documentado (esas columnas existen nativamente en Supabase Cloud).

## 10. Decisiones documentadas

### `20261210040000_mp_test_late_reconciliation.sql` (se aplica)

- Qué toca: crea `public.mp_test_recovery_proof` (con trigger de inmutabilidad
  `mp_test_recovery_immutable`), la función `public.reconciliar_pago_test_local(...)` (exige
  `current_user = 'postgres'` y revoca EXECUTE de `public, anon, authenticated, service_role`) y
  **reemplaza** `public.consolidar_pago_pedido` para aceptar pedidos expirados solo con una fila de
  prueba en la misma transacción.
- Dependencias: ninguna migración posterior la referencia (es la 79 de 80; la 80 es
  `empresa_marca`). Probado en §9 con `--omit-test-reconciliation`: 79/79 aplican y
  `consolidar_pago_pedido` queda sin referencia a la tabla de prueba. En el repo la usan solo
  `scripts/mp-test-payment-recovery*.mjs` y `scripts/mercadopago-webhook-disposable-db.test.mjs`
  (tests locales).
- Decisión: **aplicarla** en FG (cadena completa, 80/80) porque
  1. el historial de migraciones es un conjunto ordenado: omitirla deja la versión 79 pendiente y
     el próximo `supabase db push` la vuelve a aplicar (o habría que `supabase migration repair` y
     divergir del repo);
  2. sin ella, la función de producción `consolidar_pago_pedido` quedaría con el cuerpo de
     `20260410120000`, distinto del cuerpo canónico revisado en la rama; una migración futura que
     la reemplace se escribió contra el cuerpo vigente;
  3. la superficie de riesgo está acotada: tabla con `RLS FORCE` y `revoke all` a
     `public, anon, authenticated, service_role`, función revocada para todos salvo el operador
     (`postgres`), trigger de inmutabilidad.
- Si en el futuro se decide no llevarla a una base productiva: hacerlo con `supabase migration repair`,
  no dejándola pendiente.

### `20261211120000_empresa_marca.sql` (se aplica)

- ¿Necesaria para FG? **No es requisito funcional**: `src/lib/storeBrand.ts` (`loadStoreBrand`)
  tolera ausencia de fila o error y devuelve `FG_BRAND_SEED` para el UUID de FG, así que el
  storefront ya tiene identidad y assets con la tabla vacía.
- Decisión: **aplicarla** igual porque es aditiva y sin efecto mientras no haya fila
  (tabla vacía, `RLS FORCE`, `service_role` solo `SELECT`), es la única vía de personalización de
  marca desde datos/panel (una fila siempre gana al seed de código), está cubierta por
  `scripts/store-brand-db.test.mjs` (verde) y omitirla desalinearía la base del repo (se
  re-aplicaría en el próximo `push`).

## Apéndice A — Cadena completa de migraciones (orden de aplicación)

1. `20251218031035_remote_schema.sql` — baseline de `public` (17 tablas), extensiones
   `pg_graphql`/`pg_stat_statements`/`pgcrypto`/`supabase_vault`/`uuid-ossp`, FKs a `auth.users`
   (`empresa.created_by`, `empresa.owner_auth`, `membresia.usuario_id`), `auth.uid()`/`auth.email()`
   en policies y funciones, trigger `usuario_set_uid`, publication `supabase_realtime`,
   `REVOKE USAGE ... FROM PUBLIC` + `GRANT USAGE/SELECT` a `authenticated`/`anon`.
2. `20251218031500_create_producto.sql`
3. `20251218032000_producto_estado_autodraft.sql`
4. `20251228015714_contrato_producto.sql`
5. `20251228021537_producto_add_updated_at.sql`
6. `20251228180631_categoria_contract.sql` (`gen_random_uuid()` = pgcrypto)
7. `20251229072838_usuario-contrato-tenancy-roles.sql`
8. `20251229080556_rls_core_minimo_por_empresa.sql` — policies con `auth.uid()`, grants a `authenticated`
9. `20251231074313_usuario_empresa_id_not_null.sql`
10. `20251231074614_rls_minimo_tenant_safe.sql` — policies con `auth.uid()`
11. `20260104174931_db_categoria_contract_dedup_fk_and_unique.sql`
12. `20260104180515_producto_categoria_bridge.sql`
13. `20260104182803_producto_categoria_table.sql`
14. `20260105054218_sync_producto_categoria_compat.sql`
15. `20260105224857_fix_usuario_onboarding_empresa.sql`
16. `20260105230104_add_usuario_updated_at.sql` — policies con `auth.uid()`
17. `20260105231116_usuario_add_updated_at.sql`
18. `20260105232141_auth_trigger_new_user_usuario.sql` — **trigger en `auth.users`**
    (`on_auth_user_created` → `public.handle_new_auth_user()`)
19. `20260110111705_a3_producto_categoria_bridge.sql` — policies con `auth.uid()`
20. `20260110140913_20260110_b11_producto_variante.sql` — `auth.uid()`, grants EXECUTE
21. `20260111022753_20260110_b11_producto_stock_resumen_view.sql`
22. `20260112022627_add_producto_usa_variantes.sql`
23. `20260112041745_b1_4_cierre_rls_variantes.sql` — `auth.uid()`, grants
24. `20260112043501_fix_grants_rls_producto_categoria.sql` — `auth.uid()`, grants
25. `20260112045756_fix_producto_categoria_timestamps.sql`
26. `20260113153012_b1_5_imagen_producto_path_orden_principal.sql`
27. `20260113175012_b1_5_ip_manage_member.sql` — `auth.uid()`
28. `20260114011624_b1_5_storage_producto_imagenes.sql` — **`storage.buckets`** (bucket privado
    `producto-imagenes`) + policies en **`storage.objects`**
29. `20260114032500_b1_5_storage_producto_imagenes_select_policy.sql` — `storage.buckets`/`storage.objects`
30. `20260120063533_b1_producto_variante_rls_manage.sql` — `auth.uid()`
31. `20260120191634_b1_producto_stock_resumen_usa_variantes_flag.sql`
32. `20260214053100_b2_imagen_producto_soft_delete_principal_activa.sql`
33. `20260214162100_b2_imagen_producto_select_policy_auth.sql`
34. `20260214173000_b2_storage_producto_imagenes_ruta_policies_v2.sql` — `storage.objects`
35. `20260216031500_b2_fix_ip_upd_owner_soft_delete.sql`
36. `20260216080000_b2_imagen_producto_admin_manage_policy.sql` — `auth.uid()`
37. `20260216090000_b2_imagen_producto_rls_update.sql` (vacío)
38. `20260216090001_b2_imagen_producto_update_policy_soft_delete.sql`
39. `20260216090600_b1_producto_update_estado_policy.sql` — `auth.uid()`
40. `20260216093000_b2_ip_update_using_only.sql`
41. `20260218015610_z_drift_from_editor.sql`
42. `20260222072250_fix_producto_auto_draft_on_update.sql`
43. `20260227071122_b3_core_pedidos.sql` — crea schema `supabase_migrations` si no existe
44. `20260306060702_b3_core_pedidos_patch.sql`
45. `20260306104035_b3_create_intento_pago.sql`
46. `20260308113226_b3_add_intento_pago_consolidado_id_to_pedido.sql`
47. `20260308113905_b3_add_fk_pedido_intento_pago_consolidado.sql`
48. `20260308114205_b3_add_chk_pedido_pagado_requires_intento_consolidado.sql`
49. `20260308134306_b3_create_rpc_consolidar_pago_pedido.sql`
50. `20260311070354_crear_rpc_crear_pedido_con_items.sql`
51. `20260311080112_fix_pedido_total_default.sql`
52. `20260312185924_create_rpc_crear_intento_pago.sql`
53. `20260312214942_procesar_notificacion_intento_pago_v1.sql`
54. `20260313144308_add_mp_v1_bridge_fields_to_intento_pago.sql`
55. `20260331120000_crear_rpc_crear_pedido_con_items_variante_id.sql`
56. `20260410120000_mp_phase1_fix_consolidation_semantics.sql`
57. `20260411173000_mp_phase4a_reuse_active_intento_pago.sql`
58. `20260416190000_mp_webhook_receipt_hardening.sql` — tabla `webhook_recepcion_mp` con RLS
59. `20260726000000_p0_lockdown_usuario_direct_writes.sql` — revoke writes a `authenticated`
60. `20260731160000_restrict_payment_rpc_execute.sql` — grants EXECUTE a `service_role`
61. `20260801120000_security_tenancy_hardening.sql` — `auth.uid()`, policies `storage.objects`,
    revokes/grants a `anon`/`authenticated`/`service_role`
62. `20260802120000_transactional_surface_hardening.sql` — revoke a `authenticated`
63. `20260803120000_checkout_idempotency_contract.sql` — `crear_pedido_con_items_idempotente`
    (EXECUTE solo `service_role`)
64. `20260901130000_order_operations_v0.sql`
65. `20260902120000_multi_tenant_gate_1_catalog_stock_isolation.sql` — `auth.uid()`
66. `20260903120000_multi_tenant_gate_2_empresa_dominio.sql` — `empresa_dominio`;
    `service_role` SELECT+INSERT
67. `20260903130000_checkout_idempotency_service_role_select.sql`
68. `20260913120000_empresa_canonical_select.sql` — `auth.uid()`
69. `20260914120000_drop_legacy_imagen_producto_policy.sql`
70. `20260914165851_panel_identity_catalog_isolation.sql` — `auth.users` (FK
    `usuario_supabase_uid_auth_fkey`, trigger, `handle_new_auth_user`), `storage.buckets`/`storage.objects`
    (bucket privado + 3 policies), `storage.objects` RLS, cierre de policies de catálogo/identidad
71. `20260928190000_catalog_delete_pending_order_guard.sql`
72. `20260928210000_variant_mode_pending_order_guard.sql`
73. `20260929120000_pasar_producto_a_variantes.sql`
74. `20260929130000_autodraft_ignores_stock.sql`
75. `20260930120000_backfill_missing_usuario_profiles.sql` — lee `auth.users`
76. `20261029120000_checkout_order_availability_guard.sql`
77. `20261103120000_mercadopago_per_store_credentials.sql` — `empresa_mercadopago` (RLS FORCE,
    `service_role` solo SELECT)
78. `20261110120000_mp_webhook_receipt_store_isolation.sql`
79. `20261210040000_mp_test_late_reconciliation.sql` — ver §10
80. `20261211120000_empresa_marca.sql` — ver §10

## Apéndice B — Controles mínimos de permisos al final de la cadena

Verificado con consultas read-only en el descartable (`scripts/fg-private-chain-check.mjs`):

- **RLS**: habilitado en todas las tablas transaccionales y de catálogo (`empresa`,
  `empresa_dominio`, `usuario`, `producto`, `categoria`, `producto_variante`, `imagen_producto`,
  `producto_categoria`, `pedido`, `pedido_item`, `intento_pago`, `empresa_mercadopago`,
  `webhook_recepcion_mp`, `checkout_pedido_idempotencia`, `empresa_marca`). Además con `FORCE`
  (aplica incluso al dueño de la tabla): `categoria`, `empresa_dominio`, `empresa_marca`,
  `empresa_mercadopago`, `mp_test_recovery_proof`, `producto`, `producto_variante`, `usuario`.
- **Roles/grants**: `authenticated` solo `SELECT` en `empresa` y `usuario`; `SELECT/INSERT/UPDATE/DELETE`
  en catálogo (`producto`, `categoria`, `producto_categoria`, `producto_variante`, `imagen_producto`)
  y `SELECT` en `producto_stock_resumen`; sin escrituras en `pedido`/`pedido_item`/`intento_pago`/
  `membresia`/`historial_stock`. `anon` no lee ninguna fila de `public` (RLS sin policy aplicable) y
  no ejecuta ninguna función de negocio; conserva EXECUTE (privilegio por defecto de PUBLIC) solo
  en 9 funciones de trigger/mantenimiento no invocables fuera de un trigger (`handle_new_user`,
  `*_assert_empresa_match`, `producto_auto_draft_on_update`, `set_updated_at`,
  `set_*_actualizado_en`, `sync_producto_categoria_compat`). `service_role`: solo `SELECT` en `empresa_marca`,
  `empresa_mercadopago`, `checkout_pedido_idempotencia`; `SELECT+INSERT` en `empresa_dominio`;
  `SELECT` en `usuario`/`empresa`/`producto_stock_resumen`.
- **Privilegios por defecto de Supabase**: la plataforma otorga `ALL` por defecto en tablas nuevas
  de `public` a `anon`/`authenticated`/`service_role`; por eso las tablas legadas
  (`carrito`, `comprobante_pago`, `direccion_usuario`, `envio`, `event_log`, `favorito`,
  `log_actividad`, `notificacion`, `webhook_recepcion_mp`) conservan grants de tabla. Su acceso
  efectivo queda bloqueado por RLS (`anon` lee 0 filas, verificado) y no se tocó nada al respecto.
- **Funciones**: `security definer` en `consolidar_pago_pedido`, `crear_intento_pago`,
  `crear_pedido_con_items`, `crear_pedido_con_items_idempotente`,
  `procesar_notificacion_intento_pago`, `handle_new_auth_user`, `ensure_personal_org`,
  `pasar_producto_a_variantes`, `soft_delete_imagen_producto`, `transicionar_pedido_operacional`,
  entre otras. EXECUTE: `service_role` en las RPC de checkout/consolidación/webhook;
  `authenticated` en `can_mutate_catalog_empresa/producto`, `soft_delete_imagen_producto`,
  `owns_carrito`/`owns_pedido`; `anon` en ninguna función de negocio.
- **Policies de catálogo** (post Gate 3): 20 policies `*_gate3_catalog_roles` solo para
  `authenticated`, 4 por tabla (`producto`, `categoria`, `producto_categoria`, `producto_variante`,
  `imagen_producto`), autorizando por `can_mutate_catalog_empresa(empresa_id)` y
  `can_mutate_catalog_producto(producto_id)` (rol `admin`/`staff` + `empresa_id` del perfil).

Este documento no recomienda ni aplica cambios de permisos SQL: la auditoría de grants/RLS es
solo de verificación.
