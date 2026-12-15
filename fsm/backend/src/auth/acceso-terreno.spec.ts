import { describe, expect, it, jest } from '@jest/globals';
import { AccesoTerrenoService, evaluarAcceso, type CuentaParaAcceso } from './acceso-terreno.js';
import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * SC-168, contrato de cuentas con el CRM. Quien entra a Terreno y con que
 * perfil se decide aca, en un solo lugar: lo usan el login, cada peticion HTTP
 * y los paneles en tiempo real.
 */
const cuenta = (extra: Partial<CuentaParaAcceso> = {}): CuentaParaAcceso => ({
  id_usuario: 7,
  nombre_usuario: 'tecnico.uno',
  id_empresa: 1,
  activo: true,
  fecha_eliminacion: null,
  acceso_pendiente: false,
  version_sesion: 3,
  roles: [],
  gestion_accesos: null,
  ...extra,
});

const roles = (...nombres: string[]) => nombres.map((nombre_rol) => ({ rol: { nombre_rol } }));
const gestionada = (...accesos: { perfil: string; id_empresa: number | null }[]) => ({ accesos });

describe('cuenta gestionada por el CRM', () => {
  it('usa solo su concesion TERRENO, aunque tenga roles globales', () => {
    const r = evaluarAcceso(
      cuenta({ roles: roles('Administrador'), gestion_accesos: gestionada({ perfil: 'TECNICO', id_empresa: 1 }) }),
    );
    expect(r).toEqual({ permitido: true, perfil: 'TECNICO', id_empresa: 1, version_sesion: 3, origen: 'GESTIONADA' });
  });

  it('sin concesion TERRENO no entra, aunque sea Administrador del CRM', () => {
    const r = evaluarAcceso(cuenta({ roles: roles('Administrador'), gestion_accesos: gestionada() }));
    expect(r).toMatchObject({ permitido: false, motivo: 'SIN_CONCESION_TERRENO' });
  });

  it('no entra si la empresa de la concesion no es su empresa base', () => {
    const r = evaluarAcceso(cuenta({ gestion_accesos: gestionada({ perfil: 'JEFE_TECNICO', id_empresa: 2 }) }));
    expect(r).toMatchObject({ permitido: false, motivo: 'EMPRESA_NO_COINCIDE' });
  });

  it('no entra con un perfil que no es de Terreno', () => {
    const r = evaluarAcceso(cuenta({ gestion_accesos: gestionada({ perfil: 'Comercial', id_empresa: 1 }) }));
    expect(r).toMatchObject({ permitido: false, motivo: 'SIN_CONCESION_TERRENO' });
  });
});

describe('cuenta heredada (sin fila de gestion)', () => {
  it('traduce su rol global al perfil del FSM', () => {
    expect(evaluarAcceso(cuenta({ roles: roles('Terreno') }))).toEqual({
      permitido: true,
      perfil: 'TECNICO',
      id_empresa: 1,
      version_sesion: 3,
      origen: 'HEREDADA',
    });
  });

  it('dos nombres del mismo perfil cuentan como uno', () => {
    expect(evaluarAcceso(cuenta({ roles: roles('TECNICO', 'Terreno') }))).toMatchObject({
      permitido: true,
      perfil: 'TECNICO',
    });
  });

  it('ignora los roles que no son de Terreno', () => {
    expect(evaluarAcceso(cuenta({ roles: roles('Inventario', 'Administrador', 'Comercial') }))).toMatchObject({
      permitido: true,
      perfil: 'ADMIN',
    });
  });

  it('con dos perfiles distintos se rechaza, en vez de elegir el primero', () => {
    const r = evaluarAcceso(cuenta({ roles: roles('Terreno', 'Administrador') }));
    expect(r).toMatchObject({ permitido: false, motivo: 'PERFILES_AMBIGUOS' });
  });

  it('sin ningun perfil de Terreno no entra', () => {
    const r = evaluarAcceso(cuenta({ roles: roles('Soporte') }));
    expect(r).toMatchObject({ permitido: false, motivo: 'SIN_PERFIL_TERRENO' });
  });

  it('sin empresa no entra: las consultas filtran por ella', () => {
    const r = evaluarAcceso(cuenta({ id_empresa: null, roles: roles('Administrador') }));
    expect(r).toMatchObject({ permitido: false, motivo: 'SIN_EMPRESA' });
  });
});

describe('estado de la cuenta, para las dos', () => {
  it.each([
    ['inexistente', null, 'CUENTA_INEXISTENTE'],
    ['inactiva', cuenta({ activo: false, roles: roles('Terreno') }), 'CUENTA_INACTIVA'],
    ['eliminada', cuenta({ fecha_eliminacion: new Date(), roles: roles('Terreno') }), 'CUENTA_ELIMINADA'],
    [
      'invitada sin aceptar',
      cuenta({ activo: false, acceso_pendiente: true, gestion_accesos: gestionada({ perfil: 'TECNICO', id_empresa: 1 }) }),
      'ACCESO_PENDIENTE',
    ],
  ])('rechaza una cuenta %s', (_n, c, motivo) => {
    expect(evaluarAcceso(c as CuentaParaAcceso | null)).toMatchObject({ permitido: false, motivo });
  });

  it('una version de sesion nula cuenta como cero', () => {
    expect(evaluarAcceso(cuenta({ version_sesion: null, roles: roles('Terreno') }))).toMatchObject({
      version_sesion: 0,
    });
  });
});

describe('AccesoTerrenoService', () => {
  it('lee la cuenta con sus roles y su concesion TERRENO', async () => {
    const findUnique = jest.fn(async (_a: any) => cuenta({ roles: roles('Terreno') }));
    const service = new AccesoTerrenoService({ usuario: { findUnique } } as unknown as PrismaService);

    await expect(service.resolver(7)).resolves.toMatchObject({ permitido: true, perfil: 'TECNICO' });
    const args = findUnique.mock.calls[0][0];
    expect(args.where).toEqual({ id_usuario: 7 });
    expect(args.select.gestion_accesos.select.accesos.where).toEqual({ modulo: 'TERRENO' });
  });

  it('si la lectura falla, deniega en vez de dejar pasar', async () => {
    const findUnique = jest.fn(async () => {
      throw new Error('permission denied for table g8_usuario_gestion_accesos');
    });
    const service = new AccesoTerrenoService({ usuario: { findUnique } } as unknown as PrismaService);

    await expect(service.resolver(7)).resolves.toMatchObject({ permitido: false, motivo: 'ERROR_LECTURA' });
  });
});
