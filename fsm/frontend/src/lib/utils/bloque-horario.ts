/**
 * Arma el instante ISO de un bloque horario escrito en los campos
 * día / mes / año / hora, interpretándolo en el reloj del navegador.
 * Devuelve `undefined` si falta un campo o la fecha no es válida.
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
  const dd = String(dia).padStart(2, '0');
  const mm = String(mes).padStart(2, '0');
  const yyyy = String(anio);
  const off = new Date().getTimezoneOffset();
  const sign = off <= 0 ? '+' : '-';
  const oh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const om = String(Math.abs(off) % 60).padStart(2, '0');
  const d = new Date(`${yyyy}-${mm}-${dd}T${hora}:00${sign}${oh}:${om}`);
  return isNaN(d.getTime()) ? undefined : d.toISOString();
}
