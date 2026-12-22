# Historial del cliente para el técnico — diseño

Fecha: 21-12-2026 · Módulo: Terreno (FSM) · Ticket: SC-260

## Para qué

Cuando el técnico va donde un cliente, quiere abrir cada orden anterior y ver
qué se hizo y cómo se resolvió el problema, sin pedírselo al jefe técnico.

## Qué se construye

- **Ruta nueva** `GET /api/ordenes/historial-cliente/:id_cliente`, solo para
  TECNICO y de solo lectura.
- **En `/terreno`**, la tarjeta de cada OT con cliente que el técnico aún no
  termina tiene el botón «Ver historial del cliente». Antes decía «Ver historial
  fallas» y solo aparecía en reparaciones.
  - El botón abre la misma hoja inferior que hoy, con la lista de las órdenes
    anteriores del cliente.
  - Al tocar una orden se despliega su detalle en la misma hoja.

## Qué ve el técnico

Por cada orden, con los datos que guardó el cierre:

- tipo de OT, fecha de cierre, estado y técnico que la hizo;
- categoría de la falla y potencia óptica medida;
- en una reparación: falla reportada, solución aplicada y resultado;
- si se resolvió a distancia;
- equipos instalados y retirados (número de serie, acción y diagnóstico);
- materiales usados (nombre y cantidad) y fotos;
- comentario del cierre y observaciones de la OT.

Sobre la lista se mantiene el aviso «Falla frecuente» que tiene hoy el panel.
Lo calcula la pantalla con la categoría que más se repite entre las
reparaciones de la lista.

**Queda fuera:** RUT y teléfono del cliente, la llamada de cortesía, el detalle
del ticket, el historial de estados (donde van los motivos de rechazo del jefe
técnico) y los equipos faltantes.

## Reglas

- **Acceso:** la ruta responde solo si el técnico tiene hoy una OT asignada con
  ese cliente que no está terminada (ni COMPLETADA, ni PENDIENTE_APROBACION, ni
  CANCELADA), dentro de su empresa. Si no la tiene, responde 403 con un
  mensaje claro. Un cliente de otra empresa también da 403, para no revelar
  que existe.
- **Qué órdenes:** las últimas 20 del cliente en COMPLETADA o
  PENDIENTE_APROBACION, de cualquier tipo, ordenadas por cierre de la más
  reciente a la más antigua. Una que espera aprobación lo dice: el trabajo se
  hizo aunque falte la revisión. Las canceladas no aparecen, porque no se hizo
  nada.
- **Datos recortados en el servidor:** la ruta arma su respuesta campo por
  campo. Nunca devuelve la fila completa de la OT.
- **Se cierra el hueco actual:** `GET /ordenes/historial-fallas/:id_cliente`
  deja de aceptar el rol TECNICO. Lo sigue usando la ficha del cliente del
  administrador, que no cambia.

## Enfoques considerados

1. **Ruta nueva del técnico y panel nuevo en terreno (elegido).** Responde a
   un solo público, con su recorte de datos y su regla de acceso.
2. **Ampliar `historial-fallas`.** Es menos código, pero mezcla en una misma
   respuesta lo que ve el administrador y lo que ve el técnico, que es lo que
   dejó pasar el exceso de datos de hoy.
3. **Abrir `/admin/ot/[id]` al técnico.** Está hecha para escritorio, trae
   acciones del jefe y muestra datos que quedan fuera. Descartada.

## Fuera de alcance

- Paginar más allá de 20 órdenes.
- Que el jefe técnico use esta ruta: él ya tiene la ficha del cliente.
- Cambiar la ficha del cliente del administrador.

## Lo que decide quien construya

Los nombres internos, la forma exacta del JSON y el diseño visual del detalle,
siguiendo el estilo de la hoja actual de terreno.
