import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { aOrdenHistorial, type FilaHistorial } from './historial-cliente-tecnico.js';
import { OrdenesService } from './ordenes.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CloudinaryService } from '../cloudinary/cloudinary.service.js';
import { DashboardGateway } from '../dashboard/dashboard.gateway.js';
import { FAN_OUT_CIERRE } from './fan-out/fan-out-cierre.js';
import { MOMENTO_FAN_OUT } from './fan-out/momento-fan-out.js';
import { ReparacionesRecurrentesService } from './reparaciones-recurrentes.service.js';
import { SinReagendarService } from './sin-reagendar.service.js';

/**
 * SC-260: el tecnico, en terreno, abre el detalle de las ordenes anteriores
 * del cliente. Solo lectura y con datos recortados: nada de RUT, telefono,
 * llamada de cortesia, ticket ni historial de estados.
 */
const fila = (extra: Partial<FilaHistorial> = {}): FilaHistorial => ({
  id_ot: 40,
  tipo_ot: 'REPARACION',
  estado: 'COMPLETADA',
  fecha_completada: new Date('2026-11-03T18:30:00Z'),
  potencia_optica_dbm: '-21.40' as unknown as FilaHistorial['potencia_optica_dbm'],
  resuelto_remotamente: false,
  observaciones: 'Cliente reporta cortes',
  cierre_equipos: {
    instalados: [{ numero_serie: 'ZTE-NUEVA', accion: 'INSTALADO_EN_CLIENTE', estado_g1: 'Instalado en cliente' }],
    retirados: [
      {
        numero_serie: 'ZTE-A1B2',
        accion: 'RETIRADO_PARA_DIAGNOSTICO',
        estado_g1: 'En revisión',
        con_dano: true,
        diagnostico: 'Equipo quemado',
        observacion_estado_fisico: 'carcasa rota',
      },
    ],
    faltantes: [{ numero_serie: 'PERDIDO1', motivo: 'no lo entregó' }],
    reparacion: { falla_reportada: 'Sin internet desde ayer', solucion_aplicada: 'cambio de conector', resultado: 'RESUELTO' },
    comentario: 'Quedó con buena señal',
  },
  tecnico: { nombre_completo: 'Ana Díaz' },
  categoria_falla: { nombre: 'Sin señal' },
  categoria_falla_otro: null,
  materiales: [{ cantidad: '2' as unknown as FilaHistorial['materiales'][number]['cantidad'], tipo_equipo: { nombre: 'Conector SC/APC' } }],
  fotos: [{ url_cloudinary: 'https://res.cloudinary.com/x/foto.jpg', formato: 'jpg' }],
  ...extra,
});

describe('SC-260 · aOrdenHistorial', () => {
  it('arma la orden campo por campo, con numeros y sin lo que el tecnico no debe ver', () => {
    const r = aOrdenHistorial(fila());

    expect(r).toEqual({
      id_ot: 40,
      tipo_ot: 'REPARACION',
      estado: 'COMPLETADA',
      fecha_completada: '2026-11-03T18:30:00.000Z',
      tecnico: 'Ana Díaz',
      categoria_falla: 'Sin señal',
      potencia_optica_dbm: -21.4,
      resuelto_remotamente: false,
      observaciones: 'Cliente reporta cortes',
      reparacion: { falla_reportada: 'Sin internet desde ayer', solucion_aplicada: 'cambio de conector', resultado: 'RESUELTO' },
      equipos_instalados: [{ numero_serie: 'ZTE-NUEVA', accion: 'INSTALADO_EN_CLIENTE', con_dano: false, diagnostico: null }],
      equipos_retirados: [
        { numero_serie: 'ZTE-A1B2', accion: 'RETIRADO_PARA_DIAGNOSTICO', con_dano: true, diagnostico: 'Equipo quemado' },
      ],
      materiales: [{ nombre: 'Conector SC/APC', cantidad: 2 }],
      fotos: [{ url_cloudinary: 'https://res.cloudinary.com/x/foto.jpg', formato: 'jpg' }],
      comentario: 'Quedó con buena señal',
    });
    // Ninguna clave de mas: los faltantes, la fila completa o lo que Prisma
    // agregue mañana no llegan al celular.
    expect(Object.keys(r).sort()).toEqual(
      [
        'id_ot', 'tipo_ot', 'estado', 'fecha_completada', 'tecnico', 'categoria_falla', 'potencia_optica_dbm',
        'resuelto_remotamente', 'observaciones', 'reparacion', 'equipos_instalados', 'equipos_retirados',
        'materiales', 'fotos', 'comentario',
      ].sort(),
    );
  });

  it('sin cierre guardado: sin reparacion, listas vacias y sin comentario', () => {
    const r = aOrdenHistorial(fila({ cierre_equipos: null, potencia_optica_dbm: null, tecnico: null, categoria_falla: null }));
    expect(r).toMatchObject({
      reparacion: null,
      equipos_instalados: [],
      equipos_retirados: [],
      comentario: null,
      potencia_optica_dbm: null,
      tecnico: null,
      categoria_falla: null,
    });
  });

  it('una falla escrita como «Otro» se muestra con el texto que escribio el tecnico', () => {
    const r = aOrdenHistorial(fila({ categoria_falla: null, categoria_falla_otro: 'Mordedura de roedor' }));
    expect(r.categoria_falla).toBe('Mordedura de roedor');
  });

  it('un cierre con forma vieja o rota no rompe la respuesta', () => {
    const r = aOrdenHistorial(
      fila({ cierre_equipos: { instalados: 'x', retirados: [{ accion: 'X' }], reparacion: { falla_reportada: 3 } } }),
    );
    expect(r).toMatchObject({ equipos_instalados: [], equipos_retirados: [], reparacion: null, comentario: null });
  });
});

describe('SC-260 · OrdenesService.historialClienteTecnico', () => {
  let service: OrdenesService;
  const count = jest.fn(async (_a: any) => 1);
  const findMany = jest.fn(async (_a: any): Promise<any[]> => [fila()]);
  const tecnico = { userId: 7, id_empresa: 1, rol: 'TECNICO' } as any;

  beforeEach(async () => {
    jest.clearAllMocks();
    count.mockImplementation(async () => 1);
    const mod = await Test.createTestingModule({
      providers: [
        OrdenesService,
        { provide: PrismaService, useValue: { orden_trabajo: { count, findMany } } },
        { provide: ReparacionesRecurrentesService, useValue: {} },
        { provide: SinReagendarService, useValue: {} },
        { provide: CloudinaryService, useValue: {} },
        { provide: DashboardGateway, useValue: { emitirActualizacion: jest.fn() } },
        { provide: FAN_OUT_CIERRE, useValue: { nombre: 'doble', notificar: async () => {} } },
        { provide: MOMENTO_FAN_OUT, useValue: 'CIERRE' },
      ],
    }).compile();
    service = mod.get(OrdenesService);
  });

  it('sin una OT suya en curso con ese cliente, 403 y no lee nada', async () => {
    count.mockImplementation(async () => 0);

    await expect(service.historialClienteTecnico(5, tecnico)).rejects.toThrow(ForbiddenException);
    expect(count.mock.calls[0][0].where).toEqual({
      id_cliente: 5,
      id_empresa: 1,
      id_tecnico: 7,
      // Lista de PERMITIDOS, no de excluidos: una OT que volvio a PENDIENTE
      // conserva el id_tecnico y no debe seguir dando acceso.
      estado: { in: ['ASIGNADA', 'EN_CURSO', 'PENDIENTE_CLIENTE_AUSENTE'] },
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('con acceso, lee las ultimas 20 cerradas del cliente y las recorta', async () => {
    const r = await service.historialClienteTecnico(5, tecnico);

    const args = findMany.mock.calls[0][0];
    expect(args.where).toEqual({ id_cliente: 5, id_empresa: 1, estado: { in: ['COMPLETADA', 'PENDIENTE_APROBACION'] } });
    expect(args.take).toBe(20);
    expect(args.orderBy).toEqual([{ fecha_completada: 'desc' }, { id_ot: 'desc' }]);
    expect(r).toEqual([aOrdenHistorial(fila())]);
  });
});
