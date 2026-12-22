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
const HACE_UN_RATO = () => new Date(Date.now() - 10 * 60_000);

describe('login (SC-168)', () => {
  let fila: any;
  let acceso: ResultadoAcceso;
  let firmado: any;
  // `$queryRaw` se usa para dos cosas: sumar el fallo (UPDATE) y preguntarle
  // a Postgres si el bloqueo sigue vigente (SELECT ... > now()).
  const sumarFallo = jest.fn(async (..._a: any[]): Promise<any> => [{ bloqueado: false, hasta_ms: null }]);
  const bloqueoVigente = jest.fn(async (..._a: any[]): Promise<any> => []);
  const queryRaw = jest.fn(async (sql: TemplateStringsArray, ...v: unknown[]) =>
    sql.join('?').includes('UPDATE') ? sumarFallo(sql, ...v) : bloqueoVigente(sql, ...v),
  );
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
      nombre_completo: 'Técnico Uno',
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
            $queryRaw: queryRaw,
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
      bloqueoVigente.mockResolvedValueOnce([{ hasta_ms: EN_UN_RATO().getTime() }]);
      await expect(entrar()).rejects.toBeInstanceOf(ForbiddenException);
      expect(resolver).not.toHaveBeenCalled();
    });

    it('un bloqueo vencido ya no la detiene', async () => {
      fila.bloqueado_hasta = HACE_UN_RATO();
      await expect(entrar()).resolves.toMatchObject({ token: 'token' });
    });

    it('si el bloqueo sigue vigente lo decide Postgres, no la hora leida por Prisma', async () => {
      // El adaptador de Prisma lee un timestamptz sin su desfase: con la base
      // en hora de Chile, un bloqueo hasta las 17:57-03 llega como 17:57Z y
      // parece vencido hace tres horas. Paso de verdad, probado contra
      // Postgres: la cuenta bloqueada entraba con la clave correcta.
      fila.bloqueado_hasta = HACE_UN_RATO();
      bloqueoVigente.mockResolvedValueOnce([{ hasta_ms: EN_UN_RATO().getTime() }]);

      await expect(entrar()).rejects.toBeInstanceOf(ForbiddenException);
      const [sql, ...valores] = bloqueoVigente.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
      expect(sql.join('?')).toMatch(/"bloqueado_hasta" > now\(\)/);
      expect(valores).toContain(7);
    });

    it('sin bloqueo anotado no consulta nada mas', async () => {
      await entrar();
      expect(bloqueoVigente).not.toHaveBeenCalled();
    });

    it('cada fallo suma en la cuenta, en una sola escritura atomica con 5 fallos y 15 minutos', async () => {
      await expect(entrar('la-que-no-es')).rejects.toBeInstanceOf(UnauthorizedException);

      expect(sumarFallo).toHaveBeenCalledTimes(1);
      const [sql, ...valores] = sumarFallo.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
      expect(sql.join('?')).toMatch(/UPDATE "usuario"/);
      expect(sql.join('?')).toMatch(/RETURNING/);
      expect(sql.join('?')).toMatch(/"bloqueado_hasta" > now\(\)/);
      expect(valores).toEqual(expect.arrayContaining([5, 15, 7]));
    });

    it('el fallo que completa el limite avisa que la cuenta quedo bloqueada', async () => {
      sumarFallo.mockResolvedValueOnce([{ bloqueado: true, hasta_ms: EN_UN_RATO().getTime() }]);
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

      expect(firmado).toEqual({ userId: 7, nombre_usuario: 'tecnico.uno', nombre_completo: 'Técnico Uno', rol: 'JEFE_TECNICO', id_empresa: 2, version_sesion: 9 });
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
