import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service.js';
import { AccesoTerrenoService } from './acceso-terreno.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** SC-255: se entra con el correo o con el nombre de usuario. */
const HASH = bcrypt.hashSync('LaBuena.2026', 4);
const CUENTAS = [
  { id_usuario: 7, nombre_usuario: 'tecnico.uno', email: 'uno@finet.cl', nombre_completo: 'Técnico Uno' },
  // Creada por el CRM, sin nombre de usuario.
  { id_usuario: 8, nombre_usuario: null, email: 'dos@finet.cl', nombre_completo: 'José Dos' },
].map((c) => ({ ...c, id_empresa: 1, password_hash: HASH, activo: true, fecha_eliminacion: null }));

describe('login con correo o nombre de usuario (SC-255)', () => {
  let firmado: any;
  const buscar = jest.fn(
    async ({ where }: any) =>
      CUENTAS.find((c) => Object.entries(where).every(([k, v]) => c[k as keyof typeof c] === v)) ?? null,
  );
  const historial = jest.fn(async (_a: any) => ({}));
  const sumarFallo = jest.fn(async (..._a: any[]) => [{ bloqueado: false, hasta_ms: null }]);
  let service: AuthService;

  beforeEach(async () => {
    jest.clearAllMocks();
    firmado = null;
    const acceso = { permitido: true, perfil: 'TECNICO', id_empresa: 1, version_sesion: 0, origen: 'GESTIONADA' };
    const mod = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: AccesoTerrenoService, useValue: { resolver: async () => acceso } },
        { provide: JwtService, useValue: { sign: (p: unknown) => ((firmado = p), 'token') } },
        {
          provide: PrismaService,
          useValue: { usuario: { findUnique: buscar }, intento_fallido: { create: historial }, $queryRaw: sumarFallo },
        },
      ],
    }).compile();
    service = mod.get(AuthService);
  });

  const entrar = (nombre_usuario: string, password = 'LaBuena.2026') =>
    service.login({ nombre_usuario, password }, '1.2.3.4');

  it.each(['tecnico.uno', 'uno@finet.cl', '  Uno@FiNet.CL '])('"%s" entra a la misma cuenta', async (identificador) => {
    await entrar(identificador);
    expect(firmado).toMatchObject({ userId: 7, nombre_usuario: 'tecnico.uno' });
  });

  it('una cuenta sin nombre de usuario entra, y el token trae su nombre para mostrarlo', async () => {
    await entrar('dos@finet.cl');
    expect(firmado).toMatchObject({ userId: 8, nombre_usuario: null, nombre_completo: 'José Dos' });
  });

  it('un correo desconocido responde lo mismo que una clave mala', async () => {
    const desconocido: any = await entrar('nadie@finet.cl').catch((e) => e);
    const claveMala: any = await entrar('uno@finet.cl', 'la-que-no-es').catch((e) => e);
    expect(desconocido).toBeInstanceOf(UnauthorizedException);
    expect(claveMala).toBeInstanceOf(UnauthorizedException);
    expect(claveMala.message).toBe(desconocido.message);
  });

  it('la clave mala suma en la misma cuenta: el bloqueo no se evita alternando', async () => {
    await entrar('uno@finet.cl', 'la-que-no-es').catch(() => {});
    await entrar('tecnico.uno', 'la-que-no-es').catch(() => {});
    expect(sumarFallo.mock.calls.map((c) => c.at(-1))).toEqual([7, 7]);
  });

  it('un correo mas largo que la columna del historial queda anotado, recortado', async () => {
    await entrar(`${'a'.repeat(60)}@finet.cl`).catch(() => {});
    expect(historial.mock.calls[0][0].data.rut_intentado).toBe('a'.repeat(50));
  });
});
