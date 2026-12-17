import { describe, expect, it } from '@jest/globals';
import { observacionReagendamiento } from './reagendar-ot.js';

/**
 * SC-228: el historial de la OT es donde el jefe y el tecnico ven por que se
 * movio la visita. Las horas van en la zona de operacion, no en la del
 * servidor: el VPS corre en UTC.
 */
describe('observacionReagendamiento', () => {
  it('arma la observacion con horas de Santiago, motivo y comentario', () => {
    expect(
      observacionReagendamiento(
        new Date('2026-12-17T13:00:00Z'),
        new Date('2026-12-19T18:00:00Z'),
        'CLIENTE_NO_PUEDE',
        '  Llamó, no estará  ',
      ),
    ).toBe('Reagendada del 17-12-2026 10:00 al 19-12-2026 15:00 · Cliente no estará · Llamó, no estará');
  });

  it('sin comentario no deja el separador colgando', () => {
    expect(
      observacionReagendamiento(
        new Date('2026-12-17T13:00:00Z'),
        new Date('2026-12-19T18:00:00Z'),
        'TECNICO_NO_PUEDE',
        '   ',
      ),
    ).toBe('Reagendada del 17-12-2026 10:00 al 19-12-2026 15:00 · Técnico no puede asistir');
  });

  it('una OT sin fecha previa lo dice', () => {
    expect(
      observacionReagendamiento(null, new Date('2026-12-19T18:00:00Z'), 'OTRO', 'Coordinado con el cliente'),
    ).toBe('Reagendada para el 19-12-2026 15:00 (no tenía fecha) · Otro · Coordinado con el cliente');
  });

  it('medianoche se escribe 00:00, no 24:00', () => {
    expect(observacionReagendamiento(null, new Date('2026-12-20T03:00:00Z'), 'OTRO', 'x')).toContain(
      '20-12-2026 00:00',
    );
  });
});
