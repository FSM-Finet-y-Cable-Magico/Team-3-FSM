-- SC-168, cuentas centralizadas en el CRM (G8). Columnas de `usuario` y tablas
-- de concesiones que el FSM lee.
--
-- Idempotente a proposito: en la base global estas columnas y tablas las crea
-- la migracion del CRM (20261213000000_central_user_access), y alli esta no
-- hace nada. En una base propia (local, pruebas) las crea igual que alla.
--
-- ORDEN EN LA BASE GLOBAL: aplicar PRIMERO la del CRM. Esa usa CREATE TABLE
-- sin IF NOT EXISTS, asi que fallaria si esta ya hubiera creado las tablas.
-- Los nombres de restricciones son los mismos que usa el CRM.

ALTER TABLE "usuario" ADD COLUMN IF NOT EXISTS "version_sesion" INTEGER DEFAULT 0;
ALTER TABLE "usuario" ADD COLUMN IF NOT EXISTS "acceso_pendiente" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "usuario" ADD COLUMN IF NOT EXISTS "intentos_fallidos" INTEGER DEFAULT 0;
ALTER TABLE "usuario" ADD COLUMN IF NOT EXISTS "bloqueado_hasta" TIMESTAMPTZ(6);
ALTER TABLE "usuario" ADD COLUMN IF NOT EXISTS "enlace_acceso_hash" VARCHAR(64);
ALTER TABLE "usuario" ADD COLUMN IF NOT EXISTS "enlace_acceso_vence" TIMESTAMPTZ(6);

CREATE TABLE IF NOT EXISTS "g8_usuario_gestion_accesos" (
    "id_usuario" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "g8_usuario_gestion_accesos_pkey" PRIMARY KEY ("id_usuario"),
    CONSTRAINT "g8_usuario_gestion_accesos_version_check" CHECK ("version" > 0),
    CONSTRAINT "g8_usuario_gestion_accesos_id_usuario_fkey" FOREIGN KEY ("id_usuario")
        REFERENCES "usuario"("id_usuario") ON DELETE NO ACTION ON UPDATE NO ACTION
);

CREATE TABLE IF NOT EXISTS "g8_usuario_acceso_modulo" (
    "id_usuario" INTEGER NOT NULL,
    "modulo" VARCHAR(20) NOT NULL,
    "perfil" VARCHAR(40) NOT NULL,
    "id_empresa" INTEGER,

    CONSTRAINT "g8_usuario_acceso_modulo_pkey" PRIMARY KEY ("id_usuario", "modulo"),
    CONSTRAINT "g8_usuario_acceso_modulo_perfil_check" CHECK (
        ("modulo" = 'CRM' AND "perfil" IN ('Administrador', 'Comercial', 'Soporte'))
        OR ("modulo" = 'INVENTARIO' AND "perfil" IN ('ADMIN', 'ADMIN_BODEGA', 'TECNICO_TERRENO'))
        OR ("modulo" = 'TERRENO' AND "perfil" IN ('ADMIN', 'JEFE_TECNICO', 'TECNICO'))
    ),
    CONSTRAINT "g8_usuario_acceso_modulo_empresa_check" CHECK (
        "id_empresa" IS NOT NULL OR ("modulo" = 'CRM' AND "perfil" = 'Administrador')
    ),
    CONSTRAINT "g8_usuario_acceso_modulo_id_usuario_fkey" FOREIGN KEY ("id_usuario")
        REFERENCES "g8_usuario_gestion_accesos"("id_usuario") ON DELETE NO ACTION ON UPDATE NO ACTION,
    CONSTRAINT "g8_usuario_acceso_modulo_id_empresa_fkey" FOREIGN KEY ("id_empresa")
        REFERENCES "empresa"("id_empresa") ON DELETE NO ACTION ON UPDATE NO ACTION
);
