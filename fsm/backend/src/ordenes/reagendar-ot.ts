import { ZONA_OPERACION } from '../common/utils/dia-habil.util.js';

/**
 * SC-228: por que se mueve la fecha de una OT. La clave viaja en la API y queda
 * en la auditoria; el texto es el que ve el jefe tecnico.
 */
export const MOTIVOS_REAGENDAR = {
  TECNICO_NO_PUEDE: 'Técnico no puede asistir',
  CLIENTE_NO_PUEDE: 'Cliente no estará',
  CLIENTE_AUSENTE: 'Cliente ausente',
  OTRO: 'Otro',
} as const;

export type MotivoReagendar = keyof typeof MOTIVOS_REAGENDAR;

/**
 * Solo antes de que el tecnico este en terreno. EN_CURSO queda fuera: el
 * tecnico ya llego.
 */
export const ESTADOS_REAGENDABLES: readonly string[] = ['PENDIENTE', 'ASIGNADA', 'PENDIENTE_CLIENTE_AUSENTE'];

export const ACCION_REAGENDAR = 'REAGENDAR_OT';

const formato = new Intl.DateTimeFormat('es-CL', {
  timeZone: ZONA_OPERACION,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** `dd-MM-yyyy HH:mm` en hora de Chile, armado por partes para no depender del separador de ICU. */
function fechaHora(instante: Date): string {
  const p = Object.fromEntries(formato.formatToParts(instante).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}`;
}

/** Texto del historial de la OT para un reagendamiento. */
export function observacionReagendamiento(
  anterior: Date | null,
  nueva: Date,
  motivo: MotivoReagendar,
  comentario?: string | null,
): string {
  const cuando = anterior
    ? `Reagendada del ${fechaHora(anterior)} al ${fechaHora(nueva)}`
    : `Reagendada para el ${fechaHora(nueva)} (no tenía fecha)`;
  const nota = comentario?.trim();
  return [cuando, MOTIVOS_REAGENDAR[motivo], nota].filter(Boolean).join(' · ');
}
