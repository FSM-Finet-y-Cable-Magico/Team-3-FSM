import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ReportesService } from './reportes.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * SC-240: lo que `consumoMensual` lee de la base. El calculo en si esta probado
 * en `consumo-mensual.spec.ts`.
 */
describe('SC-240: ReportesService.consumoMensual', () => {
  const findMany = jest.fn(async (_a: any): Promise<any[]> => []);
  const unidades = jest.fn(async (_a: any): Promise<any[]> => []);
  let service: ReportesService;

  beforeEach(async () => {
    jest.clearAllMocks();
    findMany.mockImplementation(async () => []);
    unidades.mockImplementation(async () => []);
    const mod = await Test.createTestingModule({
      providers: [
        ReportesService,
        {
          provide: PrismaService,
          useValue: { orden_trabajo: { findMany }, unidad_equipo: { findMany: unidades } },
        },
      ],
    }).compile();
    service = mod.get(ReportesService);
  });

  it('lee el mes elegido y los 3 anteriores, en hora de Chile, cerradas y por aprobar', async () => {
    await service.consumoMensual(1, '2026-12');

    expect(findMany.mock.calls[0][0].where).toEqual({
      id_empresa: 1,
      estado: { in: ['COMPLETADA', 'PENDIENTE_APROBACION'] },
      // El 1-09 Chile sigue en UTC-4 (el horario de verano empieza el 6-09);
      // el 1-01 ya esta en UTC-3.
      fecha_completada: { gte: new Date('2026-09-01T04:00:00.000Z'), lt: new Date('2027-01-01T03:00:00.000Z') },
    });
  });

  it('busca el tipo solo de los equipos instalados y el que no esta en inventario va como «Sin identificar»', async () => {
    findMany.mockImplementation(async () => [
      {
        fecha_completada: new Date('2026-12-05T15:00:00Z'),
        tipo_ot: 'INSTALACION',
        estado: 'COMPLETADA',
        materiales: [],
        cierre_equipos: {
          instalados: [{ numero_serie: 'ZTE1' }, { numero_serie: 'X9' }],
          retirados: [{ numero_serie: 'OLD' }],
        },
      },
    ]);
    unidades.mockImplementation(async () => [{ numero_serie: 'ZTE1', tipo_equipo: { nombre: 'ONT ZTE' } }]);

    const r = await service.consumoMensual(1, '2026-12');

    expect(unidades.mock.calls[0][0].where).toEqual({ numero_serie: { in: ['ZTE1', 'X9'], mode: 'insensitive' } });
    expect(r.equipos.map((e) => [e.nombre, e.total_mes])).toEqual([
      ['ONT ZTE', 1],
      ['Sin identificar', 1],
    ]);
  });

  it('encuentra la serie aunque el inventario la guarde en minusculas, como el cierre', async () => {
    // El cierre sube la serie a mayusculas y valida contra el inventario sin
    // distinguir mayusculas; el reporte tiene que encontrarla igual.
    findMany.mockImplementation(async () => [
      {
        fecha_completada: new Date('2026-12-05T15:00:00Z'),
        tipo_ot: 'INSTALACION',
        estado: 'COMPLETADA',
        materiales: [],
        cierre_equipos: { instalados: [{ numero_serie: 'ZTE-A1B2' }] },
      },
    ]);
    unidades.mockImplementation(async () => [{ numero_serie: 'zte-a1b2', tipo_equipo: { nombre: 'ONT ZTE' } }]);

    const r = await service.consumoMensual(1, '2026-12');

    expect(unidades.mock.calls[0][0].where).toEqual({ numero_serie: { in: ['ZTE-A1B2'], mode: 'insensitive' } });
    expect(r.equipos.map((e) => e.nombre)).toEqual(['ONT ZTE']);
  });

  it('marca el mes en curso, que todavia no esta completo', async () => {
    const ahora = new Date('2026-12-17T15:00:00Z');
    expect((await service.consumoMensual(1, '2026-12', ahora)).en_curso).toBe(true);
    expect((await service.consumoMensual(1, '2026-11', ahora)).en_curso).toBe(false);
  });

  it('sin equipos instalados no consulta el inventario', async () => {
    findMany.mockImplementation(async () => [
      {
        fecha_completada: new Date('2026-12-05T15:00:00Z'),
        tipo_ot: 'REPARACION',
        estado: 'COMPLETADA',
        materiales: [{ cantidad: '3', tipo_equipo: { nombre: 'Cable drop' } }],
        cierre_equipos: null,
      },
    ]);

    const r = await service.consumoMensual(1, '2026-12');

    expect(unidades).not.toHaveBeenCalled();
    expect(r.materiales[0]).toMatchObject({ nombre: 'Cable drop', total_mes: 3 });
  });

  it('sin mes, toma el mes en curso de Chile', async () => {
    const r = await service.consumoMensual(1, undefined, new Date('2027-01-01T02:30:00Z'));
    expect(r.mes).toBe('2026-12');
  });

  it('rechaza un mes mal escrito', async () => {
    await expect(service.consumoMensual(1, '2026-13')).rejects.toThrow(BadRequestException);
  });
});
