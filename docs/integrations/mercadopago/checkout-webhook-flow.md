# Mercado Pago — checkout + webhook flow

## Resumen ejecutivo

El flujo real tiene dos mitades:

1. **Apertura del checkout**: el backend crea o reutiliza un `intento_pago`, crea una preference en Mercado Pago y devuelve `init_point`.
2. **Cierre soberano**: el webhook valida autenticidad, consulta el payment real en Mercado Pago, correlaciona por `external_reference`, actualiza `intento_pago` y recién ahí intenta consolidar el `pedido`.

El retorno del navegador (`/checkout/resultado`) es solo una señal de UX. NO define por sí solo que el pedido quedó pagado.

## Flujo paso a paso

### 1) Usuario inicia compra

La apertura backend crea el pedido antes de abrir Mercado Pago. Cuando la UI productiva
se conecte a `POST /api/ecommerce/pedido`, deberá enviar `Idempotency-Key` con un UUID
generado para esa intención de compra. La API
calcula un fingerprint canónico del payload y la wrapper transaccional persiste el mapping
`(usuario_id, idempotency_key) -> pedido_id`.

- misma key y mismo fingerprint: devuelve el mismo pedido con `reutilizado: true`
- misma key y fingerprint diferente: `409 idempotency_key_reused`
- creación original fallida: la transacción revierte pedido y mapping
- respuesta HTTP perdida después del commit: el retry recupera el pedido original

La tienda del pedido sale del dominio de la solicitud (header `Host` y registro
`empresa_dominio`), no del cuerpo: un `empresa_id` distinto responde
`400 empresa_no_coincide_con_dominio`, un dominio desconocido `404 tienda_no_encontrada` y una
falla del registro `503 tienda_no_disponible`. Solo se confía en el `Origin` de esa misma tienda.

La wrapper agrega la frontera de idempotencia y serializa la misma key mediante advisory
lock transaccional. La RPC de negocio `crear_pedido_con_items` valida, en el orden de las
líneas del pedido, que cada producto sea de la empresa y esté publicado, y que la cantidad
pedida no supere el stock (migración `20261029120000_checkout_order_availability_guard.sql`):

- producto de otra empresa: `400 producto_no_pertenece_a_empresa` (se informa antes que la disponibilidad)
- producto no publicado: `409 producto_no_disponible`
- variante con stock `0`: `400 variante_sin_stock`
- cantidad mayor al stock del producto simple o de la variante, sumando todas las líneas: `409 stock_insuficiente`

Este control no reserva stock: lee sin bloqueos. `consolidar_pago_pedido` sigue siendo la
autoridad final y bloquea las filas antes de descontar; si entre el pedido y el pago se
agotó el stock, el pedido pagado queda `bloqueado`.

### 2) API crea o reutiliza intento interno

`POST /api/ecommerce/intento-pago` (`src/pages/api/ecommerce/intento-pago.ts`):

- exige `POST`
- aplica rate limit (`10` requests por minuto)
- resuelve la tienda por dominio y acepta solo el `Origin` de esa tienda
- responde `404 pedido_no_encontrado` si el pedido es de otra tienda, sin crear intento ni preference
- carga las credenciales de Mercado Pago de **esa tienda** (`public.empresa_mercadopago`, cifradas) antes de crear el intento: sin fila activa responde `409 pagos_no_configurados`; si la fila no se lee o no se descifra (falta `MP_CREDENTIALS_PRIVATE_KEY_V<key_version>`, ciphertext alterado) responde `503 pagos_no_disponibles`. En ambos casos no hay intento ni llamada a Mercado Pago, y no existe fallback a otra tienda ni a una variable global
- exige sesión válida de Supabase
- resuelve `usuario.id` interno desde `supabase_uid`
- llama a `public.crear_intento_pago(p_usuario_id, p_pedido_id, 'mercadopago')`

La RPC puede devolver:

- `creado`
- `reutilizado`
- `pedido_no_encontrado`
- `pedido_expirado`
- `pedido_bloqueado`
- `pedido_no_pagable`

### 3) Backend crea la preference en Mercado Pago

Si el intento quedó bien:

- lee `pedido.total` y `pedido.expira_en`
- usa el token de la tienda para crear, recuperar o reconciliar la preference
- arma `notification_url = {base pública}/api/webhooks/mercadopago/{webhook_key}` (una ruta por tienda): por defecto `{APP_BASE_URL}` normalizado sin cambios; si se define el par opcional `MP_WEBHOOK_BASE_URL` + `MP_WEBHOOK_ALLOWED_HOSTS`, la base debe ser un origen `https://` estricto (sin credenciales, puerto distinto de 443, path, query ni hash; sin IPs ni `localhost`/`*.localhost`) cuyo hostname coincida exactamente con una entrada de la allowlist (hostnames desnudos separados por comas, sin wildcards ni sufijos; cualquier entrada inválida invalida toda la lista). Un valor vacío, con espacios o inválido (o allowlist ausente/inválida) falla cerrado con `500 server_misconfigured` antes de crear intento o preference
- el override solo afecta `notification_url` de preferences nuevas; las rutas por tienda/legacy y la validación de firmas no cambian
- arma `back_urls` hacia `{origen de la tienda}/checkout/resultado?pedido_id=...&status=...`: el `Origin` validado, o `https://{dominio de la tienda}` si no vino
- crea la preference en `https://api.mercadopago.com/checkout/preferences`

Payload relevante:

- `external_reference = intento_pago.id`
- `notification_url`
- `date_of_expiration = pedido.expira_en`
- `items[0].id = pedido.id`
- `items[0].unit_price = pedido.total`

`POST /checkout/preferences` no declara `X-Idempotency-Key` como contrato soportado.
Por eso el correctness del bridge depende de un claim local y de `external_reference`,
no de deduplicación supuesta del proveedor.

El estado `preference_creation_state` permanece separado de `intento_pago.estado`:

- `not_started`: todavía se puede reclamar el único POST automático
- `creating`: un request ya reclamó el POST
- `ready`: `preference_id + preference_init_point` están persistidos
- `ambiguous`: el POST pudo haber llegado; sólo se permite reconciliar
- `failed`: hubo una respuesta concluyente de error; no se reintenta automáticamente

Antes de crear, el bridge reutiliza `preference_id + preference_init_point`. Si existe
sólo `preference_id`, recupera esa preference por ID y valida identidad, pedido, item,
moneda, total, expiración y utilizabilidad; nunca crea otra como fallback.

Sólo un CAS atómico `not_started -> creating` habilita `POST /checkout/preferences`.
Requests concurrentes no emiten POST. Si el POST o su validación quedan ambiguos, el
estado pasa a `ambiguous` y la reconciliación usa la búsqueda oficial por
`external_reference = intento_pago.id`, recorriendo toda la paginación. Exactamente un
candidato debe pasar luego un GET y la validación completa antes de persistirse como
`ready`.

Cero candidatos, múltiples candidatos, una preference incompatible o una búsqueda
inconclusa mantienen el bridge fail-closed. Un `creating` stale también se reconcilia:
nunca vuelve automáticamente a `not_started` y nunca emite un segundo POST.

#### Límite de garantía del proveedor

El bridge puede afirmar que la aplicación inicia como máximo un POST automático por
`intento_pago` y que no reintenta el POST después de incertidumbre. No afirma exactly-once
entre PostgreSQL y Mercado Pago, ni que una búsqueda sin resultados demuestre que la
preference nunca existió. Los estados ambiguos pueden requerir reconciliación posterior
o intervención operativa.

### 4) Usuario completa checkout en Mercado Pago

Mercado Pago redirige al usuario a una `back_url` de éxito, pendiente o fallo.

La página `src/pages/checkout/resultado.tsx`:

- muestra el retorno del proveedor
- consulta `/api/ecommerce/pedido/:id`
- informa el **estado real** del pedido (`pagado`, `pendiente_pago`, `bloqueado`, etc.)

Esto evita confundir “retornó success” con “pedido ya consolidado”. Bien ahí, porque CONCEPTO > humo visual.

### 5) Mercado Pago llama al webhook

Dos rutas comparten el mismo procesamiento (`src/lib/mercadoPagoWebhook.ts`):

- **por tienda:** `POST /api/webhooks/mercadopago/<webhook_key>` (`src/pages/api/webhooks/mercadopago/[webhookKey].ts`). La clave del path elige la tienda; una clave con formato inválido o desconocida responde `404`.
- **legacy:** `POST /api/webhooks/mercadopago` (`src/pages/api/webhooks/mercadopago/index.ts`), para preferences creadas antes de la ruta por tienda y sus notificaciones tardías. Actúa como una única tienda fijada explícitamente por `MP_LEGACY_WEBHOOK_EMPRESA_ID` (Raeyz), nunca como tienda por defecto: sin la variable, o sin fila de esa empresa, responde `503 legacy_store_not_configured` (`no-store`).

Si la fila de la tienda no se lee (`store_lookup_failed`) o sus secretos no se descifran (`credentials_unavailable`), responde `503` con `Cache-Control: no-store` y Mercado Pago reintenta. Una tienda `inactivo` nunca consulta ni procesa pagos: una entrega de pago autenticada con el secret de la tienda se absorbe con `200` y `reason: tienda_inactiva`.

Ambas rutas:

- aplican rate limit (`120` requests por minuto)
- exigen configuración mínima del servidor
- toman `paymentId` desde `query[data.id]`, `body.data.id` o `query.id`
- procesa solo eventos `payment`

### 6) Validación de autenticidad

Modo normal:

- valida `x-signature`
- valida `x-request-id`
- usa el secret de la tienda (descifrado de su fila); durante una rotación también acepta el secret anterior mientras `previous_secret_valid_until` no haya vencido
- arma el manifest `id:{paymentId};request-id:{xRequestId};ts:{ts};`
- compara HMAC SHA-256
- rechaza timestamps inválidos, viejos o futuros

Modos especiales:

- `MP_WEBHOOK_DEV_MODE=1` + header `x-dev-webhook-bypass: 1` permite bypass local controlado
- `MP_WEBHOOK_ALLOW_LOOKUP_FALLBACK=1` solo fuera de producción permite lookup fallback si falla la firma pero hay `paymentId`

Ambos modos existen únicamente en la ruta legacy y nunca con `NODE_ENV=production`; la ruta por tienda no los tiene.

Si no hay firma válida ni fallback permitido, responde `401 invalid_webhook_signature`.

### 7) Registro de recepción y deduplicación

Si la firma es válida:

- inserta una fila en `webhook_recepcion_mp` con el `empresa_id` de la tienda
- deduplica por `x_request_id`
- deduplica por `provider_event_id` cuando viene informado

Si el insert choca con un índice único, se lee la recepción existente (por la columna que chocó y acotada al `empresa_id` de la tienda) y se decide según su `estado`:

- `procesado` o `absorbido` (finales): se absorbe con `200 duplicate_delivery` y no se toca nada
- `recibido` o `error` (sin terminar: la entrega anterior respondió un estado reintentable o no llegó a terminar): la entrega se reprocesa por el camino normal usando la recepción existente, sin insertar otra, y esa misma recepción pasa a `procesado` o `absorbido` al terminar; la RPC es idempotente
- lectura exitosa sin recepción visible para esa empresa (inexistente, de otra empresa o sin `empresa_id`): se absorbe con `200 duplicate_delivery` y no se reprocesa
- fallo de lectura (error devuelto o excepción): responde `500 webhook_receipt_lookup_failed`, sin consultar el pago ni modificar la recepción o el intento; el siguiente reintento vuelve a determinar el estado

Salvo el fallo de lectura de deduplicación, que conserva la recepción sin cambios porque su estado es desconocido, toda respuesta reintentable (`502`, `500`, `409`) deja la recepción en `error`; toda entrega que termina (procesada o absorbida) la deja en `procesado` o `absorbido`. Así, tras una respuesta reintentable el siguiente reintento se reprocesa; tras una respuesta final, el siguiente reintento es duplicado.

### 8) Lookup del payment real en Mercado Pago

El webhook NO confía ciegamente en el payload recibido.

- hace `GET https://api.mercadopago.com/v1/payments/{paymentId}` con el token **de esa tienda**
- usa esa respuesta como snapshot confirmado del pago

Cualquier fallo del lookup (`404`, `403`, 5xx, `401`, `429`, red) responde `502 payment_lookup_failed` y deja la recepción en `error`, para que Mercado Pago reintente. `404` y `403` no se absorben: un pago recién creado puede tardar en ser visible. Contrapartida deliberada: un `paymentId` de otra cuenta (que el token de la tienda no puede leer) devuelve `502` en cada reintento hasta que Mercado Pago se rinde, lo cual es preferible a perder un pago real.

### 9) Correlación interna soberana

Del payment resuelto toma:

- `externalId = payment.id`
- `externalReference = payment.external_reference`
- `mpStatus = payment.status`

Antes de correlacionar se comprueba la cuenta: el `collector_id` y el `live_mode` del payment deben ser los de la tienda (`mp_user_id`, `live_mode` de su fila), y el `user_id` y el `live_mode` de la notificación también; si no, se absorbe con `reason: cuenta_no_coincide`.

La correlación ocurre así:

- `externalReference` debe existir
- `externalReference` debe coincidir con un `intento_pago.id` **de la misma tienda** (`empresa_id`) y de la misma cuenta (`mp_user_id` de la fila); en la ruta legacy también se aceptan los intentos de la tienda fijada sin `mp_user_id` (anteriores al cambio)

Si no existe `external_reference` el caso se absorbe como `payment_without_external_reference`; si no correlaciona con un intento de esa tienda, como `intento_de_otra_tienda`. En ambos casos sin consolidar.

### 10) Snapshot operativo sobre `intento_pago`

Antes de la transición de negocio, el webhook actualiza en `intento_pago`:

- `external_id`
- `notificado_en`
- `ultimo_evento_tipo`
- `ultimo_evento_payload`

Esto deja trazabilidad útil aunque la consolidación falle más adelante.

### 11) Traducción de estado MP -> estado interno

Mapeo actual:

- `approved` -> `aprobado`
- `rejected` -> `rechazado`
- `cancelled` -> `cancelado`
- cualquier otro estado -> se absorbe como `payment_status_ignored`

### 12) RPC de transición y consolidación

El webhook llama:

`public.procesar_notificacion_intento_pago(p_intento_pago_id, p_estado_objetivo)`

Comportamiento:

- valida existencia del intento
- evita transiciones inválidas
- hace idempotencia si el intento ya estaba en ese estado
- si el nuevo estado es `aprobado`, dispara `public.consolidar_pago_pedido(...)`

`consolidar_pago_pedido(...)` recién considera éxito real cuando:

- el pedido sigue siendo consolidable
- no está expirado
- no fue consolidado por otro intento
- el stock y las invariantes internas permiten cerrar el pedido

### 13) Resultado final

Casos sanos:

- `sin_cambios_idempotente`
- `intento_actualizado`
- `intento_aprobado_y_consolidado`

Caso crítico especial:

- `intento_aprobado_no_consolidado` -> HTTP `409 payment_approved_not_consolidated`

Ese caso es IMPORTANTÍSIMO: Mercado Pago aprobó, pero el dominio interno no pudo consolidar el pedido. Ahí hay que operar, no esconder el problema.

## Diagrama mental simple

```text
coleccion -> pedido -> /api/ecommerce/intento-pago
          -> crear_intento_pago()
          -> preference MP (external_reference = intento_pago.id)
          -> init_point
          -> usuario paga en MP

MP -> /api/webhooks/mercadopago/<webhook_key>   (legacy: /api/webhooks/mercadopago)
   -> tienda por webhook_key -> validar firma con su secret / deduplicar
   -> GET /v1/payments/{id} con el token de la tienda
   -> cuenta (collector_id, live_mode) -> external_reference -> intento_pago.id de la tienda
   -> actualizar snapshot intento_pago
   -> procesar_notificacion_intento_pago()
   -> consolidar_pago_pedido()
   -> pedido pagado / absorbido / error operativo
```

## Validación PostgreSQL descartable (sin DB activa)

```sh
MP_WEBHOOK_DISPOSABLE=1 node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --test scripts/mercadopago-webhook-disposable-db.test.mjs
# Alternativa: pnpm test:mercadopago-webhook:disposable:db
```

Requiere Docker local y la imagen **ya cacheada**
`public.ecr.aws/supabase/postgres:15.8.1.085@sha256:af083ef64d0408c8f098ee6f5c364a59b26f36fbc0f3a334a62c5c1d57362e9b`.
Usa contenedor único, `--network none`, `--pull never`, tmpfs, sin puertos ni
montajes del host; elimina automáticamente solo su contenedor al detenerlo.
Sin opt-in el runner se omite: una validación válida exige **cero skipped**.
No ejecutar los runners DB antiguos contra Supabase activo ni activar
`ALLOW_LOCAL_SUPABASE_MUTATIONS` para esta prueba.

Reutiliza el esquema mínimo sintético de recovery, cambia fechas solo allí y
carga migraciones reales de recepción, credenciales, aislamiento, procesamiento
y late-proof. Nunca invoca recovery: ejercita la RPC normal y comprueba que no
crea proofs. El procesador compartido usa firma HMAC real y proveedor mockeado;
sus lecturas/escrituras/RPC pasan por un adaptador SQL acotado vía Docker psql.
El rol descartable `service_role` recibe BYPASSRLS y grants mínimos de fixture;
no constituye una auditoría de permisos ni una réplica del esquema completo.

Cubre rechazo de intentos ajenos sin cambiar negocios de ambas tiendas,
unicidad por tienda/legacy NULL, pago y stock una vez, RPC concurrente con espera
de lock observada y fallo de lectura dedupe seguido de retry y duplicado inerte.
**No verifica** el transporte Supabase SDK/PostgREST, apertura de credenciales,
rutas HTTP/rate limiting, entregas HTTP concurrentes, proveedor real ni despliegue.
Es evidencia PostgreSQL acotada, no autorización de producción ni GO global.
