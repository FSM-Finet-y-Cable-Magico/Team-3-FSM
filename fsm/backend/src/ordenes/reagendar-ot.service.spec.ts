import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { OrdenesService } from './ordenes.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CloudinaryService } from '../cloudinary/cloudinary.service.js';
import { DashboardGateway } from '../dashboard/dashboard.gateway.js';
import { FAN_OUT_CIERRE } from './fan-out/fan-out-cierre.js';
import { MOMENTO_FAN_OUT } from './fan-out/momento-fan-out.js';
import { ReparacionesRecurrentesService } from './reparaciones-recurrentes.service.js';
import { SinReagendarService } from './sin-reagendar.service.js';

/**
 * SC-228 (sugerencia de Finet): el jefe tecnico mueve la fecha en que el
 * tecnico ira al hogar del cliente, porque el tecnico no alcanza o porque el
 * cliente avisa que no estara. Hasta ahora la fecha solo se fijaba al crear o
 * en la primera asignacion.
 */
describe('SC-228 · reagendar una OT', () => {
  let service: OrdenesService;
  const NUEVA = '2026-12-19T18:00:00.000Z';
  const ahora = new Date('2026-12-17T12:00:00Z');
  const otFindFirst = jest.fn(async (_a: unknown) => null as any);
  const otUpdate = jest.fn(async (_a: unknown) => ({ count: 1 }) as any);
  const historialCreate = jest.fn(async (_a: unknown) => ({}) as any);
  const auditoriaCreate = jest.fn(async (_a: unknown) => ({}) as any);
  const notifDeleteMany = jest.fn(async (_a: unknown) => ({ count: 1 }) as any);
  const emitir = jest.fn();

  const otBase = (extra: Record<string, unknown> = {}) => ({
    id_ot: 1,
    id_empresa: 1,
    id_tecnico: 4,
    estado: 'ASIGNADA',
    fecha_programada: new Date('2026-12-17T13:00:00Z'),
    obs_cliente_ausente: null,
    ...extra,
  });
  const reagendar = (dto: Record<string, unknown> = {}, cuando = ahora) =>
    service.reagendarOT(
      1,
      { fecha_programada: NUEVA, motivo: 'CLIENTE_NO_PUEDE', comentario: 'Llamó', ...dto } as any,
      3,
      1,
      cuando,
    );
  const sinEscrituras = () => {
    expect(otUpdate).not.toHaveBeenCalled();
    expect(historialCreate).not.toHaveBeenCalled();
    expect(auditoriaCreate).not.toHaveBeenCalled();
    expect(notifDeleteMany).not.toHaveBeenCalled();
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const tx = {
      orden_trabajo: { updateMany: otUpdate },
      historial_ot: { create: historialCreate },
      log_auditoria: { create: auditoriaCreate },
      log_notificacion: { deleteMany: notifDeleteMany },
    };
    const prisma = {
      orden_trabajo: { findFirst: otFindFirst },
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };
    const mod = await Test.createTestingModule({
      providers: [
        OrdenesService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: ReparacionesRecurrentesService,
          useValue: { evaluar: jest.fn(async () => ({ activa: false, total_reparaciones_30_dias: 0, ots: [] })) },
        },
        {
          provide: SinReagendarService,
          useValue: { marcasDeEntrada: jest.fn(async () => new Map()), dias: () => 0 },
        },
        { provide: CloudinaryService, useValue: {} },
        { provide: DashboardGateway, useValue: { emitirActualizacion: emitir } },
        { provide: FAN_OUT_CIERRE, useValue: { nombre: 'doble', notificar: async () => {} } },
        { provide: MOMENTO_FAN_OUT, useValue: 'CIERRE' },
      ],
    }).compile();
    service = mod.get(OrdenesService);
    jest.spyOn(service as any, 'obtenerDetalle').mockResolvedValue({ id_ot: 1 } as never);
    otFindFirst.mockResolvedValue(otBase());
  });

  it('ASIGNADA: cambia solo la fecha y deja el estado', async () => {
    await reagendar();

    // El estado y la fecha leidos van en el where: si cambiaron entre la
    // lectura y la escritura, no se toca. La fecha va como rango de 1 ms porque
    // Postgres guarda microsegundos y JS lee milisegundos.
    expect(otUpdate.mock.calls[0][0]).toEqual({
      where: {
        id_ot: 1,
        estado: 'ASIGNADA',
        fecha_programada: { gte: new Date('2026-12-17T13:00:00.000Z'), lt: new Date('2026-12-17T13:00:00.001Z') },
      },
      data: { fecha_programada: new Date(NUEVA) },
    });
    expect((historialCreate.mock.calls[0][0] as any).data).toMatchObject({
      id_ot: 1,
      id_usuario: 3,
      estado_anterior: 'ASIGNADA',
      estado_nuevo: 'ASIGNADA',
      observaciones: 'Reagendada del 17-12-2026 10:00 al 19-12-2026 15:00 · Cliente no estará · Llamó',
    });
  });

  it('busca la OT solo dentro de la empresa del usuario', async () => {
    await reagendar();
    expect(otFindFirst).toHaveBeenCalledWith({ where: { id_ot: 1, id_empresa: 1 } });
  });

  it('PENDIENTE_CLIENTE_AUSENTE: vuelve a ASIGNADA y limpia la observacion de ausencia', async () => {
    otFindFirst.mockResolvedValue(otBase({ estado: 'PENDIENTE_CLIENTE_AUSENTE', obs_cliente_ausente: 'No abrió' }));

    await reagendar({ motivo: 'CLIENTE_AUSENTE' });

    expect((otUpdate.mock.calls[0][0] as any).data).toEqual({
      fecha_programada: new Date(NUEVA),
      estado: 'ASIGNADA',
      obs_cliente_ausente: null,
    });
    expect((historialCreate.mock.calls[0][0] as any).data).toMatchObject({
      estado_anterior: 'PENDIENTE_CLIENTE_AUSENTE',
      estado_nuevo: 'ASIGNADA',
    });
  });

  it('PENDIENTE sin fecha previa se reagenda', async () => {
    otFindFirst.mockResolvedValue(otBase({ estado: 'PENDIENTE', id_tecnico: null, fecha_programada: null }));

    await reagendar();

    expect((historialCreate.mock.calls[0][0] as any).data.observaciones).toMatch(
      /^Reagendada para el 19-12-2026 15:00 \(no tenía fecha\)/,
    );
    expect((otUpdate.mock.calls[0][0] as any).data).toEqual({ fecha_programada: new Date(NUEVA) });
    // Sin fecha previa, la guarda exige que siga sin fecha.
    expect((otUpdate.mock.calls[0][0] as any).where).toEqual({ id_ot: 1, estado: 'PENDIENTE', fecha_programada: null });
  });

  it('si otro jefe la reagendo entretanto (mismo estado): 409 y el historial no miente', async () => {
    // Observacion de Eduardo en #166: dos jefes reagendan la misma OT ASIGNADA
    // a la vez. El estado no cambia, asi que solo la fecha delata que el
    // segundo leyo un valor viejo; sin la guarda, su historial decia
    // "del 17-12 10:00" cuando lo que reemplazaba era la fecha del primero.
    otUpdate.mockResolvedValueOnce({ count: 0 });

    await expect(reagendar()).rejects.toThrow(ConflictException);
    expect(historialCreate).not.toHaveBeenCalled();
    expect(auditoriaCreate).not.toHaveBeenCalled();
  });

  it('deja la auditoria REAGENDAR_OT con fecha y motivo anterior/nuevo', async () => {
    await reagendar();

    expect((auditoriaCreate.mock.calls[0][0] as any).data).toMatchObject({
      id_usuario: 3,
      accion: 'REAGENDAR_OT',
      entidad_afectada: 'orden_trabajo',
      id_entidad_afectada: 1,
      valor_anterior: { fecha_programada: '2026-12-17T13:00:00.000Z', estado: 'ASIGNADA' },
      valor_nuevo: { fecha_programada: NUEVA, estado: 'ASIGNADA', motivo: 'CLIENTE_NO_PUEDE', comentario: 'Llamó' },
    });
  });

  it('anula los avisos de mantencion programados y lo informa', async () => {
    const resultado = await reagendar();

    expect(notifDeleteMany).toHaveBeenCalledWith({ where: { id_ot: 1, estado_envio: 'PROGRAMADO' } });
    expect(resultado).toEqual({ id_ot: 1, avisos_anulados: 1 });
  });

  it('avisa al dashboard despues del commit', async () => {
    await reagendar();
    expect(emitir).toHaveBeenCalledWith(1, { tipo: 'OT_ACTUALIZADA', id_ot: 1 });
  });

  it('si la OT cambio de estado entre la lectura y la escritura: 409 y nada mas se escribe', async () => {
    // Otro jefe la cancelo, o el tecnico la inicio, mientras este reagendaba.
    // Sin la guarda, reagendar revivia una OT CANCELADA a ASIGNADA.
    otFindFirst.mockResolvedValue(otBase({ estado: 'PENDIENTE_CLIENTE_AUSENTE' }));
    otUpdate.mockResolvedValueOnce({ count: 0 });

    await expect(reagendar()).rejects.toThrow(ConflictException);
    expect(historialCreate).not.toHaveBeenCalled();
    expect(auditoriaCreate).not.toHaveBeenCalled();
    expect(notifDeleteMany).not.toHaveBeenCalled();
    expect(emitir).not.toHaveBeenCalled();
  });

  it('OT de otra empresa o inexistente: 404 y no escribe', async () => {
    otFindFirst.mockResolvedValue(null);

    await expect(reagendar()).rejects.toThrow(NotFoundException);
    sinEscrituras();
  });

  it.each(['EN_CURSO', 'COMPLETADA', 'CANCELADA', 'PENDIENTE_APROBACION'])(
    '%s: 400 con el estado actual',
    async (estado) => {
      otFindFirst.mockResolvedValue(otBase({ estado }));

      const error = await reagendar().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as Error).message).toContain(estado);
      sinEscrituras();
    },
  );

  it('fecha pasada o igual a ahora: 400', async () => {
    await expect(reagendar({ fecha_programada: ahora.toISOString() })).rejects.toThrow(BadRequestException);
    await expect(reagendar({ fecha_programada: '2026-12-16T12:00:00.000Z' })).rejects.toThrow(BadRequestException);
    sinEscrituras();
  });

  it('fecha igual a la actual: 400', async () => {
    await expect(
      reagendar({ fecha_programada: '2026-12-17T13:00:00.000Z' }, new Date('2026-12-16T12:00:00Z')),
    ).rejects.toThrow('igual');
    sinEscrituras();
  });

  it('OTRO con comentario vacio o de espacios: 400 y no escribe', async () => {
    await expect(reagendar({ motivo: 'OTRO', comentario: '   ' })).rejects.toThrow(BadRequestException);
    await expect(reagendar({ motivo: 'OTRO', comentario: undefined })).rejects.toThrow(BadRequestException);
    sinEscrituras();
  });
});
