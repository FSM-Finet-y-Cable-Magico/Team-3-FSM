# Tickets abiertos en el dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tarjeta «Tickets Abiertos» en el dashboard (ABIERTO + EN_PROGRESO, con cuántos tienen el SLA vencido) que lleva al panel de tickets ya filtrado (SC-242).

**Architecture:** La regla del SLA vencido pasa a una función pura en `tickets.constants.ts`, que usan el panel y el dashboard. `TicketsService.listar` acepta varios estados separados por coma. `DashboardService.indicadoresDelDia` suma `tickets_abiertos`. En el frontend, una StatCard nueva y el panel de tickets lee el filtro de la URL.

**Tech Stack:** NestJS + Prisma 7 (Jest ESM), SvelteKit 2 + Svelte 5, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-dashboard-tickets-abiertos-design.md`

## Global Constraints

- Sin migración ni cambios a `schema.prisma`.
- Estados contados: `ABIERTO` y `EN_PROGRESO`, siempre con `filtroEstadoTicket` (traduce «Escalado» del portal).
- Enlace de la tarjeta: `/admin/tickets?estado=ABIERTO,EN_PROGRESO`.
- Texto visible en español neutro con tildes; identificadores sin tildes. Commits sin trailer `Co-Authored-By`.
- Tests backend: `node --experimental-vm-modules node_modules/jest/bin/jest.js <archivo>` desde `fsm/backend`.

## Review Focus

1. Ticket «Escalado» del portal sin OT y sin asignar: cuenta en la tarjeta y aparece en el panel filtrado. Test en Task 1.
2. Categoría sin `sla_horas`: nunca cuenta como vencida. Test en Task 1.
3. `?estado=` con un valor fuera de la lista (`?estado=FOO`): el panel queda en «Todos» y no manda el filtro. Test en Task 2.
4. `estado=ABIERTO,EN_PROGRESO` en el backend con espacios o en minúsculas (`abierto, en_progreso`): mismo resultado. Test en Task 1.
5. Tickets de otra empresa: no cuentan. Test en Task 1 (el `where` lleva `id_empresa`).

---

### Task 1: Backend — regla del SLA, filtro por varios estados y contador del dashboard

**Files:**
- Modify: `fsm/backend/src/tickets/tickets.constants.ts` (funciones nuevas junto a `filtroEstadoTicket`)
- Modify: `fsm/backend/src/tickets/tickets.service.ts` (`listar` y `aVista`)
- Modify: `fsm/backend/src/dashboard/dashboard.service.ts` (`indicadoresDelDia`)
- Test: `fsm/backend/src/tickets/tickets-estado-externo.spec.ts`
- Test: `fsm/backend/src/dashboard/tickets-abiertos.spec.ts` (nuevo)

**Interfaces:**
- Produces:
  ```ts
  // tickets.constants.ts
  export const ESTADOS_TICKET_PENDIENTES: EstadoTicket[] = ['ABIERTO', 'EN_PROGRESO'];
  /** `estado` puede ser una lista separada por coma; cada uno con filtroEstadoTicket, combinados con OR. */
  export function filtroEstadosTicket(estados: string): Prisma-compatible where
  /** Vence en fecha_creacion + sla_horas; sin SLA nunca vence. */
  export function venceTicket(fecha_creacion: Date, sla_horas: number | null): Date | null
  export function slaVencido(fecha_creacion: Date, sla_horas: number | null, ahora: Date): boolean
  ```
  - `indicadoresDelDia(id_empresa, ahora = new Date())` devuelve además `tickets_abiertos: { total: number; sla_vencido: number }`.

- [ ] **Step 1: Tests que fallan.**
  - En `tickets-estado-externo.spec.ts`:
    - `filtroEstadosTicket('ABIERTO')` es igual a `filtroEstadoTicket('ABIERTO')`.
    - `filtroEstadosTicket('abierto, en_progreso')` es igual a `{ OR: [filtroEstadoTicket('ABIERTO'), filtroEstadoTicket('EN_PROGRESO')] }` (Review Focus 4).
    - `slaVencido(t0, 4, t0 + 4h + 1ms)` es true; `slaVencido(t0, 4, t0 + 4h)` es false; `slaVencido(t0, null, t0 + 1000h)` es false (Review Focus 2).
  - En `dashboard/tickets-abiertos.spec.ts` (mismo armado de módulo que `dashboard.service.spec.ts`, con `ticket.findMany` mockeado):
    - El `where` de `ticket.findMany` es `{ id_empresa: 1, OR: [filtroEstadoTicket('ABIERTO'), filtroEstadoTicket('EN_PROGRESO')] }` (Review Focus 1 y 5).
    - Con tres tickets, uno con SLA de 4 h creado hace 5 h, otro con SLA de 24 h creado hace 1 h y otro sin SLA creado hace 100 h, `tickets_abiertos` es `{ total: 3, sla_vencido: 1 }`.
- [ ] **Step 2: Correr y ver que fallan.** Expected: FAIL (funciones inexistentes, `tickets_abiertos` undefined).
- [ ] **Step 3: Implementar.**
  - Las funciones de `tickets.constants.ts`.
  - `aVista` usa `venceTicket` y `slaVencido`, sin cambiar lo que devuelve.
  - `listar` usa `filtroEstadosTicket`.
  - `indicadoresDelDia` suma al `Promise.all` un `ticket.findMany({ where, select: { fecha_creacion: true, categoria: { select: { sla_horas: true } } } })`.
- [ ] **Step 4: Correr los tests, toda la suite unit, `tsc` y la e2e.** Expected: todo PASS. Si el mock de la e2e no tiene `ticket.findMany`, agregarlo devolviendo `[]`.
- [ ] **Step 5: Commit** — `feat(dashboard): contador de tickets abiertos y en progreso con SLA vencido [sc-242]`

### Task 2: Frontend — tarjeta y panel filtrado desde la URL

**Files:**
- Modify: `fsm/frontend/src/lib/api/dashboard.api.ts` (tipo `tickets_abiertos`)
- Modify: `fsm/frontend/src/routes/admin/dashboard/+page.svelte` (StatCard nueva)
- Modify: `fsm/frontend/src/routes/admin/tickets/+page.svelte` (opción del filtro y lectura de `?estado=`)
- Test: `fsm/frontend/test/flujos.spec.ts` (después de los tests de tickets CU-29/30)

**Interfaces:**
- Consumes: `tickets_abiertos: { total, sla_vencido }` de Task 1, y `GET /api/tickets?estado=ABIERTO,EN_PROGRESO`.

- [ ] **Step 1: Test Playwright que falla** («SC-242»):
  - Con `/api/dashboard*` mockeado (indicadores completos y `tickets_abiertos: { total: 7, sla_vencido: 2 }`), el admin ve la tarjeta «Tickets Abiertos» con `7` y «2 con SLA vencido».
  - Al hacer clic, la URL termina en `/admin/tickets?estado=ABIERTO,EN_PROGRESO`, la petición a `/api/tickets` lleva `estado=ABIERTO,EN_PROGRESO` y el select «Estado» muestra «Abiertos y en progreso».
  - Un segundo test: `/admin/tickets?estado=FOO` deja el select en «Todos» y la petición va sin `estado` (Review Focus 3).
  - Un tercero: con `sla_vencido: 0` la tarjeta dice «SLA al día».
- [ ] **Step 2: Correr y ver que falla** — `npx playwright test test/flujos.spec.ts -g "SC-242"` desde `fsm/frontend`. Expected: FAIL, no encuentra la tarjeta.
- [ ] **Step 3: Implementar.**
  - La StatCard va en la fila 1, que pasa a 5 columnas en `lg`.
  - Su color es `red` si `sla_vencido > 0`, `orange` si `total > 0` y `gray` si no.
  - Lleva `clickable` y `href`.
  - En el panel, el select suma `<option value="ABIERTO,EN_PROGRESO">Abiertos y en progreso</option>`. El valor inicial sale de `page.url.searchParams.get('estado')` si es una de las opciones, y si no queda en `''`.
- [ ] **Step 4: Correr test, `npm run check`, `npm run build` y la suite Playwright completa.** Expected: PASS; solo fallan los 4 tests que ya fallan en `main`.
- [ ] **Step 5: Commit** — `feat(dashboard): tarjeta de tickets abiertos que lleva al panel filtrado [sc-242]`
