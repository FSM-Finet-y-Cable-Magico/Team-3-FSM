import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service.js';
import { AccesoTerrenoService, type ResultadoAcceso } from './acceso-terreno.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * SC-168, cambio de clave propio. En una sola transaccion: clave nueva, las
 * dos marcas de clave temporal en false, `version_sesion` + 1 y el enlace de
 * invitacion o recuperacion del CRM anulado. Despues del commit se entrega un
 * token nuevo con la version vigente: la persona sigue adentro, y todas sus
 * otras sesiones --tambien las del CRM-- quedan invalidas.
 */
describe('cambio de clave propio (SC-168)', () => {
  const pasos: string[] = [];
  let acceso: ResultadoAcceso;
  let firmado: any;
  const actualizar = jest.fn(async (_a: any) => (pasos.push('update'), { id_usuario: 7, nombre_usuario: 'tecnico.uno' }));
  const subirVersion = jest.fn(async (..._a: any[]) => (pasos.push('version'), 1));
  const auditar = jest.fn(async (_a: any) => (pasos.push('auditoria'), {}));
  const transaccion = jest.fn(async (fn: (tx: any) => Promise<unknown>) => {
    pasos.push('begin');
    const r = await fn({ usuario: { update: actualizar }, log_auditoria: { create: auditar }, $executeRaw: subirVersion });
    pasos.push('commit');
    return r;
  });
  const resolver = jest.fn(async (_id: number) => (pasos.push('resolver'), acceso));
  let service: AuthService;

  beforeEach(async () => {
    jest.clearAllMocks();
    pasos.length = 0;
    firmado = null;
    acceso = { permitido: true, perfil: 'TECNICO', id_empresa: 1, version_sesion: 5, origen: 'HEREDADA' };
    const mod = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: AccesoTerrenoService, useValue: { resolver } },
        { provide: JwtService, useValue: { sign: (p: unknown) => ((firmado = p), 'token-nuevo') } },
        { provide: PrismaService, useValue: { $transaction: transaccion } },
      ],
    }).compile();
    service = mod.get(AuthService);
  });

  const cambiar = () =>
    service.cambiarPassword(7, { nueva_password: 'Nueva.Clave.2026', confirmar_password: 'Nueva.Clave.2026' });

  it('escribe clave, marcas y enlace anulado en la transaccion', async () => {
    await cambiar();
    const { where, data } = actualizar.mock.calls[0][0];
    expect(where).toEqual({ id_usuario: 7 });
    expect(data).toMatchObject({
      es_password_temporal: false,
      debe_cambiar_password: false,
      enlace_acceso_hash: null,
      enlace_acceso_vence: null,
    });
    expect(typeof data.password_hash).toBe('string');
  });

  it('sube version_sesion con COALESCE, para que un nulo tambien suba', async () => {
    await cambiar();
    const [sql, ...valores] = subirVersion.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    expect(sql.join('?')).toMatch(/"version_sesion" = COALESCE\("version_sesion", 0\) \+ 1/);
    expect(valores).toContain(7);
  });

  it('emite el token nuevo despues del commit, con la version vigente', async () => {
    const r = await cambiar();

    expect(pasos.indexOf('commit')).toBeLessThan(pasos.indexOf('resolver'));
    expect(['update', 'version', 'auditoria'].every((p) => pasos.indexOf(p) < pasos.indexOf('commit'))).toBe(true);
    expect(firmado).toMatchObject({ userId: 7, version_sesion: 5, rol: 'TECNICO', id_empresa: 1 });
    expect(r).toEqual({ token: 'token-nuevo', rol: 'TECNICO', id_empresa: 1, cambiar_password: false });
  });

  it('si las claves no coinciden no escribe nada', async () => {
    await expect(
      service.cambiarPassword(7, { nueva_password: 'Nueva.Clave.2026', confirmar_password: 'Otra.Clave.2026' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(transaccion).not.toHaveBeenCalled();
  });
});
