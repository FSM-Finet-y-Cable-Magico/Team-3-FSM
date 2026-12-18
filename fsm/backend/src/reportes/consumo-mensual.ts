import { BadRequestException } from '@nestjs/common';
import { instanteDesdePared, ZONA_OPERACION } from '../common/utils/dia-habil.util.js';

/**
 * SC-240: consumo mensual de materiales y equipos instalados.
 *
 * Es para que el jefe tecnico decida cuanto comprar el mes siguiente. Por eso
 * cada fila da tres cifras: lo usado en el mes, lo que usa en promedio una
 * instalacion y lo que se uso en promedio en los meses anteriores.
 *
 * Funciones puras: `ReportesService.consumoMensual` hace las lecturas y le
 * pasa aca las OT ya resueltas.
 */

/** Cuantos meses cerrados anteriores entran al promedio mensual. */
export const MESES_PROMEDIO = 3;

const SIN_IDENTIFICAR = 'Sin identificar';

export interface OtConsumo {
  fecha_completada: Date;
  tipo_ot: string;
  estado: string;
  materiales: { cantidad: unknown; tipo_equipo: { nombre: string } | null }[];
  /**
   * Equipos de `cierre_equipos.instalados`, ya resueltos al nombre de su tipo.
   * Null para una serie que no esta en `unidad_equipo`.
   */
  equipos: (string | null)[];
}

export interface FilaConsumo {
  nombre: string;
  total_mes: number;
  /** Null sin instalaciones en el mes: cero seria una cifra, y no la hay. */
  promedio_por_instalacion: number | null;
  /** Null sin meses anteriores con OT cerradas. */
  promedio_mensual: number | null;
}

export interface ConsumoMensual {
  /** YYYY-MM */
  mes: string;
  /**
   * El mes elegido es el actual: su total es parcial y no se compara de igual
   * a igual con el promedio de meses completos.
   */
  en_curso: boolean;
  total_ot: number;
  instalaciones: number;
  pendientes_aprobacion: number;
  /** Meses anteriores (de `MESES_PROMEDIO`) con al menos una OT cerrada. */
  meses_promedio: number;
  materiales: FilaConsumo[];
  equipos: FilaConsumo[];
}

export function validarMes(mes: string): { y: number; m: number } {
  const r = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(mes);
  if (!r) throw new BadRequestException('Mes inválido: se espera YYYY-MM');
  return { y: Number(r[1]), m: Number(r[2]) };
}

const clave = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;

/** El mes (YYYY-MM) de un instante, en la zona de operacion. */
export function mesDe(fecha: Date, zona: string = ZONA_OPERACION): string {
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: zona, year: 'numeric', month: '2-digit' }).formatToParts(
    fecha,
  );
  const v = (tipo: string) => Number(partes.find((p) => p.type === tipo)?.value ?? 0);
  return clave(v('year'), v('month'));
}

export function mesActual(ahora: Date = new Date(), zona: string = ZONA_OPERACION): string {
  return mesDe(ahora, zona);
}

/**
 * `[1° del mes, 1° del mes siguiente)` a las 00:00 de la zona. Cada borde se
 * calcula con su propio offset: abril empieza en UTC-3 y termina en UTC-4.
 */
export function rangoMesOperacion(
  y: number,
  m: number,
  zona: string = ZONA_OPERACION,
): { desde: Date; hasta: Date } {
  const siguiente = m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 };
  return {
    desde: instanteDesdePared(zona, y, m, 1),
    hasta: instanteDesdePared(zona, siguiente.y, siguiente.m, 1),
  };
}

/** Los `n` meses anteriores a `y-m`, del mas reciente al mas antiguo. */
export function mesesAnteriores(y: number, m: number, n: number): string[] {
  const meses: string[] = [];
  for (let i = 1; i <= n; i++) {
    // Date.UTC normaliza el mes negativo cruzando el año.
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    meses.push(clave(d.getUTCFullYear(), d.getUTCMonth() + 1));
  }
  return meses;
}

const redondear = (n: number) => Math.round(n * 100) / 100;

interface Acumulado {
  total_mes: number;
  en_instalaciones: number;
  /** Suma de los meses anteriores que entran al promedio. */
  anteriores: number;
}

export function calcularConsumo(mes: string, ots: OtConsumo[], ahora: Date = new Date()): ConsumoMensual {
  const { y, m } = validarMes(mes);
  const previos = new Set(mesesAnteriores(y, m, MESES_PROMEDIO));

  const delMes = ots.filter((o) => mesDe(o.fecha_completada) === mes);
  const anteriores = ots.filter((o) => previos.has(mesDe(o.fecha_completada)));
  const instalaciones = delMes.filter((o) => o.tipo_ot === 'INSTALACION').length;
  const meses_promedio = new Set(anteriores.map((o) => mesDe(o.fecha_completada))).size;

  const materiales = new Map<string, Acumulado>();
  const equipos = new Map<string, Acumulado>();
  const sumar = (mapa: Map<string, Acumulado>, nombre: string, cant: number, o: OtConsumo, esDelMes: boolean) => {
    const a = mapa.get(nombre) ?? { total_mes: 0, en_instalaciones: 0, anteriores: 0 };
    if (esDelMes) {
      a.total_mes += cant;
      if (o.tipo_ot === 'INSTALACION') a.en_instalaciones += cant;
    } else {
      a.anteriores += cant;
    }
    mapa.set(nombre, a);
  };

  for (const [lista, esDelMes] of [
    [delMes, true],
    [anteriores, false],
  ] as const) {
    for (const o of lista) {
      for (const u of o.materiales) {
        // `cantidad` es Decimal: Prisma lo entrega como string.
        sumar(materiales, u.tipo_equipo?.nombre ?? SIN_IDENTIFICAR, Number(u.cantidad), o, esDelMes);
      }
      for (const e of o.equipos) sumar(equipos, e ?? SIN_IDENTIFICAR, 1, o, esDelMes);
    }
  }

  const filas = (mapa: Map<string, Acumulado>): FilaConsumo[] =>
    [...mapa]
      .map(([nombre, a]) => ({
        nombre,
        total_mes: redondear(a.total_mes),
        promedio_por_instalacion: instalaciones ? redondear(a.en_instalaciones / instalaciones) : null,
        promedio_mensual: meses_promedio ? redondear(a.anteriores / meses_promedio) : null,
      }))
      .sort(
        (a, b) =>
          b.total_mes - a.total_mes ||
          (b.promedio_mensual ?? -1) - (a.promedio_mensual ?? -1) ||
          a.nombre.localeCompare(b.nombre, 'es'),
      );

  return {
    mes,
    en_curso: mes === mesActual(ahora),
    total_ot: delMes.length,
    instalaciones,
    pendientes_aprobacion: delMes.filter((o) => o.estado === 'PENDIENTE_APROBACION').length,
    meses_promedio,
    materiales: filas(materiales),
    equipos: filas(equipos),
  };
}
