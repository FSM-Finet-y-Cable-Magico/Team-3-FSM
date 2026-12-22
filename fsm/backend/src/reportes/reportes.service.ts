import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { rangoDiaOperacion, ZONA_OPERACION } from '../common/utils/dia-habil.util.js';
import {
  calcularConsumo,
  mesActual,
  MESES_PROMEDIO,
  mesesAnteriores,
  rangoMesOperacion,
  validarMes,
  type ConsumoMensual,
} from './consumo-mensual.js';
import {
  DIAS_VENTANA_RECURRENCIA,
  UMBRAL_REPARACIONES_RECURRENTES,
} from '../ordenes/reparaciones-recurrentes.service.js';

export interface RangoReporte {
  desde: Date;
  /** Exclusivo: ver `rangoDeDia`. */
  hasta: Date;
}

export interface FiltrosReporte {
  id_tecnico?: number;
}

export interface SeccionConteo {
  etiqueta: string;
  cantidad: number;
  /** Porcentaje sobre el total de la sección, redondeado. */
  pct?: number;
}

export interface FilaTecnico {
  id_tecnico: number | null;
  tecnico: string;
  completadas: number;
  /** Null, no cero, cuando no hay ninguna completada: cero es un tiempo. */
  tiempo_promedio_horas: number | null;
}

export interface FilaMaterial {
  material: string;
  cantidad: number;
  por_tecnico: { tecnico: string; cantidad: number }[];
}

export interface Reporte {
  empresa: { id_empresa: number; nombre: string | null };
  periodo: { desde: string; hasta: string; etiqueta: string };
  filtros: FiltrosReporte;
  generado_en: string;
  totales: {
    ot_completadas: number;
    instalaciones: number;
    reparaciones: number;
    otras: number;
    canceladas: number;
  };
  fallas_por_categoria: SeccionConteo[];
  por_tecnico: FilaTecnico[];
  materiales: FilaMaterial[];
  /** Solo en los reportes periódicos (RF-39). */
  instalaciones_por_plan?: SeccionConteo[];
  /** Solo en los reportes periódicos (RF-39). */
  clientes_recurrentes?: {
    id_cliente: number;
    cliente: string;
    reparaciones: number;
    ots: number[];
  }[];
}

export interface MetricaComparada {
  metrica: string;
  /** Una entrada por empresa, en el mismo orden que `reportes`. */
  valores: { id_empresa: number; empresa: string | null; valor: number | null }[];
  /** Si un valor mas alto es mejor. Sirve para saber a quien destacar. */
  mas_es_mejor: boolean;
  unidad?: string;
}

export interface ReporteComparativo {
  periodo: { desde: string; hasta: string; etiqueta: string };
  generado_en: string;
  reportes: Reporte[];
  comparacion: MetricaComparada[];
}

const HORA_MS = 3_600_000;

/**
 * Construye los reportes de RF-38, RF-39 y RF-41.
 *
 * Los tres piden lo mismo sobre rangos distintos --el diario sobre ayer, el
 * on-demand sobre lo que elija el usuario, el periodico sobre la semana o el mes
 * cerrado-- asi que hay UN constructor y quien lo llama decide el rango. Tener
 * un calculo por reporte es como se termina con el reporte diario y el mensual
 * contando distinto la misma OT.
 *
 * Todo cuenta OT COMPLETADAS por `fecha_completada`, no por creacion: un reporte
 * de "lo que se hizo en abril" no puede incluir trabajo que se cerro en mayo.
 */
@Injectable()
export class ReportesService {
  private readonly logger = new Logger(ReportesService.name);

  // Ya no se inyecta `ReparacionesRecurrentesService`: la regla de RF-08 entra
  // por sus constantes (umbral y ancho de ventana), y el recorrido se hace en
  // memoria sobre una unica consulta.
  constructor(private prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // Rangos
  // ---------------------------------------------------------------------------

  /**
   * Los rangos son semiabiertos `[desde, hasta)`.
   *
   * Con `lte` sobre el fin del dia habria que elegir 23:59:59 y se pierde lo que
   * pase en el ultimo segundo; con `lt` sobre el dia siguiente no se pierde
   * nada. Es el mismo criterio que ya usa el dashboard.
   */
  rangoDeDia(fecha: Date): RangoReporte {
    const desde = new Date(fecha);
    desde.setHours(0, 0, 0, 0);
    const hasta = new Date(desde);
    hasta.setDate(hasta.getDate() + 1);
    return { desde, hasta };
  }

  /** La semana calendario (lunes a domingo) que contiene a `fecha`. */
  rangoDeSemana(fecha: Date): RangoReporte {
    const desde = new Date(fecha);
    desde.setHours(0, 0, 0, 0);
    // getDay(): 0 es domingo. Se corre al lunes anterior.
    const diasDesdeLunes = (desde.getDay() + 6) % 7;
    desde.setDate(desde.getDate() - diasDesdeLunes);
    const hasta = new Date(desde);
    hasta.setDate(hasta.getDate() + 7);
    return { desde, hasta };
  }

  /** El mes calendario que contiene a `fecha`. */
  rangoDeMes(fecha: Date): RangoReporte {
    const desde = new Date(fecha.getFullYear(), fecha.getMonth(), 1, 0, 0, 0, 0);
    const hasta = new Date(fecha.getFullYear(), fecha.getMonth() + 1, 1, 0, 0, 0, 0);
    return { desde, hasta };
  }

  // ---------------------------------------------------------------------------
  // Construcción
  // ---------------------------------------------------------------------------

  async construir(
    id_empresa: number,
    rango: RangoReporte,
    opciones: FiltrosReporte & { etiqueta: string; incluirPeriodico?: boolean } ,
  ): Promise<Reporte> {
    const { desde, hasta } = rango;
    const filtroTecnico = opciones.id_tecnico ? { id_tecnico: opciones.id_tecnico } : {};

    const [empresa, completadas, canceladas] = await Promise.all([
      this.prisma.empresa.findUnique({
        where: { id_empresa },
        select: { id_empresa: true, nombre: true },
      }),
      this.prisma.orden_trabajo.findMany({
        where: {
          id_empresa,
          estado: 'COMPLETADA',
          fecha_completada: { gte: desde, lt: hasta },
          ...filtroTecnico,
        },
        select: {
          id_ot: true,
          tipo_ot: true,
          id_cliente: true,
          fecha_creacion: true,
          fecha_completada: true,
          categoria_falla: { select: { nombre: true } },
          tecnico: { select: { id_usuario: true, nombre_completo: true } },
          materiales: {
            select: { cantidad: true, tipo_equipo: { select: { nombre: true } } },
          },
        },
      }),
      // Las canceladas no entran en ningun indicador, pero su total se informa:
      // un periodo con muchas cancelaciones dice algo que el resto oculta.
      this.prisma.orden_trabajo.count({
        where: {
          id_empresa,
          estado: 'CANCELADA',
          fecha_creacion: { gte: desde, lt: hasta },
          ...filtroTecnico,
        },
      }),
    ]);

    const instalaciones = completadas.filter((o) => o.tipo_ot === 'INSTALACION');
    const reparaciones = completadas.filter((o) => o.tipo_ot === 'REPARACION');

    const reporte: Reporte = {
      empresa: { id_empresa, nombre: empresa?.nombre ?? null },
      periodo: { desde: desde.toISOString(), hasta: hasta.toISOString(), etiqueta: opciones.etiqueta },
      filtros: { id_tecnico: opciones.id_tecnico },
      generado_en: new Date().toISOString(),
      totales: {
        ot_completadas: completadas.length,
        instalaciones: instalaciones.length,
        reparaciones: reparaciones.length,
        otras: completadas.length - instalaciones.length - reparaciones.length,
        canceladas,
      },
      fallas_por_categoria: this.contarFallas(reparaciones),
      por_tecnico: this.agruparPorTecnico(completadas),
      materiales: this.agruparMateriales(completadas),
    };

    if (opciones.incluirPeriodico) {
      reporte.instalaciones_por_plan = await this.instalacionesPorPlan(instalaciones, id_empresa);
      reporte.clientes_recurrentes = await this.clientesRecurrentes(reparaciones, id_empresa, hasta);
    }

    return reporte;
  }

  /**
   * CU-23, resumen diario de materiales: que se uso en terreno en un dia de
   * operacion (hora de Chile), por material y por tecnico.
   *
   * Cuenta tambien los cierres que esperan aprobacion (MOD RF-04): el material
   * ya se gasto en terreno aunque el jefe tecnico no haya aprobado. Si lo
   * rechaza, el cierre se deshace y su material sale del resumen solo.
   *
   * `fecha` es YYYY-MM-DD; sin ella, hoy.
   */
  async resumenMateriales(id_empresa: number, fecha?: string) {
    if (fecha !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      throw new BadRequestException('Fecha inválida: se espera YYYY-MM-DD');
    }
    // Mediodia UTC cae dentro del dia calendario buscado en cualquier zona.
    const referencia = fecha ? new Date(`${fecha}T12:00:00Z`) : new Date();
    if (Number.isNaN(referencia.getTime())) throw new BadRequestException('Fecha inválida: se espera YYYY-MM-DD');
    const { desde, hasta } = rangoDiaOperacion(referencia);

    const ots = await this.prisma.orden_trabajo.findMany({
      where: {
        id_empresa,
        estado: { in: ['COMPLETADA', 'PENDIENTE_APROBACION'] },
        fecha_completada: { gte: desde, lt: hasta },
      },
      select: {
        estado: true,
        tecnico: { select: { nombre_completo: true } },
        materiales: { select: { cantidad: true, tipo_equipo: { select: { nombre: true } } } },
      },
    });

    return {
      fecha: fecha ?? new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_OPERACION }).format(referencia),
      total_ot: ots.length,
      pendientes_aprobacion: ots.filter((o) => o.estado === 'PENDIENTE_APROBACION').length,
      materiales: this.agruparMateriales(ots),
    };
  }

  /**
   * SC-240: consumo mensual de materiales y equipos instalados, para planificar
   * la compra del mes siguiente. Lee el mes elegido (por defecto, el actual) y
   * los `MESES_PROMEDIO` anteriores en una sola consulta; el calculo esta en
   * `consumo-mensual.ts`.
   *
   * Mismo criterio que CU-23: entran los cierres que esperan aprobacion, porque
   * el material ya se gasto.
   */
  async consumoMensual(id_empresa: number, mes?: string, ahora = new Date()): Promise<ConsumoMensual> {
    const elegido = mes ?? mesActual(ahora);
    const { y, m } = validarMes(elegido);
    const [ya, ma] = mesesAnteriores(y, m, MESES_PROMEDIO).at(-1)!.split('-').map(Number);

    const ots = await this.prisma.orden_trabajo.findMany({
      where: {
        id_empresa,
        estado: { in: ['COMPLETADA', 'PENDIENTE_APROBACION'] },
        fecha_completada: { gte: rangoMesOperacion(ya, ma).desde, lt: rangoMesOperacion(y, m).hasta },
      },
      select: {
        fecha_completada: true,
        tipo_ot: true,
        estado: true,
        cierre_equipos: true,
        materiales: { select: { cantidad: true, tipo_equipo: { select: { nombre: true } } } },
      },
    });

    // Solo los instalados: lo retirado vuelve a bodega, no se compra.
    const seriesDe = (o: { cierre_equipos: unknown }) =>
      ((o.cierre_equipos as { instalados?: { numero_serie: string }[] } | null)?.instalados ?? []).map(
        (e) => e.numero_serie,
      );
    const series = [...new Set(ots.flatMap(seriesDe))];
    // El tipo de cada serie es de Inventario: se lee, no se escribe. Sin
    // distinguir mayusculas, igual que `validarSeries` al cerrar: el cierre sube
    // la serie a mayusculas y el inventario de G1 no promete guardarla asi.
    const tipos = series.length
      ? await this.prisma.unidad_equipo.findMany({
          where: { numero_serie: { in: series, mode: 'insensitive' } },
          select: { numero_serie: true, tipo_equipo: { select: { nombre: true } } },
        })
      : [];
    const tipoDe = new Map(tipos.map((t) => [t.numero_serie.toUpperCase(), t.tipo_equipo?.nombre ?? null]));

    return calcularConsumo(
      elegido,
      ots
        .filter((o) => o.fecha_completada)
        .map((o) => ({
          fecha_completada: o.fecha_completada!,
          tipo_ot: o.tipo_ot,
          estado: o.estado,
          materiales: o.materiales,
          equipos: seriesDe(o).map((s) => tipoDe.get(s.toUpperCase()) ?? null),
        })),
      ahora,
    );
  }

  // ---------------------------------------------------------------------------

  private contarFallas(reparaciones: { categoria_falla: { nombre: string } | null }[]): SeccionConteo[] {
    const m = new Map<string, number>();
    for (const r of reparaciones) {
      const k = r.categoria_falla?.nombre ?? 'Sin categoría';
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    const total = reparaciones.length;
    return [...m]
      .map(([etiqueta, cantidad]) => ({
        etiqueta,
        cantidad,
        pct: total ? Math.round((cantidad / total) * 100) : 0,
      }))
      .sort((a, b) => b.cantidad - a.cantidad);
  }

  private agruparPorTecnico(
    ots: {
      fecha_creacion: Date;
      fecha_completada: Date | null;
      tecnico: { id_usuario: number; nombre_completo: string } | null;
    }[],
  ): FilaTecnico[] {
    const m = new Map<number | null, { nombre: string; ots: typeof ots }>();
    for (const o of ots) {
      const id = o.tecnico?.id_usuario ?? null;
      const e = m.get(id);
      if (e) e.ots.push(o);
      // Las OT sin tecnico existen: las resueltas remotamente por el jefe
      // tecnico. Se muestran como grupo aparte en vez de descartarlas.
      else m.set(id, { nombre: o.tecnico?.nombre_completo ?? 'Sin técnico asignado', ots: [o] });
    }

    return [...m]
      .map(([id_tecnico, { nombre, ots: suyas }]) => {
        const conCierre = suyas.filter((o) => o.fecha_completada);
        const horas = conCierre.reduce(
          (acc, o) => acc + (o.fecha_completada!.getTime() - o.fecha_creacion.getTime()) / HORA_MS,
          0,
        );
        return {
          id_tecnico,
          tecnico: nombre,
          completadas: suyas.length,
          // Null y no cero: si no hay ninguna cerrada no hay un promedio, y
          // mostrar 0 h haria creer que cierran al instante.
          tiempo_promedio_horas: conCierre.length ? Math.round((horas / conCierre.length) * 10) / 10 : null,
        };
      })
      .sort((a, b) => b.completadas - a.completadas);
  }

  private agruparMateriales(
    ots: {
      tecnico: { nombre_completo: string } | null;
      materiales: { cantidad: unknown; tipo_equipo: { nombre: string } | null }[];
    }[],
  ): FilaMaterial[] {
    const m = new Map<string, Map<string, number>>();
    for (const o of ots) {
      const tecnico = o.tecnico?.nombre_completo ?? 'Sin técnico asignado';
      for (const u of o.materiales) {
        const nombre = u.tipo_equipo?.nombre ?? 'Sin identificar';
        // `cantidad` es Decimal: Prisma lo serializa como string.
        const cant = Number(u.cantidad);
        const porTec = m.get(nombre) ?? new Map<string, number>();
        porTec.set(tecnico, (porTec.get(tecnico) ?? 0) + cant);
        m.set(nombre, porTec);
      }
    }

    return [...m]
      .map(([material, porTec]) => ({
        material,
        cantidad: [...porTec.values()].reduce((a, b) => a + b, 0),
        por_tecnico: [...porTec]
          .map(([tecnico, cantidad]) => ({ tecnico, cantidad }))
          .sort((a, b) => b.cantidad - a.cantidad),
      }))
      .sort((a, b) => b.cantidad - a.cantidad);
  }

  /** RF-39: instalaciones desglosadas por el plan que tiene contratado el cliente. */
  private async instalacionesPorPlan(
    instalaciones: { id_cliente: number | null }[],
    id_empresa: number,
  ): Promise<SeccionConteo[]> {
    const ids = [...new Set(instalaciones.map((i) => i.id_cliente).filter((x): x is number => x != null))];
    if (ids.length === 0) return [];

    const contratos = await this.prisma.contrato.findMany({
      where: { id_cliente: { in: ids }, id_empresa },
      select: { id_cliente: true, plan: { select: { nombre_comercial: true } } },
    });
    // Un cliente puede tener mas de un contrato; se toma el primero que traiga
    // plan, que es el criterio con el que la ficha muestra "su plan".
    const planPorCliente = new Map<number, string>();
    for (const c of contratos) {
      if (c.id_cliente != null && c.plan?.nombre_comercial && !planPorCliente.has(c.id_cliente)) {
        planPorCliente.set(c.id_cliente, c.plan.nombre_comercial);
      }
    }

    const m = new Map<string, number>();
    for (const i of instalaciones) {
      const k = (i.id_cliente != null && planPorCliente.get(i.id_cliente)) || 'Sin plan registrado';
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    const total = instalaciones.length;
    return [...m]
      .map(([etiqueta, cantidad]) => ({
        etiqueta,
        cantidad,
        pct: total ? Math.round((cantidad / total) * 100) : 0,
      }))
      .sort((a, b) => b.cantidad - a.cantidad);
  }

  /**
   * RF-39: clientes que alcanzaron el umbral de RF-08 dentro del período.
   *
   * Un cliente cuenta si en ALGUN momento del periodo acumulo tres o mas
   * reparaciones completadas en los treinta dias corridos anteriores. Se evalua
   * en cada cierre suyo dentro del periodo, no solo al final: uno que fue
   * recurrente a mitad de mes y despues se arreglo igual tiene que aparecer.
   *
   * Se resuelve con UNA consulta y una ventana movil en memoria. La version
   * anterior llamaba a `ReparacionesRecurrentesService.evaluar` una vez por
   * cada reparacion del periodo --y otra por cada cliente para su nombre--, o
   * sea decenas de consultas en un reporte mensual y cientos en uno anual. El
   * comentario que tenia decia que bastaba con el ultimo cierre, pero el codigo
   * recorria todos igual: decia una cosa y hacia otra.
   *
   * El umbral y el ancho de la ventana se importan de
   * `ReparacionesRecurrentesService`: la regla de RF-08 sigue viviendo en un
   * solo lugar, aca solo cambia como se recorre.
   */
  private async clientesRecurrentes(
    reparaciones: { id_cliente: number | null; fecha_completada: Date | null }[],
    id_empresa: number,
    finPeriodo: Date,
  ) {
    const cierresDelPeriodo = reparaciones.filter(
      (r): r is { id_cliente: number; fecha_completada: Date } =>
        r.id_cliente != null && r.fecha_completada != null,
    );
    if (cierresDelPeriodo.length === 0) return [];

    const ids = [...new Set(cierresDelPeriodo.map((r) => r.id_cliente))];

    // La ventana de cada cierre mira treinta dias hacia atras, asi que hay que
    // traer tambien las reparaciones ANTERIORES al periodo: un cliente puede
    // llegar al umbral el dia 2 del mes contando dos cierres del mes pasado.
    const desde = new Date(Math.min(...cierresDelPeriodo.map((r) => r.fecha_completada.getTime())));
    desde.setDate(desde.getDate() - DIAS_VENTANA_RECURRENCIA);

    const historial = await this.prisma.orden_trabajo.findMany({
      where: {
        id_empresa,
        id_cliente: { in: ids },
        tipo_ot: 'REPARACION',
        estado: 'COMPLETADA',
        fecha_completada: { gte: desde, lte: finPeriodo },
      },
      orderBy: { fecha_completada: 'asc' },
      select: {
        id_ot: true,
        id_cliente: true,
        fecha_completada: true,
        cliente: { select: { nombre_completo: true } },
      },
    });

    const porCliente = new Map<number, typeof historial>();
    for (const o of historial) {
      if (o.id_cliente == null) continue;
      const l = porCliente.get(o.id_cliente) ?? [];
      l.push(o);
      porCliente.set(o.id_cliente, l);
    }

    // Momentos a evaluar por cliente: solo sus cierres DENTRO del periodo.
    const evaluables = new Map<number, Set<number>>();
    for (const r of cierresDelPeriodo) {
      const s = evaluables.get(r.id_cliente) ?? new Set<number>();
      s.add(r.fecha_completada.getTime());
      evaluables.set(r.id_cliente, s);
    }

    const salida: { id_cliente: number; cliente: string; reparaciones: number; ots: number[] }[] = [];

    for (const [id_cliente, momentos] of evaluables) {
      const suyas = porCliente.get(id_cliente) ?? [];
      let mejor: { total: number; ots: number[] } | null = null;

      for (const t of momentos) {
        const hasta = new Date(t);
        const inicio = new Date(hasta);
        inicio.setDate(inicio.getDate() - DIAS_VENTANA_RECURRENCIA);
        const enVentana = suyas.filter(
          (o) => o.fecha_completada! > inicio && o.fecha_completada! <= hasta,
        );
        if (!mejor || enVentana.length > mejor.total) {
          mejor = { total: enVentana.length, ots: enVentana.map((o) => o.id_ot).reverse() };
        }
      }

      if (mejor && mejor.total >= UMBRAL_REPARACIONES_RECURRENTES) {
        salida.push({
          id_cliente,
          cliente: suyas[0]?.cliente?.nombre_completo ?? `Cliente ${id_cliente}`,
          reparaciones: mejor.total,
          ots: mejor.ots,
        });
      }
    }

    return salida.sort((a, b) => b.reparaciones - a.reparaciones);
  }

  // ---------------------------------------------------------------------------
  // RF-41 / CU-47 — Panel comparativo entre empresas
  // ---------------------------------------------------------------------------

  /**
   * Compara las metricas de RF-41 entre todas las empresas del sistema.
   *
   * Reusa `construir` por empresa en vez de tener su propio calculo: si el
   * comparativo contara distinto que el reporte de cada empresa, los numeros
   * del panel no cuadrarian con los del reporte y no habria como saber cual
   * mirar.
   *
   * Hoy solo FiNet tiene operacion, asi que Cable Magico sale en cero. Eso es
   * correcto y hay que mostrarlo: una empresa sin actividad en el periodo es
   * informacion, y omitirla haria parecer que el panel esta incompleto.
   */
  async comparativo(rango: RangoReporte, etiqueta: string): Promise<ReporteComparativo> {
    const empresas = await this.prisma.empresa.findMany({
      select: { id_empresa: true },
      orderBy: { id_empresa: 'asc' },
    });

    const reportes = await Promise.all(
      empresas.map((e) => this.construir(e.id_empresa, rango, { etiqueta })),
    );

    // Tiempo promedio de cierre a nivel empresa: se pondera por la cantidad de
    // OT de cada tecnico, no se promedia el promedio. Promediar promedios le da
    // el mismo peso a un tecnico con una OT que a uno con veinte.
    const promedioEmpresa = (r: Reporte) => {
      const conDato = r.por_tecnico.filter((t) => t.tiempo_promedio_horas != null);
      const total = conDato.reduce((n, t) => n + t.completadas, 0);
      if (total === 0) return null;
      const suma = conDato.reduce((n, t) => n + t.tiempo_promedio_horas! * t.completadas, 0);
      return Math.round((suma / total) * 10) / 10;
    };

    const metrica = (
      nombre: string,
      valor: (r: Reporte) => number | null,
      mas_es_mejor: boolean,
      unidad?: string,
    ): MetricaComparada => ({
      metrica: nombre,
      mas_es_mejor,
      unidad,
      valores: reportes.map((r) => ({
        id_empresa: r.empresa.id_empresa,
        empresa: r.empresa.nombre,
        valor: valor(r),
      })),
    });

    return {
      periodo: { desde: rango.desde.toISOString(), hasta: rango.hasta.toISOString(), etiqueta },
      generado_en: new Date().toISOString(),
      reportes,
      comparacion: [
        metrica('Instalaciones', (r) => r.totales.instalaciones, true),
        metrica('Reparaciones', (r) => r.totales.reparaciones, true),
        metrica('OT completadas', (r) => r.totales.ot_completadas, true),
        // Menos horas es mejor: es lo que tarda en cerrarse una OT.
        metrica('Tiempo promedio de cierre', promedioEmpresa, false, 'h'),
        metrica(
          'Consumo de materiales',
          (r) => r.materiales.reduce((n, m) => n + m.cantidad, 0),
          // Ni mas ni menos es "mejor" en si: se marca en false para no premiar
          // gastar mas, pero lo que importa es compararlo contra las OT hechas.
          false,
        ),
        metrica('Técnicos con actividad', (r) => r.por_tecnico.length, true),
      ],
    };
  }

}
