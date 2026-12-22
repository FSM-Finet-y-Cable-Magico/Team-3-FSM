import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service.js';
import { DashboardService } from './dashboard.service.js';
import { SinReagendarService } from '../ordenes/sin-reagendar.service.js';
import { filtroEstadoTicket } from '../tickets/tickets.constants.js';

/**
 * SC-242: el dashboard dice cuantos tickets esperan algo del jefe tecnico
 * (ABIERTO y EN_PROGRESO, de cualquier origen) y cuantos tienen el SLA
 * vencido. Los DERIVADO_OT no cuentan: ya figuran como OT.
 */
describe('dashboard · tickets abiertos (SC-242)', () => {
  let service: DashboardService;
  const tickets = jest.fn(async (_args: any): Promise<any[]> => []);
  const ahora = new Date('2026-12-21T15:00:00Z');
  const haceHoras = (h: number) => new Date(ahora.getTime() - h * 3_600_000);

  beforeEach(async () => {
    jest.clearAllMocks();
    tickets.mockImplementation(async () => []);
    const vacio = jest.fn(async () => [] as unknown[]);
    const cero = jest.fn(async () => 0);
    const mod = await Test.createTestingModule({
      providers: [
        DashboardService,
        {
          provide: PrismaService,
          useValue: {
            orden_trabajo: { groupBy: vacio, count: cero, findMany: vacio },
            usuario: { findMany: vacio },
            cliente: { count: cero },
            historial_ot: { count: cero },
            ticket: { findMany: tickets },
            $queryRaw: vacio,
          },
        },
        { provide: SinReagendarService, useValue: { contarVencidas: jest.fn(async () => 0) } },
      ],
    }).compile();
    service = mod.get(DashboardService);
  });

  it('cuenta ABIERTO y EN_PROGRESO de la empresa, con la traduccion del vocabulario del portal', async () => {
    await service.indicadoresDelDia(1, ahora);

    expect(tickets.mock.calls[0][0].where).toEqual({
      id_empresa: 1,
      OR: [filtroEstadoTicket('ABIERTO'), filtroEstadoTicket('EN_PROGRESO')],
    });
  });

  it('dice cuantos tienen el SLA vencido; sin SLA nunca vence', async () => {
    tickets.mockImplementation(async () => [
      { fecha_creacion: haceHoras(5), categoria: { sla_horas: 4 } },
      { fecha_creacion: haceHoras(1), categoria: { sla_horas: 24 } },
      { fecha_creacion: haceHoras(100), categoria: { sla_horas: null } },
    ]);

    const r = await service.indicadoresDelDia(1, ahora);

    expect(r.tickets_abiertos).toEqual({ total: 3, sla_vencido: 1 });
  });
});
