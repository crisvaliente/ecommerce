# Conciliación local TEST sin nuevo cobro (T2)

**T3 completada en FG local TEST:** migración aplicada, registrada y pago existente
conciliado una sola vez con autorización humana. Lectura directa e independiente:
pedido pagado, intento aprobado, stock **34 → 33**, una prueba durable y recepción,
vencimiento original, historial anterior y stock ajeno sin cambios.

El respaldo privado incluye datos y esquema; se verificó la lectura completa del
archivo, **no una restauración efectiva**. No hubo otro cobro ni activación de
producción. Esto no demuestra un nuevo checkout ni una entrega/redelivery del
webhook. No repetir el apply del caso recuperado como prueba de idempotencia.
Cualquier otra recuperación requiere su propia autorización y verificación.
Evidencia detallada: `odd/tasks/fg-test-mode-recovery.md`, L23–L31.

## Camino del operador, después de autorización separada

1. Confirmar privadamente empresa, pedido, intento, recepción firmada absorbida y
   pago **ya existente**. No hay IDs predeterminados ni parámetros de producción.
2. El humano proporciona la llave de runtime por la convención existente
   `MP_CREDENTIALS_PRIVATE_KEY_V<n>` en su entorno privado; nunca por argumentos,
   chat, archivos `.env` o logs. El operador necesita el opt-in existente
   `ALLOW_LOCAL_SUPABASE_MUTATIONS=1`, incluso para la inspección SQL guardada.
3. Inspeccionar sin `--apply`. Usar **`--` antes del archivo**: termina las opciones
   del intérprete Node e impide que flags como `--env-file` sean interpretados por
   Node antes del parser seguro de la herramienta. No agregar opciones Node de
   entorno/preload ni usar un entorno no confiable.

   ```sh
   node --experimental-strip-types -- scripts/mp-test-payment-recovery.mjs --help
   node --experimental-strip-types -- scripts/mp-test-payment-recovery.mjs --empresa EMPRESA_UUID --pedido PEDIDO_UUID --intento INTENTO_UUID --payment PAYMENT_ID --receipt RECEIPT_UUID
   ```

4. Revisar el resultado `inspection_verified` y su `fingerprint` de estado actual.
   La inspección sólo lee SQL y hace GET autenticados; no reserva stock ni prueba
   que el futuro apply tendrá éxito. No mantener una transacción abierta durante
   la consulta al proveedor.
5. Sólo después de autorización humana, repetir los mismos identificadores con
   `--apply --expect FINGERPRINT`. Reconsulta identidad/pago y bloquea/revalida
   todas las filas antes de escribir. `reconciled` significa commit confirmado;
   `already_reconciled` es no-op exacto, sin nuevo descuento.

No copiar los marcadores del ejemplo como IDs reales. Nunca pasar tokens,
llaves, fecha de aprobación ni modo por flags. El guard existente `runLocalSql`
limita la ejecución al entorno local conocido, no al contexto Docker remoto ni
al proyecto enlazado. No hay ruta HTTP nueva.

## Contrato de seguridad

| Frontera | Condición obligatoria |
| --- | --- |
| Credencial | Activa, local TEST false; descifrado con contexto empresa/campo/versión existente |
| Identidad | Helper autenticado `/users/me`: vendedor exacto, MLU, tags array con `test_user` |
| Pago | Un GET del ID existente, approved, collector/referencia exactos, total positivo exacto/UYU, reembolsado 0 y modo booleano |
| Tiempo | `creado_en <= date_approved <= expira_en` **originales**, inclusivo; timezone explícita, hasta seis decimales; comparación en microsegundos |
| Recepción | Misma empresa/pago, signature, absorbido, cuenta_no_coincide; jamás se modifica ni se simula su body ausente |
| Revalidación | Hash de fila + xmin de credencial, recepción, intento y pedido; incluye versión y ciphertext durante lookup externo |
| Aplicación | Sólo postgres local; intento iniciado/pedido pendiente, o repetición exacta del mismo éxito protegido |
| Atomicidad | Prueba + metadata mínima + RPC canónico en una transacción; cualquier negativa revierte TODO, incluso aprobación/bloqueo parcial |

Los GET rechazan redirects y limitan headers **y body** a 3 segundos cada uno;
no hay reintentos automáticos. La credencial y el payload completo del proveedor
no se escriben. Sólo se agrega el ID externo y metadata compacta del evento al
intento, respetando su unicidad por canal.

## Prueba durable y comportamiento compartido

`mp_test_recovery_proof` es la única auditoría nueva: append-only, empresa/pedido/
intento/recepción/pago/vendedor/dinero/ventana original, fingerprint, postgres,
fecha y transacción. No hay auditoría paralela en filesystem. PUBLIC, anon,
authenticated y service_role no pueden escribir/leer la prueba ni ejecutar el
RPC privilegiado, aun si Supabase tiene grants por defecto. El trigger también
rechaza UPDATE/DELETE/TRUNCATE del operador. Un superusuario capaz de cambiar DDL
queda fuera de esa frontera de privilegios.

La migración restablece el cuerpo canónico `consolidar_pago_pedido` de
`20260410120000` y cambia **solamente** su elegibilidad de vencimiento: acepta la
prueba exacta creada en la misma transacción bloqueada. No agrega otro algoritmo
de stock ni cambia las demás negativas. La transición sigue entrando por
`procesar_notificacion_intento_pago`; si aprueba pero no consolida, la recuperación
lanza una excepción y revierte todo. Sin prueba protegida y vigente en esa misma
transacción, los RPC públicos mantienen su política original de vencimiento.
Una prueba vieja no permite consolidar otro pedido/intento ni otro pago.

La repetición exige la prueba original y el mismo `--expect` original, pago,
aprobación, configuración y recepción, con intento aprobado y pedido pagado por
ese intento. No se decrementa stock otra vez. Cambios de configuración o prueba
obsoleta se rechazan; una nueva inspección no autoriza reemplazar esa prueba.

## Resultados inciertos y reversión

`outcome_unknown_inspect_do_not_retry` significa **inspeccionar, NO reintentar**:
una falla de transporte/commit puede ocultar un éxito. No se revela SQL, payload,
ruta, ciphertext ni error crudo. El humano debe verificar estado/auditoría por su
canal privado autorizado antes de decidir. No borrar/resetear la recepción, no
fabricar firmas, no extender/backdatear fechas ni generar otro pedido o cobro.

Antes de aplicación real se puede retirar este conjunto de código/tests/docs y
la migración aún no aplicada. Después de una aplicación, retirar la herramienta
no revierte stock/pagos ni habilita borrar auditoría: cualquier reversión de
negocio requiere otro procedimiento humano explícito. Producción sigue cerrada.

## Verificación aislada

```sh
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --test scripts/mp-test-payment-recovery*.test.mjs
MP_TEST_RECOVERY_DISPOSABLE=1 node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --test scripts/mp-test-payment-recovery*.test.mjs
```

El primer comando omite explícitamente PostgreSQL. El segundo crea sólo un
contenedor único, imagen cacheada fijada por digest, red none, sin puertos ni
volúmenes de aplicación y datos tmpfs. Lo detiene/elimina automáticamente al
terminar. Nunca usa `supabase_db_ecommerce`. El core emite SQL real ejecutado por
PostgreSQL con RPC originales y migración candidata; proveedor y llaves son
ficticios. Cubre 34→33 una vez, límites microsegundo/timezone, negativas sin
escrituras, roles, stock insuficiente, cambios durante lookup, duplicados y un
reclamo de stock concurrente. El CLI público se prueba en procesos hijos para
help/argumentos/flags secretos, status y stdout/stderr exactos.

Cobertura T2: S1–S9, preservando límites de T1 y **sin ejecutar T3**. La revisión
independiente debe priorizar datos/stock (1), privilegios/credenciales (2), guard
compartido (3) y concurrencia/idempotencia (4).
