# Reagendar la fecha de una OT: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** El ADMIN o el JEFE_TECNICO cambia la fecha programada de una OT (PENDIENTE, ASIGNADA o PENDIENTE_CLIENTE_AUSENTE). Cada cambio deja motivo, comentario y fechas en el historial y en la auditoría.

**Architecture:**
- Endpoint nuevo `PATCH /api/ordenes/:id/reagendar` en `OrdenesService`. Una sola transacción escribe:
  - `orden_trabajo`;
  - `historial_ot`;
  - `log_auditoria`;
  - el borrado de `log_notificacion` PROGRAMADO.
- El texto del historial y el catálogo de motivos van en un módulo puro aparte.
- El frontend suma un modal en el detalle de OT y extrae a un helper común el armado de la fecha, que hoy está duplicado.

**Tech Stack:** NestJS + Prisma 7 (Jest ESM), SvelteKit 2 + Svelte 5 + Tailwind, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-17-reagendar-ot-design.md` · Ticket: SC-228 (https://app.shortcut.com/doblepera/story/228)

## Global Constraints

- **Sin migración ni cambios de esquema:** `fsm/backend/prisma/schema.prisma` no se toca.
- **Textos visibles en español neutro, con tildes y de «usted».** Los identificadores de código siguen sin tilde, como en el resto del repo.
- **Motivos, exactos:**
  - `TECNICO_NO_PUEDE` → «Técnico no puede asistir»
  - `CLIENTE_NO_PUEDE` → «Cliente no estará»
  - `CLIENTE_AUSENTE` → «Cliente ausente»
  - `OTRO` → «Otro»
- **Comentario:** hasta 500 caracteres. Es obligatorio, sin contar espacios, con `OTRO`.
- **Horas del historial:** en `ZONA_OPERACION` (`America/Santiago`), con formato `dd-MM-yyyy HH:mm` (24 h).
- **Acción de auditoría:** `REAGENDAR_OT`, con `entidad_afectada` = `'orden_trabajo'`.
- **Gateway:** en `main`, `dashboardGateway.emitirActualizacion` es síncrono. Se llama sin `void` ni `await`, como en `actualizarEstado`.
- **Commits sin el trailer `Co-Authored-By`.** El cuerpo del PR va sin la línea «Generated with Claude Code».
- **Rama:** `feat/reagendar-ot`, que ya existe y tiene el commit del diseño.

## Review Focus

1. **OT en PENDIENTE sin fecha previa** (`fecha_programada` null): se reagenda igual, y el historial dice que no tenía fecha. No debe decir «del - al …» ni romperse. Lo prueban las Tareas 1 y 2.
2. **`OTRO` con un comentario de solo espacios:** responde 400 y no escribe nada. Lo prueba la Tarea 2.
3. **Navegador en otra zona horaria:** el instante enviado es el que eligió el jefe en su reloj local, y el historial lo muestra en hora de Santiago. Lo prueban la Tarea 1 (entrada con `Z`) y la Tarea 4 (`timezoneId`).
4. **Página abierta mientras el técnico pasó la OT a EN_CURSO:** el servidor relee el estado, responde 400 con «EN_CURSO» en el mensaje y no toca nada. Lo prueba la Tarea 2.
5. **Modal con la fecha incompleta:** no se envía la petición y aparece «Indique la nueva fecha y hora». Lo prueba la Tarea 4.

---

### Task 1: Catálogo de motivos y texto del historial

**Files:**
- Create: `fsm/backend/src/ordenes/reagendar-ot.ts`
- Test: `fsm/backend/src/ordenes/reagendar-ot.spec.ts`

**Interfaces:**
- Produces:
  - `MOTIVOS_REAGENDAR: { readonly TECNICO_NO_PUEDE: 'Técnico no puede asistir'; … }`, con `as const`.
  - `type MotivoReagendar = keyof typeof MOTIVOS_REAGENDAR`.
  - `ESTADOS_REAGENDABLES: readonly string[]` = `['PENDIENTE', 'ASIGNADA', 'PENDIENTE_CLIENTE_AUSENTE']`.
  - `ACCION_REAGENDAR = 'REAGENDAR_OT'`.
  - `observacionReagendamiento(anterior: Date | null, nueva: Date, motivo: MotivoReagendar, comentario?: string | null): string`.

- [ ] **Step 1: Escribir el test que falla** (`reagendar-ot.spec.ts`)

```ts
it('arma la observacion con horas de Santiago, motivo y comentario', () => {
  expect(observacionReagendamiento(
    new Date('2026-12-17T13:00:00Z'), new Date('2026-12-19T18:00:00Z'), 'CLIENTE_NO_PUEDE', '  Llamó, no estará  ',
  )).toBe('Reagendada del 17-12-2026 10:00 al 19-12-2026 15:00 · Cliente no estará · Llamó, no estará');
});
it('sin comentario no deja el separador colgando', () => {
  expect(observacionReagendamiento(new Date('2026-12-17T13:00:00Z'), new Date('2026-12-19T18:00:00Z'), 'TECNICO_NO_PUEDE', '   '))
    .toBe('Reagendada del 17-12-2026 10:00 al 19-12-2026 15:00 · Técnico no puede asistir');
});
it('una OT sin fecha previa lo dice', () => {
  expect(observacionReagendamiento(null, new Date('2026-12-19T18:00:00Z'), 'OTRO', 'Coordinado con el cliente'))
    .toBe('Reagendada para el 19-12-2026 15:00 (no tenía fecha) · Otro · Coordinado con el cliente');
});
it('medianoche se escribe 00:00, no 24:00', () => {
  expect(observacionReagendamiento(null, new Date('2026-12-20T03:00:00Z'), 'OTRO', 'x'))
    .toContain('20-12-2026 00:00');
});
```

- [ ] **Step 2: Correrlo y ver que falla**

Run (en `fsm/backend`): `node --experimental-vm-modules node_modules/jest/bin/jest.js src/ordenes/reagendar-ot.spec.ts`
Expected: FAIL, porque no encuentra el módulo `./reagendar-ot.js`.

- [ ] **Step 3: Implementar `reagendar-ot.ts`**

- Formatear con `Intl.DateTimeFormat('es-CL', { timeZone: ZONA_OPERACION, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })`.
- Armar el texto con `formatToParts`, para no depender del separador que traiga ICU.
- Importar `ZONA_OPERACION` de `../common/utils/dia-habil.util.js`.
- El comentario va con `trim()`, y se omite si queda vacío.

- [ ] **Step 4: Correrlo y ver que pasa**

Mismo comando. Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add fsm/backend/src/ordenes/reagendar-ot.ts fsm/backend/src/ordenes/reagendar-ot.spec.ts
git commit -m "feat(ordenes): catalogo de motivos y texto del historial al reagendar"
```

---

### Task 2: `reagendarOT` en el servicio

**Files:**
- Create: `fsm/backend/src/ordenes/dto/reagendar-ot.dto.ts`
- Modify: `fsm/backend/src/ordenes/ordenes.service.ts`. El método nuevo va después de `cambiarPrioridad`, cerca de la línea 520.
- Test: `fsm/backend/src/ordenes/reagendar-ot.service.spec.ts`

**Interfaces:**
- Consumes: lo que produce la Tarea 1; `ESTADO_PROGRAMADO` de `../notificaciones/avisos-mantencion.service.js`.
- Produces:
  - `class ReagendarOtDto { fecha_programada: string; motivo: MotivoReagendar; comentario?: string }`, con estos validadores:
    - `@IsDateString()` en `fecha_programada`;
    - `@IsIn(Object.keys(MOTIVOS_REAGENDAR))` en `motivo`;
    - `@IsOptional() @IsString() @MaxLength(500)` en `comentario`.
  - `OrdenesService.reagendarOT(id_ot: number, dto: ReagendarOtDto, userId: number, id_empresa: number, ahora = new Date()): Promise<detalle & { avisos_anulados: number }>`.
    - `detalle` es lo que devuelve `obtenerDetalle(id_ot, id_empresa)`.

- [ ] **Step 1: Escribir los tests que fallan**

Arnés: el de `acciones-rf45.spec.ts`, con estos cambios:
- `tx` suma `log_auditoria: { create }` y `log_notificacion: { deleteMany }`, que resuelve `{ count: 1 }`.
- `DashboardGateway` usa `{ emitirActualizacion: jest.fn() }`.
- `obtenerDetalle` es privado: se espía con `jest.spyOn(service as any, 'obtenerDetalle').mockResolvedValue({ id_ot: 1 })`.
- Valores comunes:
  - `ahora` = `new Date('2026-12-17T12:00:00Z')`;
  - fecha nueva `'2026-12-19T18:00:00.000Z'`;
  - OT base `{ id_ot: 1, id_empresa: 1, id_tecnico: 4, estado: 'ASIGNADA', fecha_programada: new Date('2026-12-17T13:00:00Z'), obs_cliente_ausente: null }`.

Tests, con sus aserciones:

```ts
it('ASIGNADA: cambia solo la fecha y deja el estado', async () => {
  // reagendarOT(1, { fecha_programada: NUEVA, motivo: 'CLIENTE_NO_PUEDE', comentario: 'Llamó' }, 3, 1, ahora)
  expect(otUpdate.mock.calls[0][0]).toEqual({ where: { id_ot: 1 }, data: { fecha_programada: new Date(NUEVA) } });
  expect(historialCreate.mock.calls[0][0].data).toMatchObject({
    id_ot: 1, id_usuario: 3, estado_anterior: 'ASIGNADA', estado_nuevo: 'ASIGNADA',
    observaciones: 'Reagendada del 17-12-2026 10:00 al 19-12-2026 15:00 · Cliente no estará · Llamó',
  });
});
it('PENDIENTE_CLIENTE_AUSENTE: vuelve a ASIGNADA y limpia la observacion de ausencia', async () => {
  // OT base con estado 'PENDIENTE_CLIENTE_AUSENTE', obs_cliente_ausente: 'No abrió'
  expect(otUpdate.mock.calls[0][0].data).toEqual({ fecha_programada: new Date(NUEVA), estado: 'ASIGNADA', obs_cliente_ausente: null });
  expect(historialCreate.mock.calls[0][0].data).toMatchObject({ estado_anterior: 'PENDIENTE_CLIENTE_AUSENTE', estado_nuevo: 'ASIGNADA' });
});
it('PENDIENTE sin fecha previa se reagenda', async () => {
  // estado 'PENDIENTE', fecha_programada: null → no lanza; la observacion empieza con 'Reagendada para el 19-12-2026 15:00'
});
it('deja la auditoria REAGENDAR_OT con fecha y motivo anterior/nuevo', async () => {
  expect(auditoriaCreate.mock.calls[0][0].data).toMatchObject({
    id_usuario: 3, accion: 'REAGENDAR_OT', entidad_afectada: 'orden_trabajo', id_entidad_afectada: 1,
    valor_anterior: { fecha_programada: '2026-12-17T13:00:00.000Z', estado: 'ASIGNADA' },
    valor_nuevo: { fecha_programada: NUEVA, estado: 'ASIGNADA', motivo: 'CLIENTE_NO_PUEDE', comentario: 'Llamó' },
  });
});
it('anula los avisos de mantencion programados y lo informa', async () => {
  expect(notifDeleteMany).toHaveBeenCalledWith({ where: { id_ot: 1, estado_envio: 'PROGRAMADO' } });
  expect(resultado).toEqual({ id_ot: 1, avisos_anulados: 1 });
});
it('avisa al dashboard despues del commit', async () => {
  expect(emitir).toHaveBeenCalledWith(1, { tipo: 'OT_ACTUALIZADA', id_ot: 1 });
});
it('OT de otra empresa o inexistente: 404 y no escribe', async () => {
  // otFindFirst → null; rejects NotFoundException; otUpdate no llamado
});
it.each(['EN_CURSO', 'COMPLETADA', 'CANCELADA', 'PENDIENTE_APROBACION'])('%s: 400 con el estado actual', async (estado) => {
  // rejects.toThrow(estado); otUpdate no llamado
});
it('fecha pasada o igual a ahora: 400', async () => { /* fecha_programada = ahora.toISOString() */ });
it('fecha igual a la actual: 400', async () => { /* fecha_programada = '2026-12-17T13:00:00.000Z', ahora antes de eso: new Date('2026-12-16T12:00:00Z') */ });
it('OTRO con comentario vacio o de espacios: 400 y no escribe', async () => { /* comentario: '   ' */ });
```

- [ ] **Step 2: Correrlos y ver que fallan**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js src/ordenes/reagendar-ot.service.spec.ts`
Expected: FAIL, porque `service.reagendarOT is not a function`.

- [ ] **Step 3: Implementar el DTO y `reagendarOT`**

Orden:
1. `findFirst({ where: { id_ot, id_empresa } })`; si no está, 404 `'OT no encontrada'`.
2. Si el estado no está en `ESTADOS_REAGENDABLES`: 400 `` `No se puede reagendar una OT en estado ${ot.estado}` ``.
3. Si `motivo === 'OTRO'` y el comentario está vacío: 400 `'Indique el motivo en el comentario'`.
4. Si `nueva <= ahora`: 400 `'La nueva fecha debe ser futura'`.
5. Si es igual a `ot.fecha_programada?.getTime()`: 400 `'La nueva fecha es igual a la actual'`.
6. Transacción:
   - el `update`, con `estado: 'ASIGNADA', obs_cliente_ausente: null` solo si venía de `PENDIENTE_CLIENTE_AUSENTE`;
   - `historial_ot.create`, con `fecha_hora: new Date()`;
   - `log_auditoria.create`;
   - `log_notificacion.deleteMany`. La transacción devuelve su `count`.
7. Después: `emitirActualizacion`, y se devuelve `{ ...(await this.obtenerDetalle(id_ot, id_empresa)), avisos_anulados }`.

- [ ] **Step 4: Correrlos y ver que pasan**

Mismo comando. Expected: todos pasan. Correr también `npm test` en `fsm/backend`; la suite completa sigue verde.

- [ ] **Step 5: Commit**

```bash
git add fsm/backend/src/ordenes/dto/reagendar-ot.dto.ts fsm/backend/src/ordenes/ordenes.service.ts fsm/backend/src/ordenes/reagendar-ot.service.spec.ts
git commit -m "feat(ordenes): reagendar la fecha programada de una OT"
```

---

### Task 3: Ruta HTTP y permisos

**Files:**
- Modify: `fsm/backend/src/ordenes/ordenes.controller.ts`. La ruta va después de `':id/prioridad'`, cerca de la línea 189.
- Modify: `fsm/backend/test/ordenes.e2e-spec.ts`:
  - el doble de Prisma suma `log_notificacion: { deleteMany: jest.fn(async () => ({ count: 0 })) }`;
  - un `describe` nuevo.

**Interfaces:**
- Consumes: `OrdenesService.reagendarOT` y `ReagendarOtDto`, de la Tarea 2.
- Produces: `PATCH /api/ordenes/:id/reagendar`, con `@Roles('ADMIN', 'JEFE_TECNICO')`. Llama a `reagendarOT(+id, dto, user.userId, user.id_empresa)`.

- [ ] **Step 1: Escribir los tests e2e que fallan**

Van en un `describe('Reagendar OT (SC-228)')`. El helper es `reagendar(id, rol, body)`, con `.patch('/api/ordenes/' + id + '/reagendar')`. La fecha futura es `new Date(Date.now() + 2 * 86_400_000).toISOString()`.

```ts
it('el tecnico no reagenda', async () => { await reagendar(4, 'TECNICO', valido()).expect(403); });
it.each(['ADMIN', 'JEFE_TECNICO'])('%s reagenda una OT PENDIENTE de su empresa', async (rol) => {
  await reagendar(4, rol, valido()).expect(200);
});
it('una OT de otra empresa es 404', async () => {
  ordenes[2].estado = 'ASIGNADA'; await reagendar(3, 'JEFE_TECNICO', valido()).expect(404);
});
it('un motivo fuera del catalogo es 400', async () => {
  await reagendar(4, 'JEFE_TECNICO', { ...valido(), motivo: 'LLUVIA' }).expect(400);
});
it('una fecha que no es fecha es 400', async () => {
  await reagendar(4, 'JEFE_TECNICO', { ...valido(), fecha_programada: 'mañana' }).expect(400);
});
it('un comentario de mas de 500 caracteres es 400', async () => {
  await reagendar(4, 'JEFE_TECNICO', { ...valido(), comentario: 'x'.repeat(501) }).expect(400);
});
```

Donde `valido = () => ({ fecha_programada: futura(), motivo: 'CLIENTE_NO_PUEDE', comentario: 'Llamó' })`.

- [ ] **Step 2: Correrlos y ver que fallan**

Run (en `fsm/backend`): `npm run test:e2e -- -t "Reagendar OT"`
Expected: FAIL, con 404 donde se esperaba 200 o 403, porque la ruta no existe.

- [ ] **Step 3: Agregar la ruta al controlador**

- [ ] **Step 4: Correrlos y ver que pasan**

Primero `npm run test:e2e -- -t "Reagendar OT"`, que debe pasar, y después `npm run test:e2e` completo, que debe quedar verde (había 90 tests).

- [ ] **Step 5: Commit**

```bash
git add fsm/backend/src/ordenes/ordenes.controller.ts fsm/backend/test/ordenes.e2e-spec.ts
git commit -m "feat(ordenes): ruta PATCH /ordenes/:id/reagendar para ADMIN y jefe tecnico"
```

---

### Task 4: Modal «Reagendar» en el detalle de OT

**Files:**
- Create: `fsm/frontend/src/lib/utils/bloque-horario.ts`
- Modify: `fsm/frontend/src/routes/admin/ot/nueva/+page.svelte`. `buildBloqueHorario` pasa a usar el helper.
- Modify: `fsm/frontend/src/routes/admin/ot/[id]/+page.svelte`:
  - `buildBloqueAsignar` pasa a usar el helper;
  - se suman el estado del modal, `confirmarReagendar`, los botones y el modal.
- Modify: `fsm/frontend/src/lib/api/ordenes.api.ts`
- Test: `fsm/frontend/test/flujos.spec.ts`

**Interfaces:**
- Consumes: `PATCH /api/ordenes/:id/reagendar`. El body y la respuesta son los de la Tarea 2: el detalle de la OT más `avisos_anulados`.
- Produces:
  - `armarBloqueHorario(dia: string | number, mes: string | number, anio: string | number, hora: string): string | undefined`. Lleva el cuerpo actual de `buildBloqueHorario` con el offset local y devuelve `undefined` si falta un campo o la fecha es inválida.
  - En `ordenes.api.ts`:
    - `type MotivoReagendar`;
    - `MOTIVOS_REAGENDAR: Record<MotivoReagendar, string>`, con los mismos textos;
    - `reagendarOT(token: string, id: number, dto: { fecha_programada: string; motivo: MotivoReagendar; comentario?: string }): Promise<OT & { avisos_anulados: number }>`.

**Pantalla:**
- Botón «Reagendar» para ADMIN y JEFE_TECNICO:
  - en PENDIENTE, debajo de «Asignar técnico»;
  - en ASIGNADA, junto a «Cliente ausente»;
  - en PENDIENTE_CLIENTE_AUSENTE, el jefe ve «Reagendar» en lugar de «Reintentar visita» y conserva «Cancelar OT». El técnico asignado sigue viendo «Reintentar visita».
- El texto de ayuda de cliente ausente, para el jefe: «Reagendar devuelve la OT a ASIGNADA con el mismo técnico y la nueva fecha».
- El modal sigue el patrón de «Cliente ausente»: `role="dialog"`, `aria-labelledby="titulo-reagendar"`. Contiene:
  - el título «Reagendar OT #N»;
  - «Fecha actual: {formatFecha(ot.fecha_programada)}», o «Sin fecha» si no tiene;
  - los campos `#reagendar-dia`, `#reagendar-mes`, `#reagendar-anio` y `#reagendar-hora`, con el marcado de «Nueva OT»;
  - el select `#reagendar-motivo`, con los cuatro textos y sin opción por defecto: «Seleccione motivo»;
  - el textarea `#reagendar-comentario`, con `maxlength={500}`;
  - los botones «Volver» y «Reagendar».
- Validación en la vista, antes de llamar a la API:
  - sin fecha válida: «Indique la nueva fecha y hora»;
  - sin motivo: «Seleccione el motivo»;
  - `OTRO` sin comentario: «Indique el motivo en el comentario».
- Si falla, el error del backend se muestra dentro del modal y lo escrito no se pierde.
- Al terminar bien:
  - se cierra el modal, `ot` se reemplaza con la respuesta y se limpian los campos;
  - si `avisos_anulados > 0`, se muestra con `Alert` el texto del spec: «La OT tenía un aviso de mantención programado; se anuló porque era para la fecha anterior. Vuelva a programarlo».

- [ ] **Step 1: Escribir los tests de Playwright que fallan**

- En `preparar()`:
  - `registro` suma `reagendamientos: [] as any[]` y `avisosAnulados: 0`;
  - una ruta `/\/ordenes\/\d+\/reagendar$/` guarda `req.postDataJSON()` y responde `{ ...ot, estado: 'ASIGNADA', fecha_programada: body.fecha_programada, avisos_anulados: registro.avisosAnulados }`.
- El archivo, o el bloque, usa `test.use({ timezoneId: 'America/Santiago' })`.
- Se entra como admin (`login(page, 'admin')`) y se abre `/admin/ot/1`. Para servir la OT en el estado de cada caso, se sobreescribe `/api/ordenes/1` con `page.route`, como el test de la galería (línea ~189).

```ts
test('el jefe reagenda una OT asignada con fecha, motivo y comentario', async ({ page }) => {
  // OT ASIGNADA con fecha_programada '2026-12-17T13:00:00Z'
  // click 'Reagendar' → dialogo muestra 'Fecha actual: 17-12-2026'
  // llena 19 / 12 / 2026 / 15:00, motivo 'Cliente no estará', comentario 'Llamó'
  // click 'Reagendar' dentro del dialogo
  expect(registro.reagendamientos[0]).toEqual({ fecha_programada: '2026-12-19T18:00:00.000Z', motivo: 'CLIENTE_NO_PUEDE', comentario: 'Llamó' });
  // dialogo oculto
});
test('sin fecha completa no se envia y lo dice', async ({ page }) => {
  // llena solo el dia y el motivo → 'Indique la nueva fecha y hora' visible, registro.reagendamientos vacio
});
test('en cliente ausente el jefe ve Reagendar y no Reintentar visita', async ({ page }) => {
  // OT PENDIENTE_CLIENTE_AUSENTE → getByRole('button', { name: 'Reagendar' }) visible, 'Reintentar visita' count 0
});
test('si se anulo un aviso de mantencion, lo informa', async ({ page }) => {
  // registro.avisosAnulados = 1 → tras reagendar, texto 'se anuló porque era para la fecha anterior' visible
});
```

- [ ] **Step 2: Correrlos y ver que fallan**

Run (en `fsm/frontend`): `npx playwright test -g "reagenda|Reagendar|cliente ausente el jefe|aviso de mantencion"`
Expected: FAIL, porque no encuentra el botón «Reagendar».

- [ ] **Step 3: Implementar el helper, la API, los botones y el modal**

Los dos `build…` existentes quedan como una línea que llama a `armarBloqueHorario`.

- [ ] **Step 4: Correrlos y ver que pasan**

Mismo comando: PASS. Después correr `npx playwright test` completo, que no debe sumar fallas nuevas; las fallas previas se anotan por nombre. Luego `npm run check`, con 0 errores, y `npm run build`, que debe terminar OK.

- [ ] **Step 5: Commit**

```bash
git add fsm/frontend/src/lib/utils/bloque-horario.ts fsm/frontend/src/lib/api/ordenes.api.ts "fsm/frontend/src/routes/admin/ot/nueva/+page.svelte" "fsm/frontend/src/routes/admin/ot/[id]/+page.svelte" fsm/frontend/test/flujos.spec.ts
git commit -m "feat(frontend): reagendar una OT desde su detalle"
```

---

### Task 5: Verificación contra Postgres real y entrega

**Files:** scripts solo en el scratchpad, por ejemplo `scripts/servidor-pg-real.mjs` y `probar-http.mjs` de SC-168. No se suma nada al repo.

- [ ] **Step 1: Levantar una base real**

- Se usa embedded-postgres en el puerto 54330, con la base `fsm_reagendar`.
- La zona horaria se fija con `ALTER DATABASE fsm_reagendar SET timezone = 'America/Santiago'`.
- El esquema se crea con `npx prisma migrate deploy` en `fsm/backend`, con `DATABASE_URL` apuntando a esa base.
- Se siembran una empresa, un usuario JEFE_TECNICO, un TECNICO y un cliente.

- [ ] **Step 2: Levantar el backend compilado contra esa base**

Variables de entorno:
- `DATABASE_URL`, `PORT=3999`, `HOST=127.0.0.1`;
- `JWT_SECRET=solo-prueba-local`, `MONITOREO_FUENTE=mock`;
- `*_ENABLED=false`, `SMARTOLT_API_TOKEN=`.

Se arranca con `node dist/src/main.js`.

- [ ] **Step 3: Probar el viaje de ida y vuelta por HTTP**

1. Crear una OT con `bloque_horario` = `2026-12-22T10:00:00-03:00`.
2. Hacer GET y verificar que `fecha_programada` es `2026-12-22T13:00:00.000Z`.
3. Reagendar a `2026-12-23T15:00:00-03:00`.
4. Hacer GET y verificar `2026-12-23T18:00:00.000Z`.
5. Verificar que el historial dice «del 22-12-2026 10:00 al 23-12-2026 15:00».
6. Leer `log_auditoria` con `psql` o `$queryRaw`.

Si una fecha sale corrida tres horas, se corrige y se suma un test antes de seguir.

- [ ] **Step 4: Probar cliente ausente y avisos**

1. Marcar la OT como cliente ausente y reagendarla. Debe quedar ASIGNADA con `obs_cliente_ausente` en null.
2. Insertar a mano una fila `log_notificacion` PROGRAMADO, reagendar y verificar `avisos_anulados: 1` y que la fila ya no está.

- [ ] **Step 5: Detener solo los procesos propios, por su PID**

- [ ] **Step 6: Suite completa**

En `fsm/backend`:
- `npx tsc --noEmit`;
- `npm run build`;
- `npm test`;
- `npm run test:e2e`.

En `fsm/frontend`:
- `npm run check`;
- `npm run build`.

Todo debe quedar verde, y cualquier falla se reporta por nombre.

- [ ] **Step 7: Entrega, previa confirmación del usuario**

1. Hacer push de `feat/reagendar-ot`.
2. Abrir el PR contra `main` en `FSM-Finet-y-Cable-Magico/Team-3-FSM`:
   - el título y el cuerpo en español;
   - el cuerpo enlaza SC-228 (`[sc-228]`) e indica que el despliegue no tiene migración.
3. Mover SC-228 a In Review.
