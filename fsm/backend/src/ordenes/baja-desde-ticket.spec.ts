import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { ConflictException } from '@nestjs/common';
import { OrdenesService } from './ordenes.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CloudinaryService } from '../cloudinary/cloudinary.service.js';
import { DashboardGateway } from '../dashboard/dashboard.gateway.js';
import { FAN_OUT_CIERRE } from './fan-out/fan-out-cierre.js';
import { MOMENTO_FAN_OUT } from './fan-out/momento-fan-out.js';
import { ReparacionesRecurrentesService } from './reparaciones-recurrentes.service.js';
import { SinReagendarService } from './sin-reagendar.service.js';

/**
 * Una OT de BAJA creada en el FSM (al derivar un ticket de termino de
 * servicio) tiene que quedar igual que la que pide el CRM por
 * `/integraciones/ordenes-baja`:
 *  - con la caja del cliente, o al aprobar el retiro el puerto no se libera;
 *  - una sola por cliente: si ya hay una baja en curso, no se crea otra.
 */
describe('OT de BAJA creada en el FSM', () => {
  let bajaActiva: { id_ot: number; estado: string } | null;
  let puertoOcupado: { id_caja_nap: number } | null;
  const crearOt = jest.fn(async (a: any) => ({ id_ot: 901, ...a.data }));
  let service: OrdenesService;

  beforeEach(async () => {
    jest.clearAllMocks();
    bajaActiva = null;
    puertoOcupado = { id_caja_nap: 5 };
    const tx = {
      orden_trabajo: { create: crearOt },
      historial_ot: { create: jest.fn(async () => ({})) },
      log_auditoria: { create: jest.fn(async () => ({})) },
      puerto_nap: { update: jest.fn(async () => ({})) },
    };
    const mod = await Test.createTestingModule({
      providers: [
        OrdenesService,
        {
          provide: PrismaService,
          useValue: {
            cliente: {
              findFirst: jest.fn(async () => ({ id_cliente: 10, es_conflictivo: false, direcciones: [] })),
            },
            lista_negra: { findMany: jest.fn(async () => []) },
            puerto_nap: {
              findFirst: jest.fn(async (a: any) =>
                a.where.id_cliente_asociado === 10 && a.where.estado === 'OCUPADO' ? puertoOcupado : null,
              ),
            },
            registro_ont: { findMany: jest.fn(async () => []) },
            orden_trabajo: {
              findFirst: jest.fn(async (a: any) =>
                a.where.tipo_ot === 'BAJA' && a.where.id_cliente === 10 ? bajaActiva : null,
              ),
              findUnique: jest.fn(async () => ({
                id_ot: 901,
                fecha_creacion: new Date(),
                cliente: null,
                direccion: null,
                solicitud_integracion: null,
              })),
            },
            $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
          },
        },
        { provide: ReparacionesRecurrentesService, useValue: { evaluar: jest.fn() } },
        { provide: SinReagendarService, useValue: {} },
        { provide: CloudinaryService, useValue: {} },
        { provide: DashboardGateway, useValue: { emitirActualizacion: jest.fn() } },
        { provide: FAN_OUT_CIERRE, useValue: { nombre: 'doble', notificar: jest.fn() } },
        { provide: MOMENTO_FAN_OUT, useValue: 'CIERRE' },
      ],
    }).compile();
    service = mod.get(OrdenesService);
  });

  const baja = { rut_cliente: '12345678-5', tipo_ot: 'BAJA' };

  it('liga la caja del puerto que ocupa el cliente, para liberarlo al aprobar', async () => {
    await service.crearOT(baja, 3, 1, { id_ticket: 7, rol: 'JEFE_TECNICO' });
    expect(crearOt).toHaveBeenCalledWith({
      data: expect.objectContaining({ tipo_ot: 'BAJA', id_caja_nap: 5, id_ticket: 7 }),
    });
  });

  it('no crea una segunda baja si el cliente ya tiene una en curso', async () => {
    bajaActiva = { id_ot: 880, estado: 'ASIGNADA' };
    await expect(service.crearOT(baja, 3, 1, { id_ticket: 7, rol: 'JEFE_TECNICO' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(crearOt).not.toHaveBeenCalled();
  });

  it('una reparacion no busca caja ni bajas en curso', async () => {
    await service.crearOT({ rut_cliente: '12345678-5', tipo_ot: 'REPARACION' }, 3, 1, { rol: 'JEFE_TECNICO' });
    expect(crearOt).toHaveBeenCalledWith({
      data: expect.not.objectContaining({ id_caja_nap: expect.anything() }),
    });
  });
});
