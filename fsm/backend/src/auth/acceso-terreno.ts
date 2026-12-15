import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { codigoDeRol, nombresEnBase, ROL } from './roles.constants.js';

/**
 * SC-168, contrato de cuentas con el CRM: quien entra a Terreno y con que
 * perfil. Es el UNICO lugar que lo decide; lo usan el login, cada peticion
 * HTTP (jwt.strategy.ts) y los paneles en tiempo real (gateway-autenticado.ts).
 *
 * El contrato esta en el repositorio del CRM: docs/sc168-terreno-contract.md.
 * En corto:
 *
 * - Cuenta GESTIONADA (tiene fila en `g8_usuario_gestion_accesos`): vale solo
 *   su concesion TERRENO, y su empresa tiene que ser la empresa base. Si no la
 *   tiene, no entra, aunque en `usuario_rol` siga figurando como Administrador:
 *   ser Administrador del CRM no es ser ADMIN de Terreno.
 * - Cuenta HEREDADA (sin esa fila): se traducen sus roles globales al perfil
 *   del FSM y se quitan los repetidos ('TECNICO' y 'Terreno' son uno). Si
 *   quedan dos perfiles distintos, no se elige uno: se rechaza y se registra.
 *   Antes se tomaba la primera fila de `usuario_rol`, que no tiene orden.
 * - Error al leer: se deniega. Nunca se cae a los roles globales.
 */

/** Los unicos perfiles que existen en Terreno. */
export const PERFILES_TERRENO = [ROL.ADMIN, ROL.JEFE_TECNICO, ROL.TECNICO] as const;
export type PerfilTerreno = (typeof PERFILES_TERRENO)[number];

/** Nombre del modulo en `g8_usuario_acceso_modulo`. */
export const MODULO_TERRENO = 'TERRENO';

export type MotivoDenegacion =
  | 'CUENTA_INEXISTENTE'
  | 'CUENTA_INACTIVA'
  | 'CUENTA_ELIMINADA'
  | 'ACCESO_PENDIENTE'
  | 'SIN_CONCESION_TERRENO'
  | 'EMPRESA_NO_COINCIDE'
  | 'SIN_PERFIL_TERRENO'
  | 'PERFILES_AMBIGUOS'
  | 'SIN_EMPRESA'
  | 'ERROR_LECTURA';

export type ResultadoAcceso =
  | {
      permitido: true;
      perfil: PerfilTerreno;
      /** Empresa base. El ADMIN puede trabajar en otra con X-Empresa-Activa. */
      id_empresa: number;
      version_sesion: number;
      origen: 'GESTIONADA' | 'HEREDADA';
    }
  | { permitido: false; motivo: MotivoDenegacion; detalle?: string };

/** Lo que se lee de la cuenta. Es la consulta de referencia del contrato. */
export interface CuentaParaAcceso {
  id_usuario: number;
  nombre_usuario: string | null;
  id_empresa: number | null;
  activo: boolean;
  fecha_eliminacion: Date | null;
  acceso_pendiente: boolean;
  version_sesion: number | null;
  roles: { rol: { nombre_rol: string } }[];
  gestion_accesos: { accesos: { perfil: string; id_empresa: number | null }[] } | null;
}

const esPerfilTerreno = (valor: string): valor is PerfilTerreno =>
  (PERFILES_TERRENO as readonly string[]).includes(valor);

const denegar = (motivo: MotivoDenegacion, detalle?: string): ResultadoAcceso =>
  detalle === undefined ? { permitido: false, motivo } : { permitido: false, motivo, detalle };

/** La regla, sin base de datos. */
export function evaluarAcceso(cuenta: CuentaParaAcceso | null): ResultadoAcceso {
  if (!cuenta) return denegar('CUENTA_INEXISTENTE');
  if (cuenta.fecha_eliminacion) return denegar('CUENTA_ELIMINADA');
  // Antes que `activo`: la invitada tambien esta inactiva, y el motivo util
  // es que aun no acepta la invitacion.
  if (cuenta.acceso_pendiente) return denegar('ACCESO_PENDIENTE');
  if (cuenta.activo !== true) return denegar('CUENTA_INACTIVA');

  const version_sesion = cuenta.version_sesion ?? 0;

  if (cuenta.gestion_accesos) {
    const concesion = cuenta.gestion_accesos.accesos[0];
    if (!concesion || !esPerfilTerreno(concesion.perfil)) return denegar('SIN_CONCESION_TERRENO');
    if (cuenta.id_empresa === null || concesion.id_empresa !== cuenta.id_empresa) {
      return denegar('EMPRESA_NO_COINCIDE', `concesion ${concesion.id_empresa}, base ${cuenta.id_empresa}`);
    }
    return { permitido: true, perfil: concesion.perfil, id_empresa: cuenta.id_empresa, version_sesion, origen: 'GESTIONADA' };
  }

  const perfiles = [...new Set(cuenta.roles.map((r) => codigoDeRol(r.rol.nombre_rol)))].filter(esPerfilTerreno);
  if (perfiles.length === 0) return denegar('SIN_PERFIL_TERRENO');
  if (perfiles.length > 1) return denegar('PERFILES_AMBIGUOS', perfiles.sort().join(', '));
  if (cuenta.id_empresa === null) return denegar('SIN_EMPRESA');
  return { permitido: true, perfil: perfiles[0], id_empresa: cuenta.id_empresa, version_sesion, origen: 'HEREDADA' };
}

/**
 * Cuentas a las que se les puede asignar una OT: activas, vigentes, ya
 * activadas, de la empresa y con perfil TECNICO en Terreno. Es la misma regla
 * de `evaluarAcceso`, escrita como consulta para los selectores:
 *  - gestionada: por su concesion TERRENO/TECNICO en esa empresa, sin
 *    exigirle una fila global 'Terreno';
 *  - heredada: por su rol global, y sin otro perfil de Terreno (con dos no
 *    puede entrar, asi que tampoco recibe OT).
 */
export function tecnicoAsignable(id_empresa: number): Prisma.usuarioWhereInput {
  return {
    id_empresa,
    activo: true,
    fecha_eliminacion: null,
    acceso_pendiente: false,
    OR: [
      {
        gestion_accesos: {
          is: { accesos: { some: { modulo: MODULO_TERRENO, perfil: ROL.TECNICO, id_empresa } } },
        },
      },
      {
        gestion_accesos: { is: null },
        roles: { some: { rol: { nombre_rol: { in: nombresEnBase(ROL.TECNICO) } } } },
        NOT: {
          roles: {
            some: { rol: { nombre_rol: { in: [...nombresEnBase(ROL.ADMIN), ...nombresEnBase(ROL.JEFE_TECNICO)] } } },
          },
        },
      },
    ],
  };
}

@Injectable()
export class AccesoTerrenoService {
  private readonly logger = new Logger(AccesoTerrenoService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Lee la cuenta y decide. No lanza: un error de lectura --por ejemplo, que
   * aun no exista el permiso SELECT sobre las tablas g8-- es una denegacion,
   * y queda en el log como error para que se vea.
   */
  async resolver(id_usuario: number): Promise<ResultadoAcceso> {
    let cuenta: CuentaParaAcceso | null;
    try {
      cuenta = await this.prisma.usuario.findUnique({
        where: { id_usuario },
        select: {
          id_usuario: true,
          nombre_usuario: true,
          id_empresa: true,
          activo: true,
          fecha_eliminacion: true,
          acceso_pendiente: true,
          version_sesion: true,
          roles: { select: { rol: { select: { nombre_rol: true } } } },
          gestion_accesos: {
            select: { accesos: { where: { modulo: MODULO_TERRENO }, select: { perfil: true, id_empresa: true } } },
          },
        },
      });
    } catch (error) {
      this.logger.error(
        `No se pudo leer el acceso de la cuenta ${id_usuario}; se deniega`,
        error instanceof Error ? error.stack : String(error),
      );
      return denegar('ERROR_LECTURA');
    }

    const resultado = evaluarAcceso(cuenta);
    if (!resultado.permitido && resultado.motivo === 'PERFILES_AMBIGUOS') {
      // El contrato pide registrar estas: hay que revisarlas a mano.
      this.logger.warn(`Cuenta ${id_usuario} con perfiles de Terreno distintos (${resultado.detalle}); se deniega`);
    }
    return resultado;
  }
}
