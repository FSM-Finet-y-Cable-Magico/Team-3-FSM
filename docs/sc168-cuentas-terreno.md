# SC-168 · Adaptación de Terreno al contrato de cuentas del CRM

El contrato está en el repositorio del CRM: `docs/sc168-terreno-contract.md` (PR #113). Este documento resume cómo lo implementa el FSM, qué necesita la base global antes del despliegue y cómo revisar las cuentas heredadas.

## Qué cambia en el FSM

| Tema | Comportamiento |
|---|---|
| Regla de acceso | Un solo lugar: `fsm/backend/src/auth/acceso-terreno.ts`. Lo usan el login, cada petición HTTP y los paneles en tiempo real. |
| Cuenta gestionada (fila en `g8_usuario_gestion_accesos`) | Vale solo la concesión `TERRENO` (`ADMIN`, `JEFE_TECNICO` o `TECNICO`), con `id_empresa` igual a la empresa base. Sin concesión no entra, aunque sea Administrador del CRM. |
| Cuenta heredada (sin esa fila) | Sus roles globales se traducen al perfil del FSM y se quitan los repetidos. Si quedan dos perfiles distintos, se deniega y se registra en el log. Los roles que no son de Terreno (Comercial, Soporte, Inventario) se ignoran. Sin perfil o sin empresa, no entra. |
| Estado de la cuenta | No entran las cuentas inexistentes, inactivas, eliminadas ni con `acceso_pendiente = true`. |
| Error al leer | Se deniega. En el login y en HTTP responde 503 (no cierra la sesión). En tiempo real se corta la conexión. Nunca se recurre a los roles globales. |
| JWT | Lleva `version_sesion`. En cada petición se compara con la de la cuenta; un token sin versión cuenta como 0. El perfil y la empresa son los vigentes, no los del token. |
| Empresa activa | Solo un ADMIN vigente de Terreno puede elegir otra empresa con `X-Empresa-Activa`. |
| Bloqueo del login | `usuario.bloqueado_hasta` + `usuario.intentos_fallidos`. 5 fallos seguidos bloquean 15 minutos, en una sola sentencia atómica. Al bloquear, el contador vuelve a 0, y un login correcto limpia ambos campos. Postgres decide si el bloqueo sigue vigente (`bloqueado_hasta > now()`), porque el adaptador de Prisma lee `timestamptz` sin su desfase. `intento_fallido` queda solo como historial. |
| Cambio de clave propio | En una transacción: clave, `es_password_temporal = false`, `debe_cambiar_password = false`, `enlace_acceso_hash` y `enlace_acceso_vence` en NULL, y `version_sesion = COALESCE(version_sesion, 0) + 1`. Después del commit se entrega un token nuevo. Las demás sesiones, incluidas las del CRM, quedan invalidadas. |
| Paneles en tiempo real | Se revalida al conectar, antes de unirse a la sala, antes de enviar a cada destinatario y con un latido cada 30 segundos. Si la cuenta perdió el acceso o cambió su versión o empresa, si el token venció o si la lectura falló, se corta la conexión sin enviar el evento. |
| Selectores de técnicos | Cuenta activa, vigente, ya activada y de la empresa, con perfil TECNICO. Las gestionadas se identifican por su concesión y las heredadas por su rol global, sin otro perfil de Terreno. Aplica al listado, al dashboard y a la validación al crear, asignar y reasignar una OT. |

Se conservan `id_usuario`, `nombre_usuario` y `rut`. No se recrea ninguna cuenta.

## Requisitos en `finet_global_validacion` antes de desplegar

Si el backend se despliega sin esto, **nadie podrá entrar a Terreno**: Prisma lee las columnas nuevas de `usuario`, y una lectura que falla deniega el acceso.

1. Aplicar la migración del CRM `20261213000000_central_user_access`.
2. Aplicar la del FSM `20261215120000_sc168_accesos_centralizados`, **después** de la del CRM. La del CRM crea las tablas sin `IF NOT EXISTS` y fallaría si la nuestra corriera antes. Aplicada después, la nuestra no hace nada.
3. Verificar que `usuario` tenga estas columnas: `version_sesion`, `acceso_pendiente`, `intentos_fallidos`, `bloqueado_hasta`, `enlace_acceso_hash` y `enlace_acceso_vence`.
4. Permisos para `g3_app`:
   - `SELECT` sobre `g8_usuario_gestion_accesos` y `g8_usuario_acceso_modulo`.
   - `UPDATE` sobre `usuario` en estas columnas:
     - `password_hash`
     - `es_password_temporal`, `debe_cambiar_password`
     - `version_sesion`
     - `intentos_fallidos`, `bloqueado_hasta`
     - `enlace_acceso_hash`, `enlace_acceso_vence`
5. Revisar las cuentas de la consulta siguiente.

## Revisión de cuentas heredadas

Solo lectura. La traducción de nombres es la de `fsm/backend/src/auth/roles.constants.ts`; si cambia allí, hay que cambiarla aquí.

```sql
-- Cuentas heredadas que con SC-168 dejan de entrar a Terreno:
-- más de un perfil de Terreno, o un perfil sin empresa base.
WITH heredadas AS (
  SELECT u.id_usuario, u.nombre_usuario, u.id_empresa, u.activo, r.nombre_rol,
         CASE r.nombre_rol
           WHEN 'ADMIN'         THEN 'ADMIN'
           WHEN 'Administrador' THEN 'ADMIN'
           WHEN 'JEFE_TECNICO'  THEN 'JEFE_TECNICO'
           WHEN 'TECNICO'       THEN 'TECNICO'
           WHEN 'Terreno'       THEN 'TECNICO'
         END AS perfil
  FROM public.usuario u
  JOIN public.usuario_rol ur ON ur.id_usuario = u.id_usuario
  JOIN public.rol r ON r.id_rol = ur.id_rol
  LEFT JOIN public.g8_usuario_gestion_accesos g ON g.id_usuario = u.id_usuario
  WHERE g.id_usuario IS NULL
    AND u.fecha_eliminacion IS NULL
)
SELECT id_usuario, nombre_usuario, id_empresa, activo,
       array_agg(DISTINCT perfil) FILTER (WHERE perfil IS NOT NULL) AS perfiles_terreno,
       array_agg(DISTINCT nombre_rol) AS roles_globales,
       CASE WHEN count(DISTINCT perfil) > 1 THEN 'PERFILES_AMBIGUOS' ELSE 'SIN_EMPRESA' END AS motivo
FROM heredadas
GROUP BY id_usuario, nombre_usuario, id_empresa, activo
HAVING count(DISTINCT perfil) > 1
    OR (count(DISTINCT perfil) = 1 AND id_empresa IS NULL)
ORDER BY id_usuario;
```

Para cada cuenta que aparezca hay dos caminos:
- incorporarla a la gestión central desde el CRM con una sola concesión `TERRENO`;
- dejarle un solo rol de Terreno en `usuario_rol`.

En ambos casos se conservan su ID y su historial.

## Verificación del lado del FSM

Además de las pruebas unitarias y e2e del repositorio, se levantó el backend contra un Postgres real con todas las migraciones del FSM y cuentas de ejemplo. Se comprobó:

- Bloqueo:
  - los fallos 1 a 4 responden 401;
  - el quinto responde 403 y bloquea 15 minutos;
  - con el bloqueo vigente, la clave correcta tampoco entra;
  - cuando el bloqueo vence, el login entra y limpia los campos.
- Las cuentas heredadas y gestionadas reciben el perfil y la versión correctos.
- Al revocar la concesión, el mismo token responde 401 en la petición siguiente. Lo mismo pasa si `version_sesion` sube desde el CRM.
- El cambio de clave entrega un token nuevo con la versión + 1: el token viejo responde 401 y el nuevo 200.
- La cuenta CRM-Administrador sin `TERRENO` y la invitada reciben 403, cada una con su mensaje.
- El selector de técnicos lista solo los técnicos de Terreno de la empresa.
- Un socket abierto se corta cuando se desactiva la cuenta, dentro del latido de 30 segundos.
- Migraciones:
  - aplicada primero la del CRM, la del FSM no hace nada;
  - en el orden inverso, la del CRM falla (de ahí el orden indicado arriba).

## Pruebas conjuntas

Las seis pruebas del contrato. En el FSM:

1. Una cuenta CRM-Administrador sin concesión `TERRENO` recibe 403 en el login. Sus tokens previos dan 401.
2. TECNICO y JEFE_TECNICO quedan en su empresa base. Solo un ADMIN vigente puede usar `X-Empresa-Activa`.
3. Una cuenta invitada no entra: recibe un mensaje propio y no aparece en los selectores. Al aceptar conserva su ID, y no se le pide cambiar la clave si ambas marcas están en false.
4. Un cambio de perfil o de empresa, una revocación o una desactivación afectan a la petición HTTP siguiente. Las conexiones en tiempo real se cortan antes del siguiente envío o, como máximo, al siguiente latido de 30 segundos.
5. Un cambio de clave en el FSM o una recuperación en el CRM suben `version_sesion`, y los tokens anteriores dan 401.
6. Las OT, el historial, los equipos y las integraciones conservan sus IDs.
