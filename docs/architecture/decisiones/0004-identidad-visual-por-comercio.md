# 0004 — Identidad visual por comercio: alcance y límites

- **Estado:** propuesta (borrador 2026-11-12); decisiones de alcance tomadas, falta revisión final y aceptación
- **Decidido por:** el dueño del proyecto (alcance y editor, 2026-11-12)
- **Complementa:** [0001 — Raeyz es el primer tenant](0001-raeyz-primer-tenant.md) (decisión 3) y [0002 — La plataforma vive en un dominio neutro](0002-plataforma-dominio-neutro.md) (decisión 4)

## Principio

> Tiendaro es la plataforma; Raeyz y FG Herramientas son comercios independientes. Cada comercio tiene su identidad visual propia, y la plataforma no muestra la de ninguno.

## Contexto

La 0001 ya decidió que la marca de cada tienda vive en la base, por empresa, con colores por variables CSS y archivos en Storage bajo `empresa/{id}/marca/…`. La 0002 decidió que el panel y el login de la plataforma no muestran la marca de un comercio. Ninguna de las dos define el alcance de la personalización ni dónde termina.

Estado actual, verificado en el código:

- Toda la marca sale de `instance.config.json` (nombre, slug, descripción, logo, hero, favicon, idioma, moneda), que es de Raeyz y es global para la instalación.
- Lo leen, entre otros, `AdminLayout` ("Raeyz Admin"), `Sidebar`, `_app` (título y favicon), `_document` (idioma), `Header`, `Footer`, `ProductCard`, `RayzSection` y `pages/coleccion/index.tsx`.
- No existe ningún camino de código que lea una marca por empresa.
- Consecuencia visible: `fg.tiendaro.com` y `fg.localhost` muestran el logo y el nombre de Raeyz con los datos de FG.

## Decisiones propuestas

1. **Alcance: identidad básica por empresa, no diseños de página por comercio.** Cada comercio personaliza: nombre, descripción, logo, hero, favicon y colores (más tipografías de una lista cerrada, como ya dice la 0001). El **diseño de las páginas** (estructura, componentes, flujo de compra) es común a todos. Un diseño distinto por comercio queda fuera hasta que un comercio lo pida y se evalúe su costo.
2. **Resolución por dominio.** La marca se resuelve con la misma regla que el comercio: por el host, vía `empresa_dominio`. Un host desconocido no muestra marca de ningún comercio.
3. **Dónde se guarda.** En la base, ligada a la empresa, con archivos en Storage bajo `empresa/{id}/marca/…` como ya decidió la 0001. El modelo exacto de tablas o columnas se define al implementar.
4. **Quién la edita: el operador de la plataforma** (decidido 2026-11-12), por un comando y un procedimiento escrito, coherente con el alta de comercios de la 0002 y con menor superficie de ataque. El editor para el administrador del comercio desde el panel queda como mejora posterior y no exige rehacer el modelo de datos.
5. **Valor por defecto.** Si una empresa no tiene marca cargada, se usa un valor neutro y mínimo, **no** la marca de Raeyz; el diseño propio de Tiendaro se reserva a `app.tiendaro.com`. `instance.config.json` deja de ser la marca de ningún comercio y queda como valor por defecto neutro y de desarrollo local, como ya establece la 0001.
6. **Tiendaro es la plataforma principal de gestión de los comercios** (confirmado por el dueño, 2026-11-12). `app.tiendaro.com` (panel y login) usa la identidad de Tiendaro, no la de un comercio. Esto cumple la decisión 4 de la 0002. Los comercios (Raeyz, FG Herramientas, los futuros) son independientes y cada uno tiene su propio diseño en su dominio comercial.
7. **Raeyz ya tiene su diseño y sigue igual.** Su marca actual se migra a su empresa tal cual, sin cambio visible en `raeyz.com`. FG Herramientas tendrá el suyo, con el mismo mecanismo.
8. **Idioma y moneda** quedan fuera de este alcance: siguen globales por ahora. Si un comercio necesita otros, se decide aparte.

## Seguridad y aislamiento

- La marca es dato de cada empresa: se lee por empresa y no se mezcla entre comercios.
- Los archivos subidos (logo, hero, favicon) se validan por tipo y tamaño y se sirven desde la ruta de la empresa.
- Los colores y tipografías se aceptan solo dentro de una lista o formato validado, para no inyectar CSS arbitrario.
- Las escrituras de marca respetan la autorización por empresa y rol que ya tiene el panel.

## Alternativas consideradas

- **Un deploy o una rama por comercio.** Contradice la decisión 2 de la 0001 (un solo deploy para todas las tiendas).
- **Diseños de página distintos por comercio desde el inicio.** Máxima libertad, pero multiplica el costo de cada cambio y las pruebas. No hay un comercio que hoy lo requiera.
- **Dejar la marca en `instance.config.json`.** Obliga a una instalación por comercio, lo que contradice el principio.

## Tradeoffs

- **A favor:** resuelve el logo de Raeyz en la tienda de FG; cumple las decisiones 3 de la 0001 y 4 de la 0002; mantiene un único código y un único conjunto de pruebas.
- **En contra:** requiere migrar la marca de Raeyz a la base y tocar los ~14 archivos que leen `instance.config.json`; el valor por defecto neutro necesita un diseño aceptable; el comando de operador necesita validaciones propias; la edición por el administrador, si se agrega después, suma permisos y formularios.

## Impacto y orden sugerido

- **No bloquea** el laboratorio de Mercado Pago de FG ni la ADR 0003.
- Orden sugerido al implementar, en pasos pequeños: (1) modelo de datos y lectura por host con valor por defecto neutro; (2) migración de la marca de Raeyz sin cambio visible; (3) consumo en la tienda; (4) panel y login neutros en la plataforma; (5) comando de operador para cargar y actualizar la marca de un comercio.
- Cada paso debe incluir pruebas que verifiquen que dos comercios con marcas distintas no se mezclan.

## Decisiones del dueño

1. ~~¿Editor de marca: operador o administrador del comercio?~~ Resuelto (2026-11-12): operador.
2. ~~¿Aceptás dejar fuera los diseños de página distintos por comercio?~~ Resuelto (2026-11-12): el dueño eligió identidad propia por comercio sobre las mismas páginas; FG tendrá la suya con ese mecanismo.
3. ~~¿Qué marca neutra usa Tiendaro?~~ Resuelto: Tiendaro es la plataforma de gestión y tiene identidad propia en `app.tiendaro.com`. Queda por definir su logo y estilo, que no bloquea nada.
