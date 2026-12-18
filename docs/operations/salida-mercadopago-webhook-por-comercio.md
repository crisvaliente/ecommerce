# Salida a producción: webhook de Mercado Pago por comercio (G6-3)

**Checkpoint 2026-12-15 — borrador bloqueado, no ejecutar.** La cadena de publicación depende del tracker draft #58 y no habilita merges a `master` ni producción. El esquema original de dos ventanas descrito aquí y en `salida-mercadopago-por-comercio.md` es histórico; debe conciliarse antes de una salida coordinada explícitamente autorizada.

La compra TEST nueva de FG quedó validada: pedido pagado por 34 UYU, intento aprobado/consolidado, recibo procesado con firma, stock 33→32 y retorno correcto, sin recuperación manual. La evidencia está en `odd/tasks/fg-mercadopago-test-runbook.md`. **Sigue bloqueando la salida** la aceptación sandbox restante de Gate 6 (dos vendedores, aislamiento, rechazos/pendientes, duplicados y legacy), además de los gates productivos. No repetir la compra aprobada ni las pruebas ya validadas para publicar esta documentación.

**Regla central:** el merge a `master` despliega `raeyz.com`. Desde ese momento las preferencias nuevas llevan como `notification_url` la ruta por comercio, y la ruta vieja (`/api/webhooks/mercadopago`) solo atiende la empresa nombrada en `MP_LEGACY_WEBHOOK_EMPRESA_ID`. Sin esa variable la ruta vieja responde `503 legacy_store_not_configured` y los avisos de pagos ya creados quedan sin procesar.

Cada paso necesita el OK explícito del dueño del proyecto. Si un chequeo falla, **se detiene** y se vuelve al rollback de ese paso.

Datos fijos: proyecto Supabase `tdzlbwjcpdwlidniyhdd`; proyecto Vercel `ecommerce-5vlw` (equipo `crisvalientes-projects`); migración `20261110120000_mp_webhook_receipt_store_isolation`; variable `MP_LEGACY_WEBHOOK_EMPRESA_ID`.

## Paso 0 — Condiciones previas (solo lectura)

1. La prueba FG está registrada; completar solo la aceptación sandbox pendiente de Gate 6 y obtener autorización productiva separada. Ver el checkpoint actual del documento del gate; no confundir ese éxito con la matriz completa.
2. Confirmar el estado real de G6-1/G6-2, migraciones y credenciales sin asumir una salida previa: **77** y `20261103120000` son la línea base histórica esperada, no evidencia actual. El aprovisionamiento linked de la primera guía está bloqueado. Exigir un procedimiento soportado, la fila productiva correcta de Raeyz y comprobación de descifrado antes del deploy; no basta el estado del panel.
3. Proyecto activo: `supabase projects list` (desde fuera del repositorio) muestra `Raeyz … ACTIVE_HEALTHY`.
4. `0` pedidos `pendiente_pago` vigentes: son los pagos cuya notificación depende de la ruta de la preferencia con que se crearon.
5. Los PR de la pila G6-3 están mergeados en la rama de integración, con el PR de release a `master` en verde y sin cambios desde la última verificación.

## Paso 1 — Backup y restauración verificada

Obligatorio: la migración reemplaza índices únicos de `webhook_recepcion_mp`.

- Backup completo según `respaldo-y-continuidad.md`, punto 1, en `~/backups/raeyz/AAAA-MM-DD-pre-g63/`, **incluido** `managed-schema-objects.sql`.
- Restauración verificada de un respaldo **nuevo** según el punto 2 en un stack local aislado, **y** la migración `20261110120000` aplica sobre la base restaurada. No retomar la búsqueda del respaldo histórico de FG.
- Revisar el conjunto exacto de migraciones antes de una futura salida. Publicar el código de recuperación TEST y `20261210040000` no autoriza aplicar esa migración en producción ni ejecutar recuperación privilegiada.

**Si falla:** no se sigue. Nada cambió en producción.

## Paso 2 — Migración de aislamiento de recibos

Desde un worktree limpio de `master` (sin `.env.local`):

1. `supabase db push --linked --project-ref tdzlbwjcpdwlidniyhdd --dry-run`: tiene que listar **solo** `20261110120000_mp_webhook_receipt_store_isolation.sql`. Si lista otra cosa, detenerse.
2. `supabase db push --linked --project-ref tdzlbwjcpdwlidniyhdd`. La migración corre en una transacción: crea los cuatro índices nuevos y recién después elimina los dos globales.
3. Verificación posterior (solo lectura, dentro de `begin transaction read only … rollback`):
   - registro de migraciones en **78**, la última `20261110120000`;
   - existen `ux_mp_webhook_recepcion_x_request_id_empresa`, `ux_mp_webhook_recepcion_provider_event_id_empresa`, `ux_mp_webhook_recepcion_x_request_id_legacy` y `ux_mp_webhook_recepcion_provider_event_id_legacy`; ya no existen `ux_mp_webhook_recepcion_x_request_id` ni `ux_mp_webhook_recepcion_provider_event_id`;
   - conteos de `pedido`, `intento_pago` y `webhook_recepcion_mp` iguales al backup.

**Efecto en la tienda:** ninguno. El código desplegado (G6-2) clasifica duplicados por el prefijo del nombre del índice, que se conserva.

**Rollback:** no hace falta mientras el código no use la ruta por comercio. Si se necesita, seguir el procedimiento de "Safe receipt rollback" de `README.md`: buscar duplicados globales, negarse si existen, y recrear los dos índices globales antes de eliminar los cuatro nuevos, en una transacción.

## Paso 3 — Variable de la ruta vieja

1. Obtener el id de la empresa de Raeyz (solo lectura): `select empresa_id from public.empresa_dominio where hostname = 'raeyz.com';`.
2. `vercel env add MP_LEGACY_WEBHOOK_EMPRESA_ID production --scope crisvalientes-projects` con ese id (no es secreto). Solo el entorno **Production**.
3. Verificar que existe y tiene un uuid válido. **No redeplegar todavía.**

**Efecto en la tienda:** ninguno; el código actual no la lee.

**Rollback:** borrar la variable en Vercel.

## Paso 4 — Merge del PR de release (G6-3)

1. Merge con *merge commit*, atado a la punta verificada del PR (`--match-head-commit`).
2. Esperar el deploy de producción (Ready, alias `raeyz.com`).
3. Smoke sin login sobre la URL del deploy: `POST /api/webhooks/mercadopago/<clave malformada>` → `404`; `POST /api/webhooks/mercadopago` sin firma → `401` (si responde `503 legacy_store_not_configured`, falta la variable del paso 3).
4. Prueba de punta a punta, **con OK aparte**: un pago real de importe mínimo en `raeyz.com`. Verificar que el pedido pasa a pagado, que el intento queda con el `mp_user_id` de Raeyz y que `webhook_recepcion_mp` tiene un recibo con `empresa_id` de Raeyz en estado `procesado`.
5. En la aplicación de Mercado Pago de Raeyz, configurar la URL de notificaciones de la ruta por comercio y la misma clave secreta ya cargada. La ruta vieja sigue vigente para las preferencias anteriores.

**Si el smoke falla:** Vercel → Deployments → *Instant Rollback* al deploy de G6-2. Antes, listar los intentos creados desde el deploy: sus avisos apuntan a la ruta por comercio, que el deploy anterior no tiene, y hay que conciliarlos a mano con el panel de Mercado Pago. La migración del paso 2 puede quedar aplicada.

## Paso 5 — FG Herramientas

Solo después del rollout autorizado y con su dominio definitivo: usar el aprovisionamiento productivo soportado que falta definir, custodiar una llave productiva separada, remediar la exposición previa de credenciales/ruta y configurar en **su** aplicación la URL `…/api/webhooks/mercadopago/<clave>` con la firma correspondiente. Una futura prueba productiva requiere OK aparte; no reutilizar credenciales TEST ni repetir cobros como parte de esta publicación. FG no abre al público antes.

## Después de la salida

- Retiro de la ruta vieja (D6-b): 30 días sin tráfico en ella, luego borrar `MERCADOPAGO_ACCESS_TOKEN` y `MERCADOPAGO_WEBHOOK_SECRET` de Vercel, y después quitar la ruta en un commit aparte.
- Actualizar `lanzamiento-raeyz.md` y el documento del gate con lo hecho.
