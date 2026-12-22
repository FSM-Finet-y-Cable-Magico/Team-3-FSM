import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { IntegracionesService } from './integraciones.service.js';
import { OrdenesController } from '../ordenes/ordenes.controller.js';

/** SC-255: G8 avisa cuantas OT le quedan a un tecnico antes de desactivarlo. */
describe('OT activas de un tecnico', () => {
  const scope = { grupo: 'G8', empresas: [1] };
  const groupBy = jest.fn(async (_a: any): Promise<any> => [
    { estado: 'ASIGNADA', _count: { id_ot: 2 } },
    { estado: 'PENDIENTE_CLIENTE_AUSENTE', _count: { id_ot: 1 } },
  ]);
  const service = new IntegracionesService({ orden_trabajo: { groupBy } } as any, 'CIERRE');
  const urlOriginal = process.env.FRONTEND_URL;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.FRONTEND_URL = 'https://terreno.example/';
  });
  afterEach(() => {
    if (urlOriginal === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = urlOriginal;
  });

  it('cuenta por estado, dice cuales incluye y enlaza la lista', async () => {
    await expect(service.otActivas(scope, 7, 1)).resolves.toEqual({
      id_usuario: 7,
      id_empresa: 1,
      ot_activas: 3,
      por_estado: { ASIGNADA: 2, EN_CURSO: 0, PENDIENTE_CLIENTE_AUSENTE: 1 },
      estados_incluidos: ['ASIGNADA', 'EN_CURSO', 'PENDIENTE_CLIENTE_AUSENTE'],
      url_listado: 'https://terreno.example/admin/ot?activas=1&id_tecnico=7&id_empresa=1',
    });
    expect(groupBy.mock.calls[0][0].where).toMatchObject({ id_tecnico: 7, id_empresa: 1 });
  });

  it('sin OT responde 0, y sin FRONTEND_URL no inventa un enlace', async () => {
    delete process.env.FRONTEND_URL;
    groupBy.mockResolvedValueOnce([]);
    await expect(service.otActivas(scope, 7, 1)).resolves.toMatchObject({ ot_activas: 0, url_listado: null });
  });

  it('403 fuera del scope y 400 con id invalido, sin consultar', async () => {
    await expect(service.otActivas(scope, 7, 2)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.otActivas(scope, NaN, 1)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.otActivas(scope, 0, 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(groupBy).not.toHaveBeenCalled();
  });

  describe('la lista a la que lleva el enlace', () => {
    const listarOT = jest.fn();
    const ctrl = new OrdenesController({ listarOT } as any);
    const listar = (rol: string, id_tecnico: string) =>
      ctrl.listarOT(
        { userId: 3, id_empresa: 1, rol }, undefined, undefined, undefined, undefined, undefined, undefined, id_tecnico, 'true',
      );

    it('el jefe tecnico filtra por tecnico', () => {
      listar('JEFE_TECNICO', '7');
      expect(listarOT).toHaveBeenCalledWith(1, expect.objectContaining({ id_tecnico: 7, activas: true }));
    });

    it('un tecnico sigue viendo solo las suyas aunque pida las de otro', () => {
      listar('TECNICO', '7');
      expect(listarOT).toHaveBeenCalledWith(1, expect.objectContaining({ id_tecnico: 3 }));
    });

    it('un id invalido es 400 y no llega a la consulta', () => {
      expect(() => listar('ADMIN', 'abc')).toThrow(BadRequestException);
      expect(listarOT).not.toHaveBeenCalled();
    });
  });
});
