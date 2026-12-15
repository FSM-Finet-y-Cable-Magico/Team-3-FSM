import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { OrdenesService } from './ordenes.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CloudinaryService } from '../cloudinary/cloudinary.service.js';
import { DashboardGateway } from '../dashboard/dashboard.gateway.js';
import { FAN_OUT_CIERRE } from './fan-out/fan-out-cierre.js';
import { MOMENTO_FAN_OUT } from './fan-out/momento-fan-out.js';
import { ReparacionesRecurrentesService } from './reparaciones-recurrentes.service.js';
import { SinReagendarService } from './sin-reagendar.service.js';
import { tecnicoAsignable } from '../auth/acceso-terreno.js';

/**
 * SC-168, selectores de tecnicos. Un tecnico asignable es una cuenta activa,
 * vigente, ya activada y de la empresa, con perfil TECNICO en Terreno:
 *  - gestionada por el CRM: por su concesion TERRENO/TECNICO en esa empresa,
 *    sin exigirle una fila global 'Terreno';
 *  - heredada: por su rol global, y sin otro perfil de Terreno (esas cuentas
 *    no pueden entrar, asi que tampoco se les asignan OT).
 * Antes, asignar o reasignar solo miraba que la cuenta estuviera activa y en
 * la empresa: se le podia asignar una OT a un administrador.
 */
describe('filtro de tecnico asignable', () => {
  const f = tecnicoAsignable(1) as any;

  it('exige cuenta activa, vigente, ya activada y de la empresa', () => {
    expect(f).toMatchObject({ id_empresa: 1, activo: true, fecha_eliminacion: null, acceso_pendiente: false });
  });

  it('a la gestionada la reconoce por su concesion TERRENO/TECNICO en esa empresa', () => {
    expect(f.OR).toContainEqual({
      gestion_accesos: { is: { accesos: { some: { modulo: 'TERRENO', perfil: 'TECNICO', id_empresa: 1 } } } },
    });
  });

  it('a la heredada, por su rol global, sin otro perfil de Terreno', () => {
    const heredada = f.OR.find((o: any) => o.gestion_accesos?.is === null);
    expect(heredada.roles.some.rol.nombre_rol.in).toEqual(expect.arrayContaining(['TECNICO', 'Terreno']));
    expect(heredada.NOT.roles.some.rol.nombre_rol.in).toEqual(
      expect.arrayContaining(['ADMIN', 'Administrador', 'JEFE_TECNICO']),
    );
  });
});

describe('las OT solo se asignan a tecnicos asignables', () => {
  let service: OrdenesService;
  const otFindFirst = jest.fn(async (_a: unknown) => null as any);
  const usuarioFindFirst = jest.fn(async (_a: unknown) => null as any);
  const usuarioFindMany = jest.fn(async (_a: unknown) => [] as any);

  beforeEach(async () => {
    jest.clearAllMocks();
    const prisma = {
      orden_trabajo: { findFirst: otFindFirst },
      usuario: { findFirst: usuarioFindFirst, findMany: usuarioFindMany },
    };
    const mod = await Test.createTestingModule({
      providers: [
        OrdenesService,
        { provide: PrismaService, useValue: prisma },
        { provide: ReparacionesRecurrentesService, useValue: {} },
        { provide: SinReagendarService, useValue: {} },
        { provide: CloudinaryService, useValue: {} },
        { provide: DashboardGateway, useValue: {} },
        { provide: FAN_OUT_CIERRE, useValue: { nombre: 'doble', notificar: async () => {} } },
        { provide: MOMENTO_FAN_OUT, useValue: 'CIERRE' },
      ],
    }).compile();
    service = mod.get(OrdenesService);
  });

  it('el listado de tecnicos usa el filtro', async () => {
    await service.listarTecnicos(1);
    expect((usuarioFindMany.mock.calls[0][0] as any).where).toEqual(tecnicoAsignable(1));
  });

  it('asignar busca al tecnico con el filtro, y si no lo es responde 404', async () => {
    otFindFirst.mockResolvedValue({ id_ot: 1, id_empresa: 1, estado: 'PENDIENTE', id_tecnico: null });

    await expect(service.asignarTecnico(1, { id_tecnico: 8 }, 3, 1)).rejects.toBeInstanceOf(NotFoundException);
    expect((usuarioFindFirst.mock.calls[0][0] as any).where).toEqual({ id_usuario: 8, ...tecnicoAsignable(1) });
  });

  it('reasignar tambien', async () => {
    otFindFirst.mockResolvedValue({ id_ot: 1, id_empresa: 1, estado: 'ASIGNADA', id_tecnico: 4 });

    await expect(service.reasignarTecnico(1, { id_tecnico: 8 }, 3, 1)).rejects.toBeInstanceOf(NotFoundException);
    expect((usuarioFindFirst.mock.calls[0][0] as any).where).toEqual({ id_usuario: 8, ...tecnicoAsignable(1) });
  });
});
