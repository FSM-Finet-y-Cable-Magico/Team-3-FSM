import { describe, expect, it } from '@jest/globals';
import {
  calcularConsumo,
  mesActual,
  mesDe,
  mesesAnteriores,
  rangoMesOperacion,
  validarMes,
  type OtConsumo,
} from './consumo-mensual.js';

/**
 * SC-240: consumo mensual de materiales y equipos, para que el jefe tecnico
 * sepa cuanto comprar el mes siguiente.
 */
describe('SC-240: meses en hora de Chile', () => {
  it('acepta YYYY-MM y rechaza lo demas', () => {
    expect(validarMes('2026-12')).toEqual({ y: 2026, m: 12 });
    for (const malo of ['2026-13', '12-2026', '2026-1', '2026-00', '']) {
      expect(() => validarMes(malo)).toThrow('YYYY-MM');
    }
  });

  it('el mes va del 1 a las 00:00 de Chile al 1 del mes siguiente', () => {
    expect(rangoMesOperacion(2026, 12)).toEqual({
      desde: new Date('2026-12-01T03:00:00.000Z'),
      hasta: new Date('2027-01-01T03:00:00.000Z'),
    });
  });

  it('cada borde usa su propio offset cuando el mes cruza el cambio de horario', () => {
    // El 1 de abril Chile sigue en UTC-3; el 1 de mayo ya esta en UTC-4.
    expect(rangoMesOperacion(2026, 4)).toEqual({
      desde: new Date('2026-04-01T03:00:00.000Z'),
      hasta: new Date('2026-05-01T04:00:00.000Z'),
    });
  });

  it('una OT cerrada el 31-12 a las 23:30 de Chile es de diciembre aunque en UTC ya sea enero', () => {
    expect(mesDe(new Date('2027-01-01T02:30:00Z'))).toBe('2026-12');
    expect(mesActual(new Date('2027-01-01T02:30:00Z'))).toBe('2026-12');
  });

  it('los meses anteriores van del mas reciente al mas antiguo, cruzando el año', () => {
    expect(mesesAnteriores(2027, 1, 3)).toEqual(['2026-12', '2026-11', '2026-10']);
  });
});

/** Una OT cerrada a mediodia de Chile del dia indicado. */
const ot = (dia: string, tipo_ot: string, extra: Partial<OtConsumo> = {}): OtConsumo => ({
  fecha_completada: new Date(`${dia}T15:00:00Z`),
  tipo_ot,
  estado: 'COMPLETADA',
  materiales: [],
  equipos: [],
  ...extra,
});
const mat = (nombre: string | null, cantidad: string) => ({
  cantidad,
  tipo_equipo: nombre === null ? null : { nombre },
});

describe('SC-240: calcularConsumo', () => {
  const ots: OtConsumo[] = [
    ot('2026-12-03', 'INSTALACION', { materiales: [mat('Cable drop', '80')], equipos: ['ONT ZTE'] }),
    ot('2026-12-10', 'INSTALACION', { materiales: [mat('Cable drop', '100')], equipos: ['ONT ZTE', null] }),
    ot('2026-12-12', 'REPARACION', {
      estado: 'PENDIENTE_APROBACION',
      materiales: [mat('Cable drop', '20')],
      equipos: ['ONT ZTE'],
    }),
    ot('2026-11-20', 'INSTALACION', { materiales: [mat('Cable drop', '60'), mat('Conector SC/APC', '10')] }),
  ];

  it('cuenta las OT del mes, sus instalaciones y lo que espera aprobacion', () => {
    expect(calcularConsumo('2026-12', ots)).toMatchObject({
      mes: '2026-12',
      total_ot: 3,
      instalaciones: 2,
      pendientes_aprobacion: 1,
      meses_promedio: 1,
    });
  });

  it('materiales: total de todas las OT, promedio solo de instalaciones y promedio de meses anteriores', () => {
    expect(calcularConsumo('2026-12', ots).materiales).toEqual([
      { nombre: 'Cable drop', total_mes: 200, promedio_por_instalacion: 90, promedio_mensual: 60 },
      // Solo se uso en noviembre: igual aparece, porque igual hay que comprarlo.
      { nombre: 'Conector SC/APC', total_mes: 0, promedio_por_instalacion: 0, promedio_mensual: 10 },
    ]);
  });

  it('equipos: agrupa por tipo y lo que no esta en inventario va como «Sin identificar»', () => {
    expect(calcularConsumo('2026-12', ots).equipos).toEqual([
      { nombre: 'ONT ZTE', total_mes: 3, promedio_por_instalacion: 1, promedio_mensual: 0 },
      { nombre: 'Sin identificar', total_mes: 1, promedio_por_instalacion: 0.5, promedio_mensual: 0 },
    ]);
  });

  it('sin instalaciones ni meses anteriores con datos, los promedios son null y no cero', () => {
    const r = calcularConsumo('2026-12', [ot('2026-12-05', 'REPARACION', { materiales: [mat('Cable drop', '15')] })]);
    expect(r.meses_promedio).toBe(0);
    expect(r.materiales).toEqual([
      { nombre: 'Cable drop', total_mes: 15, promedio_por_instalacion: null, promedio_mensual: null },
    ]);
  });

  it('un material sin tipo va como «Sin identificar»', () => {
    const r = calcularConsumo('2026-12', [ot('2026-12-05', 'INSTALACION', { materiales: [mat(null, '2')] })]);
    expect(r.materiales[0].nombre).toBe('Sin identificar');
  });

  it('redondea los promedios a 2 decimales', () => {
    const r = calcularConsumo('2026-12', [
      ot('2026-12-01', 'INSTALACION', { materiales: [mat('Cable drop', '100')] }),
      ot('2026-12-02', 'INSTALACION'),
      ot('2026-12-03', 'INSTALACION'),
    ]);
    expect(r.materiales[0].promedio_por_instalacion).toBe(33.33);
  });

  it('el promedio mensual divide solo por los meses anteriores que tuvieron OT', () => {
    const r = calcularConsumo('2026-12', [
      ot('2026-11-10', 'INSTALACION', { materiales: [mat('Cable drop', '90')] }),
      ot('2026-09-10', 'INSTALACION', { materiales: [mat('Cable drop', '30')] }),
      // Agosto queda fuera de los 3 meses anteriores: no cuenta.
      ot('2026-08-10', 'INSTALACION', { materiales: [mat('Cable drop', '999')] }),
    ]);
    expect(r.meses_promedio).toBe(2);
    expect(r.materiales[0].promedio_mensual).toBe(60);
  });

  it('ordena por total del mes, luego por promedio mensual (null al final) y luego por nombre', () => {
    const r = calcularConsumo('2026-12', [
      ot('2026-12-01', 'INSTALACION', {
        materiales: [mat('B', '5'), mat('A', '5'), mat('C', '9')],
      }),
      ot('2026-11-01', 'INSTALACION', { materiales: [mat('Z', '1'), mat('B', '4')] }),
    ]);
    expect(r.materiales.map((f) => f.nombre)).toEqual(['C', 'B', 'A', 'Z']);
  });
});
