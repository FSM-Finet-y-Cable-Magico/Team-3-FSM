# Despliegue en la VPS de FiNet

La VPS `38.7.201.104` es la infraestructura definitiva del proyecto, compartida
por los cuatro grupos. Cada uno tiene su cuenta, su carpeta y su rango de
puertos; Docker corre en modo *rootless*, de modo que un grupo no puede tocar
los contenedores de otro.

**Lo nuestro:** cuenta `grupo3`, carpeta `/srv/finet/grupo3`, puertos `8300-8399`.

## Antes y ahora

Hasta noviembre de 2026 el backend corría en Railway y la Vista en Vercel.
**Los dos ya no se usan**: todo corre en la VPS.

| | Antes (Railway y Vercel) | Ahora (VPS) |
|---|---|---|
| Aplicación | contenedores de Railway y build de Vercel | contenedores nuestros en la VPS |
| Base de datos | Postgres de Railway, compartido con los otros grupos | Postgres propio: el servicio `db` de `docker-compose.vps.yml`, desde el 5-11-2026 |
| Despliegue | automático al mergear | manual, con `docker compose` |
| Acceso | URL pública | túnel SSH |

Las integraciones con G1, G2 y G8 no dependen de compartir la base: viajan por
el webhook de cierre y por los endpoints de `/api/integraciones`.

## Primera vez

```bash
ssh grupo3@38.7.201.104
cd /srv/finet/grupo3
git clone <url-del-repo> Team-3-FSM
cd Team-3-FSM
```

Crear el `.env` **en el servidor**, nunca versionarlo. No alcanza con copiar el
`.env.example` de la raíz: ese cubre el compose de desarrollo y le faltan las
variables de monitoreo, webhooks y Tomodat, que están en
`fsm/backend/.env.example`. La lista completa para este entorno es esta:

```
# --- Propias de la VPS ---
# La base del servicio `db` de este compose, siempre por 127.0.0.1: el
# backend corre en la red del host, donde el nombre `db` no resuelve.
POSTGRES_USER=
POSTGRES_PASSWORD=
DATABASE_URL=postgresql://usuario:clave@127.0.0.1:8305/fsm
PUBLIC_API_URL=http://127.0.0.1:18300
FRONTEND_URL=http://127.0.0.1:18301

# --- Obligatorias: sin estas el compose no arranca ---
JWT_SECRET=<secreto largo y aleatorio; si cambia, se cierran todas las sesiones>
SEED_ADMIN_PASSWORD=<clave del administrador inicial>

# --- Evidencia fotografica (sin esto no se puede cerrar una OT) ---
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=

# --- Integraciones con G1, G2 y G8 ---
# Comillas simples: el ";" sin comillas rompe el archivo si alguien lo
# carga con `source`, y bash deja la variable truncada en la primera clave.
INTEGRACION_API_KEYS='G1:...:1,2;G2:...:1;G8:...:1,2'
# Tambien entre comillas simples: trae espacios, y los saltos van como "
"
# literales. Con comillas DOBLES el parser los convierte antes de tiempo y la
# llave queda inservible.
WIFI_LLAVE_PRIVADA_PEM='-----BEGIN PRIVATE KEY-----
...'
CIERRE_FAN_OUT_MOMENTO=APROBACION
CIERRE_WEBHOOK_G1_URL=
CIERRE_WEBHOOK_G1_KEY=
CIERRE_WEBHOOK_G8_URL=
CIERRE_WEBHOOK_G8_KEY=

# --- Monitoreo de red ---
# Con "smartolt" el modulo construye el cliente real y ABORTA el arranque si le
# faltan las dos de abajo. Dejar "mock" si todavia no se tienen a mano.
MONITOREO_FUENTE=smartolt
SMARTOLT_BASE_URL=
SMARTOLT_API_TOKEN=

# --- Tareas de fondo: aca van prendidas (ver abajo) ---
MONITOREO_POLL_ENABLED=true
MONITOREO_PURGA_ENABLED=true
AVISOS_MANTENCION_ENABLED=true
```

### Apuntar a la base de otro grupo

El backend corre en la red del host, así que cualquier base publicada en el
loopback de la VPS se alcanza por `127.0.0.1` y su puerto: la nuestra en el
8305, la de G8 en el 15432. Ni el nombre `db` ni `host.docker.internal`
sirven; el porqué está en el comentario del servicio `backend` del compose.

```
DATABASE_URL=postgresql://usuario:clave@127.0.0.1:15432/base?schema=mi_esquema
```

El `?schema=` importa cuando la cuenta no es duena de `public`: sin el,
`prisma migrate deploy` intenta crear las tablas ahi y falla por permisos.

**Hace falta el puerto abierto.** Mientras el rango asignado siga cerrado en
el cortafuegos, la unica via de entrada es el tunel SSH, y ni el celular del
tecnico ni los otros grupos pueden llegar.

### Tareas de fondo

Mientras Railway y la VPS compartian la base, las tareas periodicas iban
apagadas aca para no correr dos veces. Railway ya no corre, asi que **van
prendidas aca**: si quedan apagadas, no las corre nadie.

- **El poller de monitoreo** consume el rate limit de SmartOLT: **15 llamadas
  por hora**, compartidas con los otros tres grupos. A 30 minutos de intervalo
  se lleva 2 de las 15.
- **Los avisos de mantencion**: en el backend corren salvo que valgan
  exactamente `false`, pero el compose de la VPS pone `false` por defecto. Por
  eso hay que poner `true` en el `.env` del servidor.
- **La purga de `monitoreo_ont`** evita que la tabla crezca sin limite.

## Levantar

```bash
docker compose -f docker-compose.vps.yml up -d --build
docker compose -f docker-compose.vps.yml ps
docker compose -f docker-compose.vps.yml logs --tail=100
```

El contenedor del backend aplica las migraciones y corre el seed al arrancar.
El seed es idempotente —cada inserción está protegida por una comprobación de
existencia y no borra nada— así que es seguro contra la base compartida.

## Verlo desde tu computador

Los servicios escuchan solo en loopback, así que no se alcanzan desde internet.
Hace falta un túnel SSH, en una consola local aparte:

```bash
ssh -N -L 127.0.0.1:18300:127.0.0.1:8300 grupo3@38.7.201.104   # backend
ssh -N -L 127.0.0.1:18301:127.0.0.1:8301 grupo3@38.7.201.104   # frontend
```

Dejar esas ventanas abiertas y entrar a `http://127.0.0.1:18301`. `Ctrl+C`
cierra el túnel.

## Por qué los puertos van en loopback

Los cuatro grupos comparten el mismo host. Un puerto publicado sin la dirección
`127.0.0.1` queda expuesto a internet, y uno fuera del rango `8300-8399` puede
chocar con el de otro grupo —el segundo en levantar falla, y el error no dice
que el culpable sea otro equipo—. Por eso el compose de la VPS ata todo a
loopback y usa el rango asignado.

## Integraciones

G1, G2 y G8 ya nos llaman en la URL de la VPS (confirmado el 17-12-2026), y
nosotros les avisamos el cierre en la suya (`CIERRE_WEBHOOK_*_URL`). Si alguna
URL vuelve a cambiar, hay que acordarlo antes con el grupo: un cambio de URL mal
hecho ya nos costó un webhook perdido.
