import {
  Injectable,
  Logger,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { LoginDto } from './dto/login.dto.js';
import { CambiarPasswordDto } from './dto/cambiar-password.dto.js';
import { CrearUsuarioDto } from './dto/crear-usuario.dto.js';
import type { UsuarioAutenticado } from '../common/types/usuario-autenticado.js';
import { codigoDeRol, nombresEnBase, type CodigoRol } from './roles.constants.js';
import { AccesoTerrenoService } from './acceso-terreno.js';
import { limpiarRut, validarRut, variantesRut } from '../common/utils/rut.util.js';

/**
 * SC-168, bloqueo del login acordado con el CRM e Inventario: 5 fallos
 * seguidos bloquean la cuenta 15 minutos, en todas las aplicaciones.
 */
export const MAX_INTENTOS_FALLIDOS = 5;
export const MINUTOS_BLOQUEO = 15;

/** Largo de `intento_fallido.rut_intentado`. Un correo admite hasta 120. */
const MAX_IDENTIFICADOR_EN_HISTORIAL = 50;

/**
 * SC-255: se entra con el correo o con el nombre de usuario. Con `@` es un
 * correo, igual que en Inventario; los nombres de usuario no lo llevan. El
 * correo se busca en minusculas, que es como lo guardan el CRM y Terreno.
 */
export function criterioIdentificador(identificador: string) {
  const limpio = identificador.trim();
  return limpio.includes('@') ? { email: limpio.toLowerCase() } : { nombre_usuario: limpio };
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private acceso: AccesoTerrenoService,
  ) {}

  async login(dto: LoginDto, ip: string) {
    const usuario = await this.prisma.usuario.findUnique({
      where: criterioIdentificador(dto.nombre_usuario),
      // Unico punto que necesita el hash: se compara con bcrypt y no se retorna.
      omit: { password_hash: false },
    });

    // Una cuenta con fecha de eliminacion (borrado logico de la base global)
    // responde igual que una que no existe: no se revela que estuvo.
    if (!usuario || usuario.fecha_eliminacion) {
      await this.registrarIntentoFallido(null, ip, dto.nombre_usuario);
      throw new UnauthorizedException('Usuario o contraseña incorrectos');
    }

    // SC-168: la invitada del CRM tambien esta inactiva; el motivo util es que
    // aun no acepta la invitacion.
    if (usuario.acceso_pendiente) {
      throw new ForbiddenException(
        'Su cuenta aún no está activada. Use el enlace de la invitación que recibió por correo',
      );
    }

    if (!usuario.activo) {
      throw new ForbiddenException('Tu cuenta está inactiva. Contacta al administrador');
    }

    // SC-168: el bloqueo es el de la cuenta, compartido con las otras
    // aplicaciones. Antes se leia `intento_fallido.bloqueado_hasta`, que nadie
    // escribia: el bloqueo nunca funciono. Solo se consulta si hay uno anotado.
    if (usuario.bloqueado_hasta) {
      const hasta = await this.bloqueoVigente(usuario.id_usuario);
      if (hasta) throw new ForbiddenException(this.mensajeBloqueo(hasta));
    }

    const passwordValido = await bcrypt.compare(dto.password, usuario.password_hash);
    if (!passwordValido) {
      const bloqueadoHasta = await this.sumarIntentoFallido(usuario.id_usuario);
      await this.registrarIntentoFallido(usuario.id_empresa, ip, dto.nombre_usuario);
      if (bloqueadoHasta) throw new ForbiddenException(this.mensajeBloqueo(bloqueadoHasta));
      throw new UnauthorizedException('Usuario o contraseña incorrectos');
    }

    if ((usuario.intentos_fallidos ?? 0) > 0 || usuario.bloqueado_hasta) {
      await this.prisma.usuario.update({
        where: { id_usuario: usuario.id_usuario },
        data: { intentos_fallidos: 0, bloqueado_hasta: null },
      });
    }

    return {
      ...(await this.emitirToken(usuario)),
      // Cualquiera de las dos marcas: la nuestra o la de los otros grupos.
      cambiar_password: usuario.es_password_temporal || usuario.debe_cambiar_password === true,
    };
  }

  /**
   * Firma el token con el perfil, la empresa y la version de sesion VIGENTES
   * (SC-168). El perfil ya no sale de la primera fila de `usuario_rol`: la
   * regla esta en acceso-terreno.ts, y es la misma que se aplica en cada
   * peticion. El codigo del perfil es el que leen los decoradores `@Roles`.
   */
  private async emitirToken(usuario: { id_usuario: number; nombre_usuario: string | null; nombre_completo: string }) {
    const { id_usuario, nombre_usuario, nombre_completo } = usuario;
    const acceso = await this.acceso.resolver(id_usuario);
    if (!acceso.permitido) {
      if (acceso.motivo === 'ERROR_LECTURA') {
        throw new ServiceUnavailableException('No se pudo verificar su acceso. Intente nuevamente en unos minutos');
      }
      if (acceso.motivo === 'PERFILES_AMBIGUOS') {
        throw new ForbiddenException(
          'Su cuenta tiene más de un perfil de Terreno. Contacte al administrador para dejar uno solo',
        );
      }
      throw new ForbiddenException('Su cuenta no tiene acceso a Terreno. Contacte al administrador');
    }

    const payload = {
      userId: id_usuario,
      nombre_usuario,
      // Es lo que muestra la Vista: las cuentas del CRM pueden no tener nombre
      // de usuario (SC-255).
      nombre_completo,
      rol: acceso.perfil,
      id_empresa: acceso.id_empresa,
      version_sesion: acceso.version_sesion,
    };

    return { token: this.jwtService.sign(payload), rol: acceso.perfil, id_empresa: acceso.id_empresa };
  }

  private mensajeBloqueo(hasta: Date) {
    const hora = hasta.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Santiago' });
    return `Demasiados intentos fallidos. Su cuenta está bloqueada hasta las ${hora}`;
  }

  /**
   * Hasta cuando esta bloqueada la cuenta, o null si ya no lo esta.
   *
   * Lo decide Postgres con `now()`, y la hora sale como milisegundos: el
   * adaptador de Prisma lee un timestamptz sin su desfase, asi que con la base
   * en hora de Chile un bloqueo hasta las 17:57-03 llega como 17:57Z y parece
   * vencido hace tres horas. Paso: la cuenta bloqueada entraba igual.
   */
  private async bloqueoVigente(id_usuario: number): Promise<Date | null> {
    const filas = await this.prisma.$queryRaw<{ hasta_ms: number }[]>`
      SELECT (EXTRACT(EPOCH FROM "bloqueado_hasta") * 1000)::float8 AS hasta_ms
      FROM "usuario"
      WHERE "id_usuario" = ${id_usuario}::int AND "bloqueado_hasta" > now()`;
    return filas[0] ? new Date(filas[0].hasta_ms) : null;
  }

  /**
   * SC-168: suma el fallo en la cuenta y, al completar MAX_INTENTOS_FALLIDOS
   * seguidos, la bloquea MINUTOS_BLOQUEO y deja el contador en cero. Una sola
   * sentencia, para que dos intentos simultaneos no lean el mismo contador:
   * en un UPDATE, el lado derecho del SET ve los valores anteriores a la fila.
   * COALESCE porque en la base global la columna admite nulos.
   *
   * Devuelve hasta cuando quedo bloqueada, o null si no lo esta; como en
   * `bloqueoVigente`, la vigencia la decide Postgres. Como
   * `registrarIntentoFallido`, no propaga el error: si falla, el login
   * responde igual y queda en el log.
   */
  private async sumarIntentoFallido(id_usuario: number): Promise<Date | null> {
    try {
      const filas = await this.prisma.$queryRaw<{ bloqueado: boolean | null; hasta_ms: number | null }[]>`
        UPDATE "usuario" SET
          "intentos_fallidos" = CASE
            WHEN COALESCE("intentos_fallidos", 0) + 1 >= ${MAX_INTENTOS_FALLIDOS}::int THEN 0
            ELSE COALESCE("intentos_fallidos", 0) + 1
          END,
          "bloqueado_hasta" = CASE
            WHEN COALESCE("intentos_fallidos", 0) + 1 >= ${MAX_INTENTOS_FALLIDOS}::int
              THEN now() + ${MINUTOS_BLOQUEO}::int * interval '1 minute'
            ELSE "bloqueado_hasta"
          END
        WHERE "id_usuario" = ${id_usuario}::int
        RETURNING ("bloqueado_hasta" > now()) AS bloqueado,
                  (EXTRACT(EPOCH FROM "bloqueado_hasta") * 1000)::float8 AS hasta_ms`;
      const fila = filas[0];
      return fila?.bloqueado && fila.hasta_ms !== null ? new Date(fila.hasta_ms) : null;
    } catch (error) {
      this.logger.error(
        `No se pudo sumar el intento fallido de la cuenta ${id_usuario}: el bloqueo no se esta aplicando`,
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }

  /**
   * Cambio de clave propio (CU-39; SC-168). En una sola transaccion: la clave,
   * las dos marcas de clave temporal, el enlace de invitacion o recuperacion
   * del CRM (queda anulado) y `version_sesion` + 1, que invalida todas las
   * sesiones abiertas de la cuenta en todas las aplicaciones. Despues del
   * commit se entrega un token nuevo con la version vigente, para que quien
   * cambio la clave siga adentro.
   */
  async cambiarPassword(userId: number, dto: CambiarPasswordDto) {
    if (dto.nueva_password !== dto.confirmar_password) {
      throw new BadRequestException('Las contraseñas no coinciden');
    }

    const passwordHash = await bcrypt.hash(dto.nueva_password, 12);

    const usuario = await this.prisma.$transaction(async (tx) => {
      const actualizado = await tx.usuario.update({
        where: { id_usuario: userId },
        data: {
          password_hash: passwordHash,
          es_password_temporal: false,
          debe_cambiar_password: false,
          enlace_acceso_hash: null,
          enlace_acceso_vence: null,
        },
        select: { id_usuario: true, nombre_usuario: true, nombre_completo: true },
      });

      // SQL y no `increment`: en la base global la columna admite nulos, y
      // NULL + 1 es NULL. La version quedaria igual y los tokens viejos
      // seguirian sirviendo.
      await tx.$executeRaw`
        UPDATE "usuario" SET "version_sesion" = COALESCE("version_sesion", 0) + 1
        WHERE "id_usuario" = ${userId}::int`;

      await tx.log_auditoria.create({
        data: {
          id_usuario: userId,
          accion: 'CAMBIO_PASSWORD',
          entidad_afectada: 'usuario',
          id_entidad_afectada: userId,
          fecha_hora: new Date(),
        },
      });

      return actualizado;
    });

    return { ...(await this.emitirToken(usuario)), cambiar_password: false };
  }

  async crearUsuario(dto: CrearUsuarioDto, creadorId: number) {
    const existente = await this.prisma.usuario.findUnique({
      where: { nombre_usuario: dto.nombre_usuario },
    });

    if (existente) {
      throw new ConflictException('El nombre de usuario ya está registrado. Elige uno diferente');
    }

    // RUT opcional, como en las cuentas que creo el administrador de la base.
    // Se guarda sin puntos ni guion (§11 del Documento 0) y no se repite entre
    // cuentas vigentes, en ninguna de sus grafias.
    const rutTexto = dto.rut?.trim();
    let rut: string | null = null;
    if (rutTexto) {
      if (!validarRut(rutTexto)) throw new BadRequestException('RUT inválido. Verifique el número');
      rut = limpiarRut(rutTexto);
      const conEseRut = await this.prisma.usuario.findFirst({
        where: { rut: { in: variantesRut(rutTexto) }, fecha_eliminacion: null },
        select: { id_usuario: true },
      });
      if (conEseRut) throw new ConflictException('Ese RUT ya tiene una cuenta');
    }

    // `dto.rol` es el codigo interno (ADMIN, TECNICO...). En la base
    // compartida la fila se llama distinto, asi que se buscan todos los
    // nombres equivalentes. findFirst y no findUnique: `in` devuelve lista.
    // Se busca ANTES de crear: si el rol no existe en esta base (JEFE_TECNICO
    // y COORDINADOR en la global), la cuenta quedaba creada sin rol y la
    // persona no podia hacer nada.
    const rol = await this.prisma.rol.findFirst({
      where: { nombre_rol: { in: nombresEnBase(dto.rol as CodigoRol) } },
    });
    if (!rol) {
      throw new BadRequestException(`El rol ${dto.rol} no existe en esta base. Elija otro rol.`);
    }

    const passwordHash = await bcrypt.hash(dto.password_temporal, 12);

    const result = await this.prisma.$transaction(async (tx) => {
      const nuevoUsuario = await tx.usuario.create({
        data: {
          nombre_completo: dto.nombre_completo,
          nombre_usuario: dto.nombre_usuario,
          email: dto.email?.trim().toLowerCase() || null,
          rut,
          password_hash: passwordHash,
          activo: true,
          // Las dos marcas: la nuestra y la que leen los otros grupos.
          es_password_temporal: true,
          debe_cambiar_password: true,
          empresa: { connect: { id_empresa: dto.id_empresa } },
        },
      });

      await tx.usuario_rol.create({
        data: {
          usuario: { connect: { id_usuario: nuevoUsuario.id_usuario } },
          rol: { connect: { id_rol: rol.id_rol } },
        },
      });

      await tx.log_auditoria.create({
        data: {
          id_usuario: creadorId,
          accion: 'CREAR_USUARIO',
          entidad_afectada: 'usuario',
          id_entidad_afectada: nuevoUsuario.id_usuario,
          fecha_hora: new Date(),
        },
      });

      return nuevoUsuario;
    });

    return result;
  }

  async listarUsuarios(id_empresa: number) {
    // CU-43: tambien las desactivadas. Si no aparecen, no hay como reactivarlas.
    // Las eliminadas (borrado logico de la base global) no: ya no existen.
    const usuarios = await this.prisma.usuario.findMany({
      where: { id_empresa, fecha_eliminacion: null },
      include: {
        roles: {
          include: {
            rol: true,
          },
        },
      },
      orderBy: { fecha_creacion: 'desc' },
    });

    return usuarios.map((u) => ({
      id_usuario: u.id_usuario,
      id_empresa: u.id_empresa,
      nombre_completo: u.nombre_completo,
      nombre_usuario: u.nombre_usuario,
      email: u.email,
      fecha_creacion: u.fecha_creacion,
      activo: u.activo,
      rol: codigoDeRol(u.roles[0]?.rol?.nombre_rol),
    }));
  }

  /**
   * CU-43: desactivar (o reactivar) una cuenta. Una cuenta desactivada no
   * puede iniciar sesion, y la estrategia JWT rechaza tambien los tokens que
   * ya tenia emitidos: el corte es inmediato, no a las 8 horas.
   *
   * No se borra nada: el historial, las OT y la auditoria de esa persona
   * siguen apuntando a su fila. Devuelve cuantas OT activas le quedan para
   * que la Vista avise y el jefe tecnico las reasigne (RF-45).
   */
  async cambiarActivo(id_usuario: number, activo: boolean, actor: UsuarioAutenticado) {
    if (id_usuario === actor.userId && !activo) {
      throw new BadRequestException('No puede desactivar su propia cuenta');
    }
    const usuario = await this.prisma.usuario.findFirst({
      where: { id_usuario, id_empresa: actor.id_empresa },
    });
    if (!usuario) throw new NotFoundException('Usuario no encontrado');

    if (usuario.activo !== activo) {
      await this.prisma.$transaction(async (tx) => {
        await tx.usuario.update({ where: { id_usuario }, data: { activo } });
        await tx.log_auditoria.create({
          data: {
            id_usuario: actor.userId,
            accion: activo ? 'REACTIVAR_USUARIO' : 'DESACTIVAR_USUARIO',
            entidad_afectada: 'usuario',
            id_entidad_afectada: id_usuario,
            valor_anterior: { activo: usuario.activo },
            valor_nuevo: { activo },
          },
        });
      });
    }

    const ot_activas = await this.prisma.orden_trabajo.count({
      where: { id_tecnico: id_usuario, id_empresa: actor.id_empresa, estado: { in: ['ASIGNADA', 'EN_CURSO'] } },
    });
    return { id_usuario, activo, ot_activas };
  }

  /**
   * Anota el intento fallido en el historial (C6, #19). Desde SC-168 el
   * bloqueo no sale de aca sino de la cuenta (`sumarIntentoFallido`).
   *
   * No propaga el error a proposito. Esta escritura es contabilidad: ocurre
   * ANTES de lanzar el 401, asi que si falla se lleva puesta la respuesta y el
   * usuario recibe un 500 "Internal server error" en vez de "usuario o
   * contrasena incorrectos". Fue exactamente lo que paso con `rut_intentado`
   * en VarChar(12): todo login fallido de una cuenta con nombre de mas de 12
   * caracteres --casi todos los tecnicos-- salia como 500, y encima parecia
   * una caida del servidor en vez de una clave mala.
   *
   * Pero callarse tampoco sirve: si esto falla, se pierde el rastro de los
   * intentos y nadie se entera. Por eso se registra como
   * error en el log, con el nombre de usuario, para que quede a la vista.
   */
  private async registrarIntentoFallido(id_empresa: number | null, ip: string, rut_intentado: string) {
    try {
      await this.prisma.intento_fallido.create({
        data: {
          id_empresa,
          ip_address: ip,
          // Recortado: un correo mas largo que la columna haria fallar la
          // escritura y se perderia el intento completo.
          rut_intentado: rut_intentado.trim().slice(0, MAX_IDENTIFICADOR_EN_HISTORIAL),
        },
      });
    } catch (error) {
      this.logger.error(
        `No se pudo registrar el intento fallido de "${rut_intentado}": el bloqueo por ` +
          'intentos no se esta aplicando para esa cuenta',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
