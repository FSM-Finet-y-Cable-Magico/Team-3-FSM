# Historial del cliente para el técnico Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** El técnico abre, desde `/terreno`, el detalle de las órdenes anteriores del cliente de una OT suya en curso, con datos recortados (SC-260).

**Architecture:** Ruta nueva `GET /ordenes/historial-cliente/:id_cliente`, solo TECNICO. Una función pura arma la respuesta campo por campo a partir de la fila de Prisma. `historial-fallas` deja de aceptar TECNICO. En el frontend, un componente nuevo reemplaza al `HistorialFallasPanel` en la hoja inferior de terreno.

**Tech Stack:** NestJS + Prisma 7 (Jest ESM), SvelteKit 2 + Svelte 5, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-historial-cliente-tecnico-design.md`

## Global Constraints

- Sin migración. Solo lectura.
- Estados que habilitan el acceso: OT del técnico (`id_tecnico = userId`), del cliente y de su empresa, con estado fuera de `['COMPLETADA', 'PENDIENTE_APROBACION', 'CANCELADA']`. Si no tiene ninguna: 403 `'Solo puede ver el historial de clientes con una OT suya en curso'`.
- Órdenes listadas: `estado in ['COMPLETADA', 'PENDIENTE_APROBACION']`, `take: 20`, orden `fecha_completada desc, id_ot desc`.
- La respuesta nunca incluye: RUT, teléfono, `llamada`, `ticket`, `historial`, `faltantes`, ni la fila completa.
- Texto visible en español neutro con tildes; identificadores sin tildes. Commits sin trailer `Co-Authored-By`.

## Review Focus

1. Un técnico pide el historial de un cliente con el que no tiene OT en curso (o solo tiene OT terminadas): 403. Test en Task 1.
2. `cierre_equipos` null, sin `reparacion`, o con forma vieja (`instalados` que no es arreglo, entrada sin `numero_serie`): la respuesta sale igual, sin 500. Test en Task 1.
3. La respuesta no filtra campos sensibles aunque Prisma los traiga: se arma campo por campo. Test en Task 1 (`Object.keys` exacto).
4. `potencia_optica_dbm` y `cantidad` llegan como Decimal: salen como número. Test en Task 1.
5. Un técnico ya no puede usar `historial-fallas`: 403. Test e2e en Task 1.

---

### Task 1: Backend

**Files:**
- Create: `fsm/backend/src/ordenes/historial-cliente-tecnico.ts`
- Test: `fsm/backend/src/ordenes/historial-cliente-tecnico.spec.ts`
- Modify: `fsm/backend/src/ordenes/ordenes.service.ts` (método nuevo junto a `historialFallas`)
- Modify: `fsm/backend/src/ordenes/ordenes.controller.ts` (ruta nueva y `@Roles` de `historial-fallas`)
- Test: `fsm/backend/test/ordenes.e2e-spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface EquipoHistorial { numero_serie: string; accion: string | null; con_dano: boolean; diagnostico: string | null }
  export interface OrdenHistorial {
    id_ot: number; tipo_ot: string; estado: string; fecha_completada: string | null;
    tecnico: string | null; categoria_falla: string | null; potencia_optica_dbm: number | null;
    resuelto_remotamente: boolean; observaciones: string | null;
    reparacion: { falla_reportada: string; solucion_aplicada: string; resultado: string } | null;
    equipos_instalados: EquipoHistorial[]; equipos_retirados: EquipoHistorial[];
    materiales: { nombre: string; cantidad: number }[];
    fotos: { url_cloudinary: string; formato: string | null }[];
    comentario: string | null;
  }
  export function aOrdenHistorial(ot: FilaHistorial): OrdenHistorial   // FilaHistorial = la fila del select de Step 3
  // OrdenesService
  historialClienteTecnico(id_cliente: number, user: UsuarioAutenticado): Promise<OrdenHistorial[]>
  ```

- [ ] **Step 1: Tests que fallan** en `historial-cliente-tecnico.spec.ts`:
  - `aOrdenHistorial` con una reparación completa (cierre con `instalados`, `retirados`, `reparacion`, `comentario` y `faltantes`; potencia `'-21.40'`; material con cantidad `'2'`; `tecnico.nombre_completo`). Comprueba:
    - el resultado completo con `toEqual`;
    - `Object.keys` es exactamente la lista de la interfaz (Review Focus 3);
    - no hay `faltantes`;
    - la potencia es `-21.4` y la cantidad `2` (Review Focus 4).
  - `aOrdenHistorial` con `cierre_equipos: null`: `reparacion` null, listas vacías y `comentario` null.
  - Con `cierre_equipos: { instalados: 'x', retirados: [{ accion: 'X' }] }`: listas vacías, sin lanzar (Review Focus 2).
  - Servicio (`OrdenesService` con Prisma mockeado, mismo armado que `reagendar-ot.service.spec.ts`):
    - Sin OT en curso (`orden_trabajo.count` → 0): rechaza con `ForbiddenException` (Review Focus 1). El `where` del `count` es `{ id_cliente: 5, id_empresa: 1, id_tecnico: 7, estado: { notIn: ['COMPLETADA', 'PENDIENTE_APROBACION', 'CANCELADA'] } }`.
    - Con acceso: el `where` de `findMany` es `{ id_cliente: 5, id_empresa: 1, estado: { in: ['COMPLETADA', 'PENDIENTE_APROBACION'] } }`, con `take: 20` y orden `[{ fecha_completada: 'desc' }, { id_ot: 'desc' }]`, y devuelve las filas pasadas por `aOrdenHistorial`.
- [ ] **Step 2: Correr y ver que fallan.** Expected: FAIL (módulo inexistente).
- [ ] **Step 3: Implementar.**
  - El `select` del `findMany` trae `id_ot`, `tipo_ot`, `estado`, `fecha_completada`, `potencia_optica_dbm`, `resuelto_remotamente`, `observaciones`, `cierre_equipos`, `tecnico { nombre_completo }`, `categoria_falla { nombre }`, `materiales { cantidad, tipo_equipo { nombre } }` y `fotos { url_cloudinary, formato }` con `take: MAX_EVIDENCIAS_DETALLE`.
  - La lectura de `cierre_equipos` tolera formas viejas: un arreglo se lee solo si `Array.isArray` y cada entrada tiene `numero_serie` string. `reparacion` se toma solo si sus tres campos son strings.
  - Ruta `@Roles('TECNICO') @Get('historial-cliente/:id_cliente')`.
  - `historial-fallas` pasa a `@Roles('ADMIN', 'JEFE_TECNICO')`.
- [ ] **Step 4: Tests e2e** en `ordenes.e2e-spec.ts`:
  - TECNICO en `GET /api/ordenes/historial-fallas/1` → 403 (Review Focus 5).
  - JEFE_TECNICO en `GET /api/ordenes/historial-cliente/1` → 403.
  - TECNICO sin OT en curso con el cliente → 403.
  - TECNICO con OT en curso → 200 y un arreglo.
  - Agregar al mock `orden_trabajo.count` (filtra por `id_cliente`, `id_tecnico`, `id_empresa` y `estado.notIn` sobre `ordenes`) si no existe.
- [ ] **Step 5: Correr unit, e2e, `tsc` y build.** Expected: todo PASS.
- [ ] **Step 6: Commit** — `feat(ordenes): historial del cliente para el técnico, con datos recortados [sc-260]`

### Task 2: Frontend

**Files:**
- Modify: `fsm/frontend/src/lib/api/historial.api.ts` (tipos `OrdenHistorial` y `obtenerHistorialCliente(token, id_cliente)`)
- Create: `fsm/frontend/src/lib/components/HistorialClienteTecnico.svelte`
- Modify: `fsm/frontend/src/routes/terreno/+page.svelte` (botón y hoja)
- Test: `fsm/frontend/test/flujos.spec.ts`

**Interfaces:**
- Consumes: `OrdenHistorial[]` de Task 1 en `GET /api/ordenes/historial-cliente/:id_cliente`.

- [ ] **Step 1: Test Playwright que falla** («SC-260»). El técnico entra a `/terreno` con la OT de prueba (EN_CURSO, INSTALACION, cliente 1) y la ruta `historial-cliente/1` mockeada con dos órdenes: una REPARACION con reparación, equipo retirado con daño, material, comentario y categoría «Sin señal», y una INSTALACION en PENDIENTE_APROBACION. Comprueba:
  - Toca «Ver historial del cliente» y ve la hoja «Historial del cliente».
  - Ve el aviso «Falla frecuente: Sin señal».
  - Ve las dos órdenes; la que espera aprobación dice «Espera aprobación».
  - Al tocar la reparación ve «cambio de conector», «Resuelto», el número de serie retirado con «con daño», «Conector SC/APC × 2» y el comentario.
  - Al tocarla de nuevo el detalle se oculta.
  - Con un 403 de la ruta, ve el mensaje del servidor.
- [ ] **Step 2: Correr y ver que falla.** Expected: FAIL, no encuentra el botón.
- [ ] **Step 3: Implementar.**
  - El componente recibe `id_cliente`, carga y muestra:
    - la lista: fecha de cierre, tipo y técnico, y el badge de estado;
    - una fila desplegable por orden, como botón con `aria-expanded`;
    - el detalle;
    - el aviso de falla frecuente: la categoría más repetida entre las REPARACION, mostrado solo si aparece en 2 o más.
  - Resultado de la reparación: RESUELTO → «Resuelto», PARCIAL → «Parcial», SIN_SOLUCION → «Sin solución».
  - Sin órdenes: «Este cliente no tiene órdenes anteriores.».
  - En terreno, el botón aparece en toda OT con `cliente.id_cliente` y estado no terminado (ni COMPLETADA, ni PENDIENTE_APROBACION, ni CANCELADA). La hoja cambia su título y su contenido.
- [ ] **Step 4: Correr el test, `npm run check`, `npm run build` y la suite Playwright completa.** Expected: PASS; solo fallan los 4 que ya fallan en `main`.
- [ ] **Step 5: Commit** — `feat(terreno): el técnico abre el detalle de las órdenes anteriores del cliente [sc-260]`
