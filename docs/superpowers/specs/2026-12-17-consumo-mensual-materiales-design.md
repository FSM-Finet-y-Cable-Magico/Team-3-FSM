# Consumo mensual de materiales — diseño

Fecha: 17-12-2026 · Módulo: Terreno (FSM) · Origen: visita a Finet (16-12-2026)

## Para qué

El jefe técnico necesita saber cuánto material comprar para el mes siguiente.
Para eso quiere ver cuánto se gastó en el mes, en particular cable drop,
materiales y equipos ONT instalados, y cuánto se gasta en promedio.

## Qué se construye

Una pantalla nueva, **«Consumo mensual de materiales»**, en
`/admin/reportes/consumo-mensual`. Se entra desde Reportes, junto al «Resumen
diario de materiales». Es para ADMIN y JEFE_TECNICO.

- Selector de mes. Por defecto, el mes en curso.
- **Tabla de materiales** (consumibles de `uso_material_ot`), con una fila por
  material del catálogo:
  - total usado en el mes;
  - promedio por instalación;
  - promedio mensual de los 3 meses cerrados anteriores.
- **Tabla de equipos instalados** (ONT y otros equipos con serie, de
  `cierre_equipos.instalados`), agrupados por tipo de equipo, con las mismas
  tres columnas.
- Un encabezado con el número de OT cerradas en el mes y cuántas son
  instalaciones.

## Reglas de cálculo

- **Qué OT entran:** las de estado COMPLETADA o PENDIENTE_APROBACION. El
  material ya se gastó aunque el cierre no esté aprobado; es el mismo criterio
  del resumen diario (CU-23).
- **Mes de una OT:** el de su `fecha_completada`, como mes calendario en
  America/Santiago.
- **Total del mes:** suma de todas las OT del mes, de cualquier tipo
  (instalación, reparación, retiro…). Para comprar importa todo lo que sale de
  bodega.
- **Promedio por instalación:** lo usado en OT de tipo INSTALACION, dividido por
  el número de instalaciones del mes. Las instalaciones que no usaron ese
  material también cuentan en el divisor. Sin instalaciones en el mes, se
  muestra «—».
- **Promedio mensual:** promedio de los totales de los 3 meses cerrados
  anteriores al mes elegido. Los meses sin ninguna OT cerrada no entran al
  promedio. La pantalla dice de cuántos meses salió («promedio de 1 mes»), y si
  no hay ninguno muestra «—». Esto importa porque la marcha blanca empezó el
  4-12-2026: hasta marzo de 2027 habrá menos de 3 meses con datos.
- **Equipos:** cada serie de `cierre_equipos.instalados` se cruza con
  `unidad_equipo.numero_serie` para obtener el nombre del `tipo_equipo`. Una
  serie que no esté en `unidad_equipo` se agrupa como «Sin identificar». Solo se
  cuentan los instalados; los retirados no son compra.
- **Nombres y unidades:** se usan los nombres del catálogo tal cual, sin buscar
  «drop» por nombre, y las cantidades se muestran tal como las registró el
  técnico. La base no guarda la unidad de medida.
- **Empresa:** la del usuario. Un ADMIN puede pedir otra con `empresa`, igual
  que en el resto de reportes.

## Cómo

- Endpoint nuevo, `GET /reportes/materiales/mensual?mes=YYYY-MM&empresa=`, en
  `ReportesController`. Devuelve JSON. Un `mes` mal formado da 400.
- El cálculo va en `ReportesService`, con una consulta por rango de 4 meses (el
  elegido más los 3 anteriores) y la agrupación en memoria. Se calcula al
  consultar.
- Sin migración y sin tocar tablas de otros módulos: solo se lee
  `tipo_equipo` y `unidad_equipo`.

## Enfoques considerados

1. **Pantalla nueva con su endpoint (elegido).** Es lo más rápido de llevar a
   la VPS y no toca los reportes existentes.
2. **Sumarlo al reporte mensual que ya existe (RF-39).** Ganaría PDF y Excel,
   pero ese reporte es del mes cerrado anterior y no del mes en curso, y habría
   que tocar tres formatos.
3. **Tabla de resumen mensual.** Necesita migración en la base compartida, que
   depende de Benja, y el volumen de OT no lo justifica.

## Fuera de alcance

- Exportar a Excel o PDF (mejora posterior).
- Proyectar la compra o compararla con el stock de bodega: el stock es de
  Inventario.
- Convertir unidades o buscar materiales por nombre.

## Lo que decide quien construya

La forma exacta del JSON, los nombres internos y el diseño visual, siguiendo el
estilo de la pantalla del resumen diario.
