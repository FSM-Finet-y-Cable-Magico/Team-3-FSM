# Consumo mensual de materiales Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pantalla «Consumo mensual de materiales» con total del mes, promedio por instalación y promedio mensual de los 3 meses anteriores, para materiales y equipos instalados (SC-240).

**Architecture:** El cálculo es una función pura en `backend/src/reportes/consumo-mensual.ts` (agrupación y promedios). `ReportesService.consumoMensual` hace dos lecturas (OT de 4 meses y tipos de equipo por serie) y le pasa los datos. Un endpoint nuevo `GET /reportes/materiales/mensual` y una página SvelteKit nueva lo muestran.

**Tech Stack:** NestJS + Prisma 7 (Jest ESM), SvelteKit 2 + Svelte 5 + Tailwind, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-17-consumo-mensual-materiales-design.md`

## Global Constraints

- Sin migración ni cambios a `schema.prisma`. Solo lectura de `orden_trabajo`, `uso_material_ot`, `tipo_equipo`, `unidad_equipo`.
- Estados que entran: `['COMPLETADA', 'PENDIENTE_APROBACION']`. Mes de una OT: el de `fecha_completada` en `ZONA_OPERACION` (America/Santiago).
- Roles: `@Roles('ADMIN', 'JEFE_TECNICO')`. Empresa: `empresaDe(user, empresa)` del controlador.
- Texto visible en español neutro con tildes, trato de «usted». Identificadores sin tildes.
- Commits sin trailer `Co-Authored-By`.
- Tests backend: `node --experimental-vm-modules node_modules/jest/bin/jest.js <archivo>` desde `fsm/backend`.

## Review Focus

1. OT cerrada a las 23:30 del último día del mes, hora de Chile (ya es el día 1 en UTC): debe contar en el mes de Chile. Test en Task 1 y Task 2.
2. Cambio de horario: el 1 de mayo Chile está en UTC-4 y el 1 de abril en UTC-3; el rango del mes debe usar el offset de cada borde. Test en Task 1.
3. `cierre_equipos` null, sin `instalados`, o con solo `retirados`: no rompe y no cuenta retirados. Test en Task 1.
4. `cantidad` llega como Decimal (string): se suma como número. Test en Task 1.
5. Material usado solo en meses anteriores: aparece con total 0 y su promedio mensual, porque igual hay que comprarlo. Test en Task 1.

---

### Task 1: Cálculo puro del consumo mensual

**Files:**
- Create: `fsm/backend/src/reportes/consumo-mensual.ts`
- Test: `fsm/backend/src/reportes/consumo-mensual.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface OtConsumo {
    fecha_completada: Date;
    tipo_ot: string;
    estado: string;
    materiales: { cantidad: unknown; tipo_equipo: { nombre: string } | null }[];
    /** Series de cierre_equipos.instalados ya resueltas a nombre de tipo, o null si no está en inventario. */
    equipos: (string | null)[];
  }
  export interface FilaConsumo {
    nombre: string;
    total_mes: number;
    promedio_por_instalacion: number | null;
    promedio_mensual: number | null;
  }
  export interface ConsumoMensual {
    mes: string;                  // 'YYYY-MM'
    total_ot: number;
    instalaciones: number;
    pendientes_aprobacion: number;
    meses_promedio: number;       // 0..3, meses anteriores con al menos una OT
    materiales: FilaConsumo[];
    equipos: FilaConsumo[];
  }
  export const MESES_PROMEDIO = 3;
  export function validarMes(mes: string): { y: number; m: number }   // lanza BadRequestException('Mes inválido: se espera YYYY-MM')
  export function mesActual(ahora: Date, zona?: string): string        // 'YYYY-MM' en la zona
  export function rangoMesOperacion(y: number, m: number, zona?: string): { desde: Date; hasta: Date } // [1° del mes, 1° del siguiente) en la zona
  export function mesDe(fecha: Date, zona?: string): string           // 'YYYY-MM' en la zona
  export function mesesAnteriores(y: number, m: number, n: number): string[] // ['YYYY-MM', ...] del más reciente al más antiguo
  export function calcularConsumo(mes: string, ots: OtConsumo[]): ConsumoMensual
  ```
- `rangoMesOperacion` usa `instanteDesdePared` de `common/utils/dia-habil.util.ts`.

- [ ] **Step 1: Escribir los tests que fallan** en `consumo-mensual.spec.ts`:
  - `validarMes('2026-12')` → `{ y: 2026, m: 12 }`; `'2026-13'`, `'12-2026'`, `'2026-1'` lanzan con «YYYY-MM».
  - `rangoMesOperacion(2026, 12)` → `desde 2026-12-01T03:00:00.000Z`, `hasta 2027-01-01T03:00:00.000Z`.
  - `rangoMesOperacion(2026, 4)` → `desde 2026-04-01T03:00:00.000Z`, `hasta 2026-05-01T04:00:00.000Z` (cambio de horario, Review Focus 2).
  - `mesDe(new Date('2027-01-01T02:30:00Z'))` → `'2026-12'` (Review Focus 1).
  - `mesesAnteriores(2027, 1, 3)` → `['2026-12', '2026-11', '2026-10']`.
  - `mesActual(new Date('2027-01-01T02:30:00Z'))` → `'2026-12'`.
  - `calcularConsumo('2026-12', ots)` con: dos INSTALACION de diciembre (una con 80 y otra con 100 de «Cable drop», `cantidad` como string `'80'`/`'100'`; una con equipos `['ONT ZTE']`, la otra con `['ONT ZTE', null]`), una REPARACION de diciembre en PENDIENTE_APROBACION con 20 de «Cable drop» y equipos `['ONT ZTE']`, y una INSTALACION de noviembre con 60 de «Cable drop» y 10 de «Conector SC/APC». Espera:
    - `total_ot 3`, `instalaciones 2`, `pendientes_aprobacion 1`, `meses_promedio 1`.
    - materiales: `{ nombre: 'Cable drop', total_mes: 200, promedio_por_instalacion: 90, promedio_mensual: 60 }` y `{ nombre: 'Conector SC/APC', total_mes: 0, promedio_por_instalacion: 0, promedio_mensual: 10 }` (Review Focus 4 y 5), en ese orden.
    - equipos: `{ nombre: 'ONT ZTE', total_mes: 3, promedio_por_instalacion: 1, promedio_mensual: 0 }` y `{ nombre: 'Sin identificar', total_mes: 1, promedio_por_instalacion: 0.5, promedio_mensual: 0 }`. El promedio mensual es `0` y no null: noviembre tuvo OT cerradas, así que es un mes con datos aunque no instaló equipos.
  - Sin instalaciones en el mes: `promedio_por_instalacion` null. Sin meses anteriores con OT: `meses_promedio 0` y `promedio_mensual` null.
  - Material sin `tipo_equipo` → nombre «Sin identificar».
  - Promedios redondeados a 2 decimales (`100/3` → `33.33`).
  - Orden de filas: `total_mes` desc, luego `promedio_mensual` desc (null al final), luego nombre.
- [ ] **Step 2: Correr y ver que falla** — `node --experimental-vm-modules node_modules/jest/bin/jest.js src/reportes/consumo-mensual.spec.ts`. Expected: FAIL, no encuentra el módulo.
- [ ] **Step 3: Implementar** `consumo-mensual.ts`. Una OT de un mes que no es el elegido ni uno de los 3 anteriores se ignora. `mesDe` usa `Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' })`.
- [ ] **Step 4: Correr y ver que pasa.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat(reportes): cálculo del consumo mensual de materiales y equipos [sc-240]`

### Task 2: Servicio y endpoint

**Files:**
- Modify: `fsm/backend/src/reportes/reportes.service.ts` (método nuevo después de `resumenMateriales`)
- Modify: `fsm/backend/src/reportes/reportes.controller.ts` (endpoint después de `materiales`)
- Test: `fsm/backend/src/reportes/consumo-mensual.service.spec.ts`
- Test: `fsm/backend/test/ordenes.e2e-spec.ts` (describe nuevo de roles)

**Interfaces:**
- Consumes: todo lo de Task 1.
- Produces: `ReportesService.consumoMensual(id_empresa: number, mes?: string, ahora = new Date()): Promise<ConsumoMensual>` y `GET /reportes/materiales/mensual?mes=YYYY-MM&empresa=`.

- [ ] **Step 1: Tests del servicio que fallan** (mock `orden_trabajo.findMany` y `unidad_equipo.findMany`, mismo estilo que `materiales-diario.spec.ts`):
  - `consumoMensual(1, '2026-12')` consulta `orden_trabajo.findMany` con `where` igual a `{ id_empresa: 1, estado: { in: ['COMPLETADA', 'PENDIENTE_APROBACION'] }, fecha_completada: { gte: 2026-09-01T03:00:00.000Z, lt: 2027-01-01T03:00:00.000Z } }`.
  - Con una OT cuyo `cierre_equipos` es `{ instalados: [{ numero_serie: 'ZTE1' }, { numero_serie: 'X9' }], retirados: [{ numero_serie: 'OLD' }] }`, consulta `unidad_equipo.findMany` con `numero_serie: { in: ['ZTE1', 'X9'] }` (sin `OLD`), y si solo vuelve `ZTE1 → 'ONT ZTE'` el resultado tiene equipos `ONT ZTE: 1` y `Sin identificar: 1` (Review Focus 3).
  - Con `cierre_equipos: null` no llama a `unidad_equipo.findMany`.
  - Sin `mes`, con `ahora = 2027-01-01T02:30:00Z`, devuelve `mes: '2026-12'` (Review Focus 1).
  - `'2026-13'` lanza 400.
- [ ] **Step 2: Correr y ver que falla.** Expected: FAIL, `consumoMensual is not a function`.
- [ ] **Step 3: Implementar** `consumoMensual`. El rango va del 1° del 3er mes anterior al 1° del mes siguiente al elegido (`rangoMesOperacion` de ambos bordes). `select`: `fecha_completada`, `tipo_ot`, `estado`, `cierre_equipos`, `materiales: { select: { cantidad, tipo_equipo: { select: { nombre } } } }`. `unidad_equipo.findMany({ where: { numero_serie: { in } }, select: { numero_serie, tipo_equipo: { select: { nombre } } } })`. Una OT con `fecha_completada` null se descarta.
- [ ] **Step 4: Endpoint** `@Roles('ADMIN', 'JEFE_TECNICO') @Get('materiales/mensual')` → `this.reportes.consumoMensual(this.empresaDe(user, empresa), mes)`.
- [ ] **Step 5: Test e2e de roles que falla**, en `ordenes.e2e-spec.ts`: TECNICO → 403; JEFE_TECNICO → 200 con `mes` en el cuerpo; `mes=2026-13` → 400. Si el mock de Prisma no tiene `orden_trabajo.findMany` o `unidad_equipo.findMany`, agregarlos devolviendo `[]`.
- [ ] **Step 6: Correr unit + e2e.** `npm test` y `npm run test:e2e`. Expected: todo PASS.
- [ ] **Step 7: Commit** — `feat(reportes): endpoint GET /reportes/materiales/mensual [sc-240]`

### Task 3: Pantalla

**Files:**
- Modify: `fsm/frontend/src/lib/api/reportes.api.ts`
- Create: `fsm/frontend/src/routes/admin/reportes/consumo-mensual/+page.svelte`
- Modify: `fsm/frontend/src/routes/admin/reportes/+page.svelte` (enlace junto al del resumen diario, línea ~118)
- Test: `fsm/frontend/test/flujos.spec.ts` (después del test CU-23)

**Interfaces:**
- Consumes: JSON `ConsumoMensual` de Task 2.
- Produces: `consumoMensual(token: string, mes?: string): Promise<ConsumoMensual>` y los tipos `FilaConsumo`, `ConsumoMensual` en `reportes.api.ts`.

- [ ] **Step 1: Test Playwright que falla**: con la ruta `/api/reportes/materiales/mensual*` mockeada (mes `'2026-12'`, `total_ot 3`, `instalaciones 2`, `pendientes_aprobacion 1`, `meses_promedio 1`, materiales `Cable drop 200 / 90 / 60`, equipos `ONT ZTE 3 / 1 / null`), el admin entra a `/admin/reportes`, sigue el enlace «Consumo mensual de materiales →» y ve:
  - la fila `Cable drop` con `200`, `90` y `60`;
  - la fila `ONT ZTE` con `3`, `1` y `—`;
  - el texto «Promedio mensual de 1 mes anterior con datos.»;
  - el texto «Incluye 1 cierre que espera aprobación».
  - Al cambiar «Mes» a `2026-11`, la última petición lleva `mes=2026-11`.
- [ ] **Step 2: Correr y ver que falla** — `npx playwright test test/flujos.spec.ts -g "SC-240"` desde `fsm/frontend`. Expected: FAIL, no encuentra el enlace.
- [ ] **Step 3: Implementar** API, página y enlace. La página sigue el estilo de `admin/reportes/materiales/+page.svelte`: `<input type="month">` con etiqueta «Mes», encabezado «{n} OT cerradas en {mes}, {k} instalaciones.», dos tablas («Materiales» y «Equipos instalados») con columnas «Material/Equipo», «Total del mes», «Promedio por instalación», «Promedio mensual». Números con `toLocaleString('es-CL', { maximumFractionDigits: 2 })`; null como «—». Nota bajo las tablas: con `meses_promedio > 0`, «Promedio mensual de {n} mes(es) anterior(es) con datos.»; con 0, «Aún no hay meses anteriores con datos para el promedio mensual.». Mensaje si la tabla está vacía: «No se registraron materiales en el período.» / «No se instalaron equipos en el período.».
- [ ] **Step 4: Correr test, `npm run check` y `npm run build`.** Expected: PASS, 0 errores.
- [ ] **Step 5: Commit** — `feat(reportes): pantalla de consumo mensual de materiales [sc-240]`
