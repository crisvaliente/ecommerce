# Mercado Pago — troubleshooting

## 1. `mercadopago_preference_error` al abrir checkout

### Síntoma

`POST /api/ecommerce/intento-pago` devuelve `502`.

### Qué significa

El intento interno pudo haberse creado o reutilizado, pero falló la creación de la preference en Mercado Pago o vino una respuesta inválida.

### Revisar

- que la tienda tenga credenciales propias cargadas y activas en `public.empresa_mercadopago` (`pnpm mp:credentials set`); el token ya no sale de una variable global
- `APP_BASE_URL`
- logs `[intento-pago] mp response`
- existencia de `pedido.total` y `pedido.expira_en`

### Nota

El intento puede quedar en `iniciado`. Reintentar puede ser válido porque el diseño actual permite reabrir el bridge.

Si la respuesta no es `502` sino `409 pagos_no_configurados` o `503 pagos_no_disponibles`, el problema es anterior: ver la sección 12. En esos casos no se crea intento ni se llama a Mercado Pago.

---

## 2. `invalid_webhook_signature`

### Síntoma

El webhook devuelve `401`.

### Qué significa

La autenticidad del evento no pudo validarse con el secret **de la tienda dueña de la ruta**.

### Revisar

- que la URL configurada en la aplicación de Mercado Pago de esa tienda sea la de su `webhook_key` (`/api/webhooks/mercadopago/<webhook_key>`) y no la de otra tienda: un evento de la tienda A enviado a la ruta de B responde `401`
- que el secret cargado con `pnpm mp:credentials set` sea el de esa misma aplicación (si se rotó en Mercado Pago, hay que volver a cargarlo)
- headers `x-signature` y `x-request-id`
- presencia de `query[data.id]`
- skew de reloj (`ts` viejo o futuro)
- en la ruta legacy (`/api/webhooks/mercadopago`, sin clave), que `MP_LEGACY_WEBHOOK_EMPRESA_ID` apunte a la tienda correcta: esa ruta verifica con el secret de esa tienda
- si estás en desarrollo, `MP_WEBHOOK_DEV_MODE` y `MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK` existen solo en la ruta legacy

### Ojo

En producción no existe fallback: ni el bypass de desarrollo ni el lookup fallback se aplican con `NODE_ENV=production`, y la ruta por tienda no los tiene en ningún entorno. Eso es muleta de laboratorio, no contrato operativo.

---

## 3. `payment_lookup_failed`

### Síntoma

El webhook recibió el evento pero no pudo resolver `GET /v1/payments/{id}`.

### Revisar

- que el token de la tienda (fila de `public.empresa_mercadopago`) siga vigente en su cuenta de Mercado Pago
- conectividad saliente
- `paymentId` resuelto por el webhook
- respuesta HTTP real de Mercado Pago en logs

### Detalle

Cualquier fallo del lookup (`404`, `403`, 5xx, `401`, `429`, red) responde `502 payment_lookup_failed` y deja la recepción en `webhook_recepcion_mp` con `estado = error`, `detalle = payment_lookup_failed`, para que Mercado Pago reintente; el reintento reprocesa la entrega (ver `duplicate_delivery`). Un `404` puede ser un pago recién creado que todavía no es visible: se resuelve solo en el reintento. Si el `404`/`403` persiste en todos los reintentos del mismo `paymentId`, es un pago que el token de la tienda no puede leer (típicamente de otra cuenta): Mercado Pago deja de reintentar y la recepción queda en `error`; es una contrapartida deliberada frente a perder un pago real.

### Impacto

Sin lookup confirmado, el sistema no confía en el payload y no debería consolidar. Y está BIEN que sea así.

---

## 4. `payment_without_external_reference`

### Síntoma

El payment existe, pero no trae `external_reference`.

### Qué significa

No se puede correlacionar soberanamente con `intento_pago.id`.

### Revisar

- payload enviado al crear la preference
- que `external_reference = intento_pago.id` se haya mandado correctamente
- si el payment consultado corresponde realmente a esta app/entorno

---

## 5. `intento_de_otra_tienda` y `cuenta_no_coincide`

### Síntoma

El webhook responde `200` absorbido con `reason: intento_de_otra_tienda` o `reason: cuenta_no_coincide` (reemplazan al antiguo `payment_not_correlatable`).

### Qué significa

- `intento_de_otra_tienda`: `external_reference` no coincide con ningún `intento_pago` de **esta** tienda y de su cuenta de Mercado Pago (`empresa_id` y `mp_user_id`). En la ruta legacy también se aceptan los intentos de la tienda fijada que no tienen `mp_user_id`.
- `cuenta_no_coincide`: el `user_id`, el `collector_id` o el `live_mode` de la notificación o del pago no son los de la tienda (por ejemplo, credenciales de prueba contra una cuenta real).

### Revisar

- que la URL de la aplicación de Mercado Pago corresponda a la tienda que creó la preference
- si estás apuntando a la misma base de datos del checkout que originó el pago
- si el `external_reference` pertenece a otro entorno
- que el `mp_user_id` y el `live_mode` de la fila de la tienda sean los de la cuenta que cobra
- si hubo limpieza o inconsistencia de datos

### Idea clave

Acá el problema no es “Mercado Pago anda mal”. El problema es de correlación entre sistemas.

---

## 6. `payment_status_ignored`

### Síntoma

Mercado Pago devolvió un estado que no se mapea a `aprobado`, `rechazado` o `cancelado`.

### Revisar

- `payment.status` real en el lookup
- si el estado es transitorio y requiere esperar otro webhook

### Comportamiento esperado

El sistema absorbe el evento y deja trazabilidad, pero no fuerza una transición de dominio inventada.

---

## 7. `payment_approved_not_consolidated`

### Síntoma

Mercado Pago aprobó el pago, pero el webhook responde `409`.

### Qué significa

La aprobación del proveedor no logró cerrarse como pedido pagado en el dominio interno.

### Revisar

- `rpc.codigo_resultado`
- `consolidacion_codigo`
- `pedido_estado_final`
- `intento_pago_consolidado_id`
- expiración del pedido
- invariantes de stock y consistencia del pedido

### Esto es serio

No es un falso error de frontend. Es una divergencia entre proveedor y dominio. Hay que tratarlo como incidente operativo.

---

## 8. `duplicate_delivery`

### Síntoma

El webhook responde `200`, pero absorbido por duplicado.

### Qué significa

Llegó la misma entrega otra vez, chocó con `x_request_id` o `provider_event_id`, y su recepción en `webhook_recepcion_mp` (de la misma tienda) ya está en un estado final (`procesado` o `absorbido`). También se responde así si la recepción es de otra empresa, no tiene `empresa_id` o no se pudo leer (`[mp-webhook] receipt_duplicate` con `decision: absorb_not_found` o `absorb_read_failed`).

### Resultado esperado

Es saludable. Significa que la deduplicación está funcionando y evita doble procesamiento.

Si la recepción existente está en `recibido` o `error`, la entrega NO es un duplicado: la anterior terminó con una respuesta reintentable (`502`, `500`, `409`) o no llegó a terminar, y el reintento se reprocesa (`decision: reprocess` en el log). Una recepción que queda en `error` sin reintento posterior significa que Mercado Pago dejó de reintentar: revisar `detalle` y reparar a mano.

---

## 9. El checkout volvió con `success`, pero el pedido sigue `pendiente_pago`

### Qué significa

El browser recibió una señal del proveedor, pero el backend todavía no consolidó.

### Revisar en orden

1. si llegó el webhook
2. si pasó la validación de firma
3. si hubo lookup exitoso del payment
4. si correlacionó por `external_reference`
5. si la RPC devolvió `intento_aprobado_y_consolidado`

### Regla

La pantalla de retorno no manda. Manda el estado real del `pedido`.

---

## 10. Logs que conviene buscar

En `src/pages/api/webhooks/mercadopago/[webhookKey].ts` (ruta por tienda), `src/pages/api/webhooks/mercadopago/index.ts` (ruta legacy) y `src/lib/mercadoPagoWebhook.ts` (procesamiento compartido). Las líneas llevan `empresaId`; nunca incluyen tokens, secrets ni la `webhook_key`:

- `[mp-webhook] store_not_found` (clave desconocida, `404`)
- `[mp-webhook] store_lookup_failed` (`503`)
- `[mp-webhook] credentials_unavailable` (`503`; `reason`: `key_missing` o `decryption_failed`)
- `[mp-webhook] legacy_store_not_configured` (`503`, solo ruta legacy)
- `[mp-webhook] absorbed` (con `reason`)
- `[mp-webhook] incoming`
- `[mp-webhook] signature`
- `[mp-webhook] receipt_registration`
- `[mp-webhook] receipt_duplicate` (`decision`: `reprocess`, `absorb_terminal`, `absorb_not_found` o `absorb_read_failed`)
- `[mp-webhook] payment_lookup`
- `[mp-webhook] correlation`
- `[mp-webhook] snapshot_update`
- `[mp-webhook] rpc`
- `[mp-webhook] payment processed`

En `src/pages/api/ecommerce/intento-pago.ts`:

- `[intento-pago] rpc row`
- `[intento-pago] pedidoRow`
- `[intento-pago] mp response`
- `[intento-pago] mp parsed`
- `[intento-pago] update intento_pago`
- `[intento-pago] credentials_unavailable` (con `empresa_id` y `reason`)

---

## 11. `401 invalid_signature` en notificación legacy no bloqueante

### Síntoma

En logs de producción puede aparecer una request a:

```txt
/api/webhooks/mercadopago?id=...&topic=payment
```

(o a la ruta por tienda, `/api/webhooks/mercadopago/<webhook_key>?id=...&topic=payment`)

que termina en `401 invalid_signature`.

### Qué significa

Mercado Pago puede enviar una notificación residual en formato legacy/IPN (`id` + `topic`) además del webhook moderno (`data.id` + `type`).

En la validación actual, esa notificación legacy puede fallar firma, pero eso no impide que el webhook moderno procese el pago real.

### Cómo distinguirlo de una falla real

Si el circuito principal está sano, vas a ver también evidencia de:

- fila en `webhook_recepcion_mp` con `estado = procesado`
- `intento_pago.external_id` seteado
- `intento_pago.estado = aprobado`
- `pedido.estado = pagado`
- logs con `payment processed`

### Estado actual del proyecto

Para `raeyz.com` quedó validado que:

- una compra real en producción se acreditó correctamente
- el webhook moderno procesó el pago
- el pedido quedó consolidado como `pagado`

Por eso este `401` residual se considera, por ahora, **deuda técnica no bloqueante** y no una caída del circuito principal.

### Qué hacer

- no confundir este `401` aislado con una falla total de Mercado Pago
- revisar primero si existe un `payment processed` para el mismo caso
- dejar la limpieza del canal legacy como mejora futura si el ruido en logs molesta operativamente

---

## 12. `409 pagos_no_configurados` / `503 pagos_no_disponibles` al abrir checkout, o `503` en el webhook

### Síntoma

- `POST /api/ecommerce/intento-pago` devuelve `409 pagos_no_configurados` o `503 pagos_no_disponibles` (con `Cache-Control: no-store`).
- El webhook devuelve `404` o `503`.

### Qué significa

Cada tienda cobra con sus propias credenciales, cifradas en `public.empresa_mercadopago`. No hay fallback a una variable global ni a otra tienda.

- `409 pagos_no_configurados`: la tienda no tiene fila o está `inactivo`. No se creó intento ni se llamó a Mercado Pago. El operador debe cargarla con `pnpm mp:credentials set`.
- `503 pagos_no_disponibles`: falló la lectura de la fila, falta `MP_CREDENTIALS_PRIVATE_KEY_V<key_version>` en el entorno o el descifrado falló. El log `[intento-pago] credentials_unavailable` trae `reason`: `lookup_failed`, `key_missing` o `decryption_failed`.
- Webhook `404`: la clave del path tiene formato inválido o no existe. Revisar la URL configurada en la aplicación de Mercado Pago de la tienda.
- Webhook `503` (`store_lookup_failed` o `credentials_unavailable`): falló la lectura de la tienda o no se pudieron descifrar sus secretos (`key_missing` / `decryption_failed`). Mercado Pago reintenta.
- Webhook `503 legacy_store_not_configured` en la ruta legacy: falta `MP_LEGACY_WEBHOOK_EMPRESA_ID` (o no es un UUID) o esa empresa no tiene fila en `public.empresa_mercadopago`.
- Webhook `200` con `reason: tienda_inactiva`: la tienda está `inactivo`; el pago no se consulta ni se procesa.

### Revisar

- que la fila de la tienda exista y esté `activo`
- que la clave privada de su `key_version` esté en Vercel Production (nunca en previews ni desarrollo: allí fallar cerrado es lo esperado)
- que `MP_LEGACY_WEBHOOK_EMPRESA_ID` esté definido en Production

---

## 13. `500 server_misconfigured` por base pública de webhook

### Síntoma

`POST /api/ecommerce/intento-pago` devuelve `500 { "error": "server_misconfigured" }` antes de crear intento o preference.

### Qué significa

- `APP_BASE_URL` sigue siendo obligatorio siempre.
- La base pública de `notification_url` es opcional: par `MP_WEBHOOK_BASE_URL` + `MP_WEBHOOK_ALLOWED_HOSTS`.
- Si `MP_WEBHOOK_BASE_URL` no está definido, se usa `APP_BASE_URL` normalizado sin cambios y la allowlist se ignora.
- Si está definido, debe ser un origen `https://` estricto (sin credenciales, puerto distinto de 443, path, query ni hash; sin IPs ni `localhost`/`*.localhost`) y su hostname debe coincidir exactamente con una entrada de `MP_WEBHOOK_ALLOWED_HOSTS` (hostnames desnudos separados por comas, sin wildcards ni coincidencia por sufijo; cualquier entrada inválida o vacía invalida toda la allowlist).
- Un valor vacío, con espacios o inválido (o una allowlist ausente/inválida) falla cerrado con `500 server_misconfigured`.

### Revisar

- presencia de `APP_BASE_URL`
- si se usa el override, completar el par `MP_WEBHOOK_BASE_URL` y `MP_WEBHOOK_ALLOWED_HOSTS` con el host exacto
- el override afecta solo `notification_url` de preferences nuevas; las rutas por tienda/legacy y la validación de firmas no cambian
