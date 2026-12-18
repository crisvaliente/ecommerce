# Cuenta TEST y modo informado por Mercado Pago

La configuración local `live_mode=false` sigue siendo TEST: no se cambia la
credencial ni se habilita producción porque el proveedor informe `live_mode=true`.
Una cuenta TEST puede informar ese booleano en el pago. No alcanza con un prefijo
del token, un campo `test_user` de la notificación ni un booleano sintético del
perfil: la prueba de identidad es `tags` **array** con `test_user` en `/users/me`.

## Flujo acotado (T1)

Sólo para la ruta por tienda, local TEST y notificación con booleano exacto `true`:

1. Resolver la credencial de la tienda y validar HMAC con su secreto vigente.
   Mantener deduplicación: una recepción final no se vuelve a procesar.
2. Exigir que `user_id` de la notificación coincida con el vendedor almacenado,
   antes de cualquier consulta de identidad o pago.
3. Hacer un único GET autenticado a `https://api.mercadopago.com/users/me` con el
   token almacenado. Exigir mismo `id`, `site_id=MLU` y `tags` con `test_user`.
   Sin caché, persistencia, nuevas variables, flags ni migraciones.
4. Consultar el pago con ese mismo token. Exigir colector exacto y modo booleano
   `true`, igual al contexto aceptado de la notificación, no simplemente aceptar
   cualquier modo. Correlacionar `external_reference` con un intento de esa
   empresa y vendedor estampado.
5. Antes de escribir el snapshot o llamar al RPC, consultar el pedido referenciado
   por ese intento y acotado a la empresa. Exigir ID de pago solicitado,
   `currency_id=UYU` y `transaction_amount` numérico igual al total positivo del
   pedido. Dinero y referencia provienen del pago consultado, no de la notificación.
6. Reutilizar snapshot, mapeo de estados y
   `procesar_notificacion_intento_pago`: no hay otra consolidación ni actualización
   directa de pedidos/stock. Sus negativas de negocio, vencimiento e idempotencia
   siguen vigentes.

La ruta legacy y los caminos de modo coincidente (live o TEST) conservan su
contrato. La excepción no existe para bypass de desarrollo ni lookup fallback.
Modos ausentes, strings, números o `null` no habilitan la excepción.

## Errores, reintentos y límites

`verifyMercadoPagoTestIdentity(token, sellerId)` en
`src/lib/mercadoPagoAccountIdentity.ts` devuelve solamente
`verified | rejected | unavailable`, sin datos privados ni errores crudos. El GET
rechaza redirects y tiene un plazo de 3 segundos que incluye leer/parsear el body;
se aborta el transporte al vencer. Fallos HTTP/transporte/plazo/parseo devuelven
`502 {"error":"account_identity_unavailable"}` y recepción `error`, reintentable.
Una identidad definitivamente incorrecta se absorbe como `cuenta_no_coincide`.
Un desacuerdo de dinero/pedido se absorbe como `payment_order_mismatch`, sin
snapshot ni RPC; fallar la lectura del pedido deja `error` y devuelve 500 seguro.
Sólo la recepción de auditoría cambia ante un rechazo, no intento/pedido/stock.

No se altera la recepción antigua absorbida: redelivery seguirá siendo duplicado.
La recuperación del pago existente es **T2**, independiente de T1; su implementación
local privilegiada y pruebas están en [conciliación TEST](test-payment-reconciliation.md).
**La aplicación real y su migración siguen sin autorización (T3)**. No borrar/resetear
recepciones ni simular el body original no retenido.
No repetir cobros ni generar pedidos para probar esta corrección. El RPC existente
protege la transición concurrente; las lecturas previas de T1 no constituyen una
nueva transacción SQL ni una prueba de concurrencia real contra PostgreSQL.

## Prueba y reversión

Los tests usan identidades, tokens, claves y respuestas de pago ficticias; no
requieren proveedor, DB de aplicación ni archivos de entorno/llaves. Cubren HMAC,
aislamiento, identidad, plazo completo, modo del pago, dinero/pedido, reintento y
recepciones finales. El caso observado se representa explícitamente como local
TEST false + vendedor TEST autenticado + notificación firmada true + pago true.
Eso prueba el contrato del handler, no una redelivery real ni recuperación local.

```sh
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --test scripts/mercadopago-webhook-api.test.mjs scripts/mercadopago-webhook-store-api.test.mjs scripts/mercadopago-account-identity.test.mjs
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --test scripts/mercadopago-credentials.test.mjs
```

Revertir la excepción y su helper junto con estos tests/documento es el límite de
rollback T1: no hay cambio de esquema/configuración que deshacer. No revierte
pagos ya consolidados por el RPC. Producción permanece sin activar. Nunca compartir
tokens, contraseñas, códigos, firmas, payloads privados ni callback completo por
chat o documentación; cualquier operación posterior requiere el flujo humano
privado autorizado.
