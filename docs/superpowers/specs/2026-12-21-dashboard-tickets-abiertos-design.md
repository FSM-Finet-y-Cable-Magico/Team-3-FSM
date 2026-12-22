# Tickets abiertos en el dashboard — diseño

Fecha: 21-12-2026 · Módulo: Terreno (FSM) · Ticket: SC-242

## Para qué

El jefe técnico quiere ver desde el dashboard cuántos tickets esperan algo de
él, incluidos los que llegan de las otras áreas (portal, bot, WhatsApp, CRM).
Al hacer clic en la cifra, debe llegar al panel de tickets con esa misma
lista.

## Qué se construye

- **Tarjeta «Tickets Abiertos» en el dashboard** (`/admin/dashboard`):
  - La cifra cuenta los tickets de la empresa en ABIERTO o EN_PROGRESO, de
    cualquier origen.
  - El subtítulo dice cuántos tienen el SLA vencido («2 con SLA vencido»), o
    «SLA al día» si no hay ninguno.
  - Color: rojo si hay alguno con el SLA vencido, naranja si hay abiertos al
    día, gris si no hay ninguno.
  - Al hacer clic lleva a `/admin/tickets?estado=ABIERTO,EN_PROGRESO`.
- **Panel de tickets (`/admin/tickets`)**:
  - El filtro de estado suma la opción «Abiertos y en progreso».
  - El filtro se toma del enlace (`?estado=`). Con un valor que no está en la
    lista se queda en «Todos».

## Reglas

- **Qué cuenta:** ABIERTO y EN_PROGRESO, con la misma traducción que usa el
  panel para los tickets que el portal escribe con su propio vocabulario
  (`filtroEstadoTicket`). Así, un «Escalado» sin OT cuenta igual en la tarjeta
  y en el panel.
- **Lo que no cuenta:** DERIVADO_OT, porque ese ticket ya figura en el
  dashboard como OT y sumarlo lo contaría dos veces.
- **SLA vencido:** misma regla que el panel. Vence en
  `fecha_creacion + categoria.sla_horas`, y una categoría sin SLA nunca vence.
  La regla queda en una sola función que usan el panel y el dashboard.
- **La cifra de la tarjeta y el total del panel filtrado deben coincidir.**
- **Actualización:** la del dashboard, que se recarga cada 60 s y con
  «Actualizar». No se agrega aviso en tiempo real por socket.

## Cómo

- `DashboardService.indicadoresDelDia` devuelve, además,
  `tickets_abiertos: { total, sla_vencido }`. Hace una sola consulta de los
  tickets abiertos con su `sla_horas` y calcula el vencimiento en memoria.
- `TicketsService.listar` acepta `estado` como lista separada por comas: cada
  estado aplica su filtro y se combinan con OR. Un solo estado funciona igual
  que hoy.
- Sin migración.

## Enfoques considerados

1. **Contar ABIERTO y EN_PROGRESO, con el SLA vencido (elegido).** Son los que
   esperan algo del jefe técnico.
2. **Solo ABIERTO.** Es la cifra más corta, pero no muestra lo que quedó a medio
   resolver.
3. **Los tres estados abiertos.** Incluye DERIVADO_OT y lo cuenta dos veces
   junto a las OT.

## Fuera de alcance

- Separar la cifra por origen o por área.
- Una columna o un filtro de origen en el panel.
- Un aviso en tiempo real al llegar un ticket.

## Lo que decide quien construya

La posición exacta de la tarjeta en el dashboard, el ícono y los nombres
internos.
