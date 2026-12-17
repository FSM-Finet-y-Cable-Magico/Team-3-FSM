/**
 * Arma el instante ISO de un bloque horario escrito en los campos
 * día / mes / año / hora, interpretándolo en el reloj del navegador.
 * Devuelve `undefined` si falta un campo o la fecha no existe (31-02).
 *
 * El desfase es el de la fecha elegida, no el de hoy: Chile cambia de hora
 * en abril y septiembre, y tomar el de hoy corría la visita una hora.
 *
 * Lo usan «Nueva OT», «Asignar técnico» y «Reagendar» (SC-228).
 */
export function armarBloqueHorario(
  dia: string | number,
  mes: string | number,
  anio: string | number,
  hora: string,
): string | undefined {
  if (!dia || !mes || !anio || !hora) return undefined;
  const [hh, mi] = hora.split(':').map(Number);
  const d = new Date(Number(anio), Number(mes) - 1, Number(dia), hh, mi);
  if (isNaN(d.getTime())) return undefined;
  // `Date` corre los desbordes (31-02 → 03-03) en vez de rechazarlos.
  if (d.getFullYear() !== Number(anio) || d.getMonth() !== Number(mes) - 1 || d.getDate() !== Number(dia)) {
    return undefined;
  }
  return d.toISOString();
}
