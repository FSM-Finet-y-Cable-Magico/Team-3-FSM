import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service.js';
import { AccesoTerrenoService, type ResultadoAcceso } from './acceso-terreno.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * SC-168, login con el contrato de cuentas del CRM:
 *  - El bloqueo es el de `usuario` (bloqueado_hasta + intentos_fallidos),
 *    compartido con las otras aplicaciones: 5 fallos seguidos bloquean 15
 *    minutos. `intento_fallido` queda solo como historial.
 *  - El perfil y la empresa salen de la regla unica (acceso-terreno.ts), no de
 *    la primera fila de `usuario_rol`.
 *  - El token lleva `version_sesion`, para invalidarlo en todas partes.
 */
const HASH = bcrypt.hashSync('LaBuena.2026', 4);
const EN_UN_RATO = () => new Date(Date.now() + 10 * 60_000);

describe('login (SC-168)', () => {
  let fila: any;
  let acceso: ResultadoAcceso;
  let firmado: any;
  const sumarFallo = jest.fn(async (..._a: any[]): Promise<any> => [{ bloqueado_hasta: null }]);
  const actualizar = jest.fn(async (_a: any) => ({}));
  const historial = jest.fn(async (_a: any) => ({}));
  const resolver = jest.fn(async (_id: number) => acceso);
  let service: AuthService;

  beforeEach(async () => {
    jest.clearAllMocks();
    firmado = null;
    fila = {
      id_usuario: 7,
      id_empresa: 1,
      nombre_usuario: 'tecnico.uno',
      password_hash: HASH,
      activo: true,
      acceso_pendiente: false,
      fecha_eliminacion: null,
      es_password_temporal: false,
      debe_cambiar_password: false,
      intentos_fallidos: 0,
      bloqueado_hasta: null,
    };
    acceso = { permitido: true, perfil: 'TECNICO', id_empresa: 1, version_sesion: 4, origen: 'GESTIONADA' };
    const mod = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: AccesoTerrenoService, useValue: { resolver } },
        {
          provide: JwtService,
          useValue: { sign: (p: unknown) => ((firmado = p), 'token') },
        },
        {
          provide: PrismaService,
          useValue: {
            usuario: { findUnique: jest.fn(async () => fila), update: actualizar },
            intento_fallido: { create: historial },
            $queryRaw: sumarFallo,
          },
        },
      ],
    }).compile();
    service = mod.get(AuthService);
  });

  const entrar = (password = 'LaBuena.2026') => service.login({ nombre_usuario: 'tecnico.uno', password }, '1.2.3.4');

  describe('bloqueo compartido', () => {
    it('una cuenta bloqueada no entra, ni con la clave correcta', async () => {
      fila.bloqueado_hasta = EN_UN_RATO();
      await expect(entrar()).rejects.toBeInstanceOf(ForbiddenException);
      expect(resolver).not.toHaveBeenCalled();
    });

    it('un bloqueo vencido ya no la detiene', async () => {
      fila.bloqueado_hasta = new Date(Date.now() - 60_000);
      await expect(entrar()).resolves.toMatchObject({ token: 'token' });
    });

    it('cada fallo suma en la cuenta, en una sola escritura atomica con 5 fallos y 15 minutos', async () => {
      await expect(entrar('la-que-no-es')).rejects.toBeInstanceOf(UnauthorizedException);

      expect(sumarFallo).toHaveBeenCalledTimes(1);
      const [sql, ...valores] = sumarFallo.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
      expect(sql.join('?')).toMatch(/UPDATE "usuario"/);
      expect(sql.join('?')).toMatch(/RETURNING "bloqueado_hasta"/);
      expect(valores).toEqual(expect.arrayContaining([5, 15, 7]));
    });

    it('el fallo que completa el limite avisa que la cuenta quedo bloqueada', async () => {
      sumarFallo.mockResolvedValueOnce([{ bloqueado_hasta: EN_UN_RATO() }]);
      await expect(entrar('la-que-no-es')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('el fallo sigue quedando en el historial de intentos', async () => {
      await entrar('la-que-no-es').catch(() => {});
      expect(historial).toHaveBeenCalledTimes(1);
    });

    it('si no puede sumar el fallo, igual responde 401', async () => {
      sumarFallo.mockRejectedValueOnce(new Error('permission denied'));
      await expect(entrar('la-que-no-es')).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('entrar bien limpia los fallos acumulados', async () => {
      fila.intentos_fallidos = 3;
      await entrar();
      expect(actualizar).toHaveBeenCalledWith({
        where: { id_usuario: 7 },
        data: { intentos_fallidos: 0, bloqueado_hasta: null },
      });
    });

    it('sin fallos acumulados no escribe nada', async () => {
      await entrar();
      expect(actualizar).not.toHaveBeenCalled();
    });
  });

  describe('perfil, empresa y version de sesion', () => {
    it('el token lleva el perfil, la empresa y la version de la regla unica', async () => {
      acceso = { permitido: true, perfil: 'JEFE_TECNICO', id_empresa: 2, version_sesion: 9, origen: 'GESTIONADA' };
      fila.id_empresa = 2;

      const r = await entrar();

      expect(firmado).toEqual({ userId: 7, nombre_usuario: 'tecnico.uno', rol: 'JEFE_TECNICO', id_empresa: 2, version_sesion: 9 });
      expect(r).toMatchObject({ rol: 'JEFE_TECNICO', id_empresa: 2 });
    });

    it.each(['SIN_CONCESION_TERRENO', 'PERFILES_AMBIGUOS', 'SIN_PERFIL_TERRENO'] as const)(
      'con la clave correcta pero sin acceso a Terreno (%s) responde 403',
      async (motivo) => {
        acceso = { permitido: false, motivo };
        await expect(entrar()).rejects.toBeInstanceOf(ForbiddenException);
        expect(firmado).toBeNull();
      },
    );

    it('si no se pudo leer el acceso responde 503, no deja entrar', async () => {
      acceso = { permitido: false, motivo: 'ERROR_LECTURA' };
      await expect(entrar()).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(firmado).toBeNull();
    });

    it('una cuenta invitada sin aceptar no entra, y se le dice por que', async () => {
      fila.activo = false;
      fila.acceso_pendiente = true;
      await expect(entrar()).rejects.toThrow(/invitaci[oó]n/);
    });
  });
});
