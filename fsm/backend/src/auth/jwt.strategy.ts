import { BadRequestException, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccesoTerrenoService } from './acceso-terreno.js';

/**
 * CU-33: empresa con la que trabaja el ADMIN. Los headers llegan en minuscula.
 * La Vista lo manda en toda peticion cuando el ADMIN eligio una empresa.
 */
export const HEADER_EMPRESA_ACTIVA = 'x-empresa-activa';

interface PayloadJwt {
  userId: number;
  /** null en las cuentas del CRM que no lo tienen (SC-255). */
  nombre_usuario: string | null;
  rol: string;
  id_empresa: number;
  /** SC-168. Los tokens emitidos antes no la traen: cuentan como 0. */
  version_sesion?: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
    private acceso: AccesoTerrenoService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('JWT_SECRET')!,
      passReqToCallback: true,
    });
  }

  /**
   * CU-33, cambio de empresa activa. El ADMIN administra las dos empresas y
   * elige con cual trabaja: si manda el header, `id_empresa` pasa a ser esa, y
   * todo endpoint --que ya filtra por `user.id_empresa`-- trabaja sobre ella
   * sin cambios. Se resuelve aca, en un solo lugar, en vez de que cada
   * controller lea un parametro: antes solo cuatro aceptaban `?empresa=` y el
   * resto ignoraba la eleccion en silencio.
   *
   * Los demas perfiles quedan siempre en la empresa de su cuenta, manden lo
   * que manden. Desde SC-168 el perfil es el vigente, no el del token. Una empresa que no existe es 400: sin esto una escritura fallaria
   * con 500 por la FK, o una lectura devolveria vacio sin explicar por que.
   */
  async validate(req: { headers: Record<string, string | string[] | undefined> }, payload: PayloadJwt) {
    // SC-168: en cada peticion se vuelve a leer la cuenta. Una cuenta
    // desactivada, eliminada o sin acceso a Terreno pierde la sesion en el
    // acto (antes de CU-43 el token seguia sirviendo hasta vencer, 8 horas).
    const acceso = await this.acceso.resolver(payload.userId);
    if (!acceso.permitido) {
      // Un error de lectura deniega, pero no es motivo para cerrar la sesion:
      // la Vista cierra con 401, y con 503 el usuario puede reintentar.
      if (acceso.motivo === 'ERROR_LECTURA') {
        throw new ServiceUnavailableException('No se pudo verificar su acceso. Intente nuevamente en unos minutos');
      }
      if (acceso.motivo === 'CUENTA_INACTIVA' || acceso.motivo === 'CUENTA_ELIMINADA') {
        throw new UnauthorizedException('La cuenta está desactivada');
      }
      throw new UnauthorizedException('Su cuenta ya no tiene acceso a Terreno');
    }

    // La version sube al cambiar la clave o los accesos, aqui o en el CRM. Un
    // token sin version cuenta como 0: sirve solo mientras la cuenta siga en 0.
    if ((payload.version_sesion ?? 0) !== acceso.version_sesion) {
      throw new UnauthorizedException('Su sesión ya no es válida. Inicie sesión nuevamente');
    }

    // Perfil y empresa de AHORA, no los que quedaron en el token: un cambio de
    // perfil o de empresa rige desde la peticion siguiente, no desde el
    // proximo login.
    const usuario = {
      userId: payload.userId,
      nombre_usuario: payload.nombre_usuario,
      rol: acceso.perfil as string,
      id_empresa: acceso.id_empresa,
    };

    const pedida = req.headers?.[HEADER_EMPRESA_ACTIVA];
    // Solo el ADMIN vigente elige empresa; un token que dice ADMIN no basta.
    if (acceso.perfil !== 'ADMIN' || pedida === undefined || pedida === '') return usuario;

    const id = Number(pedida);
    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException('Empresa activa inválida');
    }
    if (id === acceso.id_empresa) return usuario;

    const empresa = await this.prisma.empresa.findUnique({ where: { id_empresa: id }, select: { id_empresa: true } });
    if (!empresa) throw new BadRequestException(`La empresa ${id} no existe`);
    return { ...usuario, id_empresa: id };
  }
}
