import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtStrategy, HEADER_EMPRESA_ACTIVA } from './jwt.strategy.js';
import type { AccesoTerrenoService, ResultadoAcceso } from './acceso-terreno.js';
import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * SC-168, sesiones HTTP. En cada peticion se vuelve a leer la cuenta:
 *  - el token tiene que traer la `version_sesion` vigente (sin version = 0);
 *    al cambiar la clave o los accesos sube, y los tokens viejos dejan de
 *    servir en todas las aplicaciones;
 *  - el perfil y la empresa son los de AHORA, no los que quedaron en el token.
 */
describe('sesion HTTP (SC-168)', () => {
  let acceso: ResultadoAcceso;
  const resolver = jest.fn(async (_id: number) => acceso);
  const empresa = jest.fn(async (a: any) => (a.where.id_empresa === 2 ? { id_empresa: 2 } : null));
  const strategy = new JwtStrategy(
    { get: () => 'secreto' } as unknown as ConfigService,
    { empresa: { findUnique: empresa } } as unknown as PrismaService,
    { resolver } as unknown as AccesoTerrenoService,
  );
  const sinHeader = { headers: {} };
  const token = (extra: Record<string, unknown> = {}) => ({
    userId: 7,
    nombre_usuario: 'tecnico.uno',
    rol: 'TECNICO',
    id_empresa: 1,
    version_sesion: 4,
    ...extra,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    acceso = { permitido: true, perfil: 'TECNICO', id_empresa: 1, version_sesion: 4, origen: 'GESTIONADA' };
  });

  it('con la version vigente pasa', async () => {
    await expect(strategy.validate(sinHeader, token())).resolves.toEqual({
      userId: 7,
      nombre_usuario: 'tecnico.uno',
      rol: 'TECNICO',
      id_empresa: 1,
    });
    expect(resolver).toHaveBeenCalledWith(7);
  });

  it('un token de una version anterior deja de servir', async () => {
    acceso = { ...acceso, version_sesion: 5 } as ResultadoAcceso;
    await expect(strategy.validate(sinHeader, token())).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('un token sin version cuenta como 0: sirve solo si la cuenta sigue en 0', async () => {
    const viejo = token({ version_sesion: undefined });
    acceso = { ...acceso, version_sesion: 0 } as ResultadoAcceso;
    await expect(strategy.validate(sinHeader, viejo)).resolves.toMatchObject({ userId: 7 });

    acceso = { ...acceso, version_sesion: 1 } as ResultadoAcceso;
    await expect(strategy.validate(sinHeader, viejo)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('usa el perfil y la empresa de ahora, no los del token', async () => {
    acceso = { permitido: true, perfil: 'JEFE_TECNICO', id_empresa: 2, version_sesion: 4, origen: 'GESTIONADA' };
    await expect(strategy.validate(sinHeader, token({ rol: 'ADMIN' }))).resolves.toMatchObject({
      rol: 'JEFE_TECNICO',
      id_empresa: 2,
    });
  });

  it('un token que dice ADMIN no puede elegir empresa si el perfil vigente no es ADMIN', async () => {
    const r = await strategy.validate({ headers: { [HEADER_EMPRESA_ACTIVA]: '2' } }, token({ rol: 'ADMIN' }));
    expect(r).toMatchObject({ rol: 'TECNICO', id_empresa: 1 });
    expect(empresa).not.toHaveBeenCalled();
  });

  it('el ADMIN vigente si elige empresa', async () => {
    acceso = { permitido: true, perfil: 'ADMIN', id_empresa: 1, version_sesion: 4, origen: 'GESTIONADA' };
    await expect(
      strategy.validate({ headers: { [HEADER_EMPRESA_ACTIVA]: '2' } }, token()),
    ).resolves.toMatchObject({ rol: 'ADMIN', id_empresa: 2 });
  });

  it.each(['SIN_CONCESION_TERRENO', 'CUENTA_INACTIVA', 'ACCESO_PENDIENTE', 'PERFILES_AMBIGUOS'] as const)(
    'una cuenta que perdio el acceso (%s) es 401',
    async (motivo) => {
      acceso = { permitido: false, motivo };
      await expect(strategy.validate(sinHeader, token())).rejects.toBeInstanceOf(UnauthorizedException);
    },
  );

  it('si no se pudo leer el acceso es 503: se deniega, pero no se cierra la sesion', async () => {
    acceso = { permitido: false, motivo: 'ERROR_LECTURA' };
    await expect(strategy.validate(sinHeader, token())).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
