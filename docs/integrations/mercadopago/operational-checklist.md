# Mercado Pago — operational checklist

## 1. Configuración mínima requerida

### API `intento-pago`

Variables necesarias en `src/pages/api/ecommerce/intento-pago.ts`:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `APP_BASE_URL`
- `MP_CREDENTIALS_PRIVATE_KEY_V<key_version>` (solo en Vercel Production; descifra el token de la tienda)

Par opcional para la base pública de `notification_url` en `intento-pago`:

- `MP_WEBHOOK_BASE_URL`: origen `https://` estricto (sin credenciales, puerto distinto de 443, path, query ni hash; sin IPs ni `localhost`/`*.localhost`)
- `MP_WEBHOOK_ALLOWED_HOSTS`: hostnames desnudos separados por comas; el host de la base debe coincidir exactamente (sin wildcards ni sufijos) y cualquier entrada inválida invalida toda la lista

Si `MP_WEBHOOK_BASE_URL` no está definido, se usa `APP_BASE_URL` normalizado sin cambios y la allowlist se ignora. Si está definido vacío, con espacios o inválido (o falta/es inválida la allowlist), responde `500 server_misconfigured` antes de crear intento o preference. Solo afecta `notification_url` de preferences nuevas; las rutas por tienda/legacy y la validación de firmas no cambian.

El token de Mercado Pago ya no es una variable global: sale de la fila de la tienda en `public.empresa_mercadopago`. Una tienda sin fila activa responde `409 pagos_no_configurados`; si la fila no se puede leer o descifrar, `503 pagos_no_disponibles`.

### Webhook

Rutas:

- por tienda: `src/pages/api/webhooks/mercadopago/[webhookKey].ts` → `POST /api/webhooks/mercadopago/<webhook_key>`
- legacy: `src/pages/api/webhooks/mercadopago/index.ts` → `POST /api/webhooks/mercadopago` (preferences creadas antes de la ruta por tienda y sus notificaciones tardías)

Variables necesarias en ambas:

- `NEXT_PUBLIC_SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `MP_CREDENTIALS_PRIVATE_KEY_V<key_version>`

Solo la ruta legacy:

- `MP_LEGACY_WEBHOOK_EMPRESA_ID` (id de la empresa Raeyz, no es un secreto): la tienda cuya fila verifica y consulta pagos en esa ruta

El secret y el token de cada tienda salen de su fila en `public.empresa_mercadopago`. `MERCADOPAGO_ACCESS_TOKEN` y `MERCADOPAGO_WEBHOOK_SECRET` ya no los lee ninguna ruta; se conservan en Vercel solo como rollback hasta el sunset de la ruta legacy (30 días sin tráfico en ella).

### Flags opcionales de desarrollo

- `MP_WEBHOOK_DEV_MODE=1` y `MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK=1`: solo ruta legacy, y nunca con `NODE_ENV=production`
- `MP_WEBHOOK_MAX_SIGNATURE_AGE_SECONDS` (default `300`)

## 2. Checklist de wiring funcional

Antes de probar, verificar:

- `APP_BASE_URL` apunta al host público correcto (y sigue siendo obligatorio)
- si se usa el par opcional, `MP_WEBHOOK_BASE_URL` es un origen `https://` estricto con host exacto en `MP_WEBHOOK_ALLOWED_HOSTS`; si no, la base de `notification_url` es `APP_BASE_URL` normalizado
- la `notification_url` generada termina en `/api/webhooks/mercadopago/<webhook_key>` (la de la tienda que cobra)
- la tienda tiene fila `activo` en `public.empresa_mercadopago` (`pnpm mp:credentials set`; imprime una sola vez el `Webhook path`)
- la aplicación de Mercado Pago de cada tienda tiene configurada la URL de su `webhook_key` y el mismo secret que se cargó con `set`
- `MP_LEGACY_WEBHOOK_EMPRESA_ID` está definido en Production
- las migraciones de `intento_pago`, hardening del webhook y fases MP están aplicadas
- existe reachability pública real del endpoint webhook

## 3. Checklist de flujo sano

Para considerar sano el circuito mínimo:

- el usuario autenticado puede crear pedido
- `POST /api/ecommerce/intento-pago` responde `201`
- se guarda `preference_id` en `intento_pago`
- el browser recibe `init_point`
- Mercado Pago llama al webhook con evento `payment`
- el webhook valida firma o entra en un modo permitido de desarrollo
- se registra recepción en `webhook_recepcion_mp`
- `intento_pago.external_id` queda persistido
- `procesar_notificacion_intento_pago(...)` devuelve éxito semántico
- si el pago fue `approved`, el `pedido` queda en `pagado` con `intento_pago_consolidado_id`

## 4. Qué mirar en base de datos

### Tabla `intento_pago`

Campos clave:

- `id`
- `pedido_id`
- `estado`
- `canal_pago`
- `external_id`
- `preference_id`
- `notificado_en`
- `ultimo_evento_tipo`
- `ultimo_evento_payload`

Validaciones prácticas:

- `external_id` debe reflejar el `payment.id` de Mercado Pago
- `preference_id` debe existir después de crear la preference
- `ultimo_evento_payload` debe reflejar el snapshot confirmado del payment lookup

### Tabla `pedido`

Validar:

- `estado`
- `intento_pago_consolidado_id`
- vigencia de `expira_en`

La combinación más fuerte de éxito real es:

- `pedido.estado = pagado`
- `pedido.intento_pago_consolidado_id = intento_pago.id`

### Tabla `webhook_recepcion_mp`

Mirar:

- `x_request_id`
- `provider_event_id`
- `payment_id`
- `verification_mode`
- `estado`
- `detalle`
- `trace_id`
- `empresa_id` (la tienda dueña de la ruta que recibió la entrega)
- `procesado_en`

## 5. Checklist de validación manual

### Prueba de apertura del checkout

- iniciar sesión con usuario real de prueba
- generar pedido vigente
- ejecutar compra desde colección
- confirmar redirección a Mercado Pago
- confirmar que aparece `preference_id` en DB

### Prueba de webhook

- completar pago en sandbox o entorno controlado
- verificar llegada de `POST /api/webhooks/mercadopago/<webhook_key>`
- verificar logs: `incoming`, `signature`, `payment_lookup`, `rpc`, `payment processed`
- validar registro en `webhook_recepcion_mp`
- validar transición final de `intento_pago` y `pedido`

### Prueba de idempotencia

- reenviar el mismo evento o repetir entrega ya `procesado`
- confirmar absorción por `duplicate_delivery`
- confirmar ausencia de doble consolidación

### Prueba de reintento

- provocar un fallo reintentable (por ejemplo, `502 payment_lookup_failed` con un token inválido en un entorno controlado) y corregirlo
- reenviar la misma entrega (mismo `x-request-id`)
- confirmar que NO responde `duplicate_delivery`, que se reprocesa y que la misma fila de `webhook_recepcion_mp` pasa de `error` a `procesado` sin crear otra

## 6. Señales de salud operativa

Buenas señales:

- `reason: payment_processed`
- `rpc.codigo_resultado = intento_aprobado_y_consolidado`
- `verification_mode = signature`
- `webhook_recepcion_mp.estado = procesado`

Señales de alerta:

- `invalid_webhook_signature`
- `payment_lookup_failed` (`502`; repetido para un mismo `paymentId` indica un pago que el token de la tienda no puede leer, y deja la recepción en `error`)
- `webhook_recepcion_mp.estado = error` sin reintento posterior
- `intento_de_otra_tienda`
- `cuenta_no_coincide`
- `credentials_unavailable` / `store_lookup_failed` (`503`)
- `payment_approved_not_consolidated`
- `rpc_semantic_failure`

### Excepción conocida

En producción puede aparecer un `401 invalid_signature` asociado a una notificación legacy `?id=...&topic=payment`. Si al mismo tiempo existe un registro `procesado` en `webhook_recepcion_mp`, `payment processed` en logs y el `pedido` queda `pagado`, tratarlo como **ruido residual no bloqueante**, no como caída del circuito principal.

## 7. Regla operativa clave

Si el retorno del checkout dice success pero el `pedido` sigue `pendiente_pago`, NO vendas humo. El estado canónico sigue siendo el del backend y hay que revisar webhook, correlación y consolidación.
