# Reagendar la fecha de una OT

Fecha: 17-12-2026. Origen: sugerencia recogida en la visita a FiNet.

## Por qué

A veces el técnico no alcanza a llegar a la hora programada, o el cliente llama para avisar que no estará. Hoy la fecha programada de una OT (`fecha_programada`, el «bloque horario») se define solo al crearla o en la primera asignación, y después no se puede mover. Después de un «Cliente ausente», el botón «Reintentar visita» devuelve la OT a ASIGNADA con la fecha vieja, que ya pasó.

El jefe técnico necesita cambiar desde el sistema la fecha en que el técnico irá al hogar del cliente, y que quede registro de por qué.

## Objetivos

- El ADMIN o el JEFE_TECNICO cambia la fecha programada de una OT en PENDIENTE, ASIGNADA o PENDIENTE_CLIENTE_AUSENTE.
- Cada reagendamiento queda registrado con:
  - la fecha anterior y la nueva;
  - el motivo y un comentario;
  - quién lo hizo y cuándo.
- Ese registro se ve en el historial de la OT.
- Una OT en cliente ausente se reagenda con una fecha nueva y vuelve a ASIGNADA.

## Fuera de alcance

- **Cambiar el técnico en el mismo paso:** reasignar técnico sigue siendo una acción aparte. Lo decidió el usuario.
- **Avisar automáticamente al cliente:** el jefe coordinó con él por teléfono.
- **Que el técnico reagende por su cuenta:** pide el cambio por teléfono, como hoy.
- **Reagendar una OT EN_CURSO:** el técnico ya está en terreno.

## Que no debe pasar

- Que quede un aviso de mantención programado con la fecha vieja.
- Que la fecha se guarde o se muestre corrida por la zona horaria.

## Enfoque elegido

**Sin migración** (elegido por el usuario).

Cada reagendamiento escribe:
- una fila en `historial_ot`, con una observación legible que aparece sola en el historial del detalle de la OT;
- una fila en `log_auditoria`, acción `REAGENDAR_OT`, con `valor_anterior` y `valor_nuevo` estructurados (fecha y motivo).

Así sube a la VPS sin tocar `finet_global_validacion`.

**Descartado: tabla propia `reagendamiento_ot`.** Daba reportes más directos, pero exige una migración y un permiso que el administrador de la base aplica a mano, a cambio de reportes que hoy nadie pidió. Si se piden más adelante, la auditoría ya tiene los datos estructurados para migrarlos.

## Diseño

### API

`PATCH /api/ordenes/:id/reagendar`, con `@Roles('ADMIN', 'JEFE_TECNICO')` y acotado a la empresa del usuario.

```json
{ "fecha_programada": "2026-12-19T18:00:00.000Z", "motivo": "CLIENTE_NO_PUEDE", "comentario": "Llamó, no estará el jueves" }
```

**Motivos** (valor en la API → texto en pantalla):

| Valor | Texto |
|---|---|
| `TECNICO_NO_PUEDE` | Técnico no puede asistir |
| `CLIENTE_NO_PUEDE` | Cliente no estará |
| `CLIENTE_AUSENTE` | Cliente ausente |
| `OTRO` | Otro |

**Comentario:** hasta 500 caracteres. Es obligatorio con `OTRO` y opcional en los demás motivos.

**Validaciones:**

| Caso | Respuesta |
|---|---|
| La OT no existe en la empresa | 404 |
| El estado no es PENDIENTE, ASIGNADA ni PENDIENTE_CLIENTE_AUSENTE | 400, con el estado actual |
| La fecha nueva no es futura | 400 |
| La fecha nueva es igual a la actual | 400 |

**Efecto, en una sola transacción:**

1. Se actualiza `fecha_programada`.
2. Si la OT estaba en PENDIENTE_CLIENTE_AUSENTE:
   - pasa a ASIGNADA con el mismo técnico;
   - se limpia `obs_cliente_ausente`, como hace hoy «Reintentar visita».
3. Se crea la fila en `historial_ot`:
   - `estado_anterior` y `estado_nuevo` reales;
   - la observación lleva el formato «Reagendada del 17-12-2026 10:00 al 19-12-2026 15:00 · Cliente no estará · comentario».
   - Las horas van en `America/Santiago` (`ZONA_OPERACION`).
4. Se crea la fila en `log_auditoria` con la acción `REAGENDAR_OT`.
5. Se anulan los avisos de mantención programados de la OT (`log_notificacion` con estado `PROGRAMADO`). Quedaron calculados para la fecha vieja.

Después del commit:
- se emite `OT_ACTUALIZADA` por el gateway del dashboard;
- se responde con el detalle de la OT y `avisos_anulados: n`.

### Pantalla: detalle de OT (`/admin/ot/[id]`)

**Botón «Reagendar»** para ADMIN y JEFE_TECNICO:
- En PENDIENTE y en ASIGNADA, junto a las acciones que ya existen.
- En PENDIENTE_CLIENTE_AUSENTE, reemplaza a «Reintentar visita» del jefe.
- El técnico conserva su propio «Reintentar visita»; no se toca.

**Modal:**

```
┌ Reagendar OT #10 ───────────────────────────────┐
│ Fecha actual: 17-12-2026 10:00                  │
│ Nueva fecha:  [día] [mes] [año]  [hora]         │
│ Motivo:       [Cliente no estará          ▾]    │
│ Comentario:   [                              ]  │
│                          [Cancelar] [Reagendar] │
└─────────────────────────────────────────────────┘
```

- Los campos de fecha y hora son los mismos de «Nueva OT». La construcción de la fecha se reutiliza en un helper común.
- Si hubo avisos anulados, al terminar se muestra: «La OT tenía un aviso de mantención programado; se anuló porque era para la fecha anterior. Vuelva a programarlo».
- El historial ya visible en el detalle muestra cada reagendamiento sin cambios adicionales.

### Técnico

No se agrega nada. Su lista en `/terreno` ya se ordena por `fecha_programada` y muestra la fecha nueva al recargar o con el tiempo real del dashboard.

## Efectos sobre lo existente

- **RF-09 (más de 30 días sin reagendar):** al reagendar desde cliente ausente, la OT sale de ese estado y la alerta se apaga. Es correcto.
- **RF-45 (OT detenidas):** su reloj se mide desde el último movimiento del historial, y el reagendamiento lo reinicia. Es correcto, porque una OT reagendada no está detenida.

## Zona horaria: verificar antes de desplegar

`fecha_programada` es `timestamptz`, y el adaptador de Prisma lee ese tipo sin su desfase (se descubrió en SC-168). Antes de pedir el despliegue hay que comprobar contra un Postgres real con `TimeZone = America/Santiago`:
- que una fecha guardada desde el modal se lee y se muestra igual;
- que coincide con la fecha de una OT creada desde «Nueva OT».

Si no coincide, se corrige antes de subir.

## Para quien construya

- Pruebas primero (TDD), en el estilo de `acciones-rf45.spec.ts`.
- El nombre de los motivos en código, el texto exacto de los mensajes y la ubicación del helper de fechas quedan a su criterio, dentro de lo escrito aquí.
- Trazabilidad: un ticket en Shortcut, en el team Terreno, que el PR enlace.
