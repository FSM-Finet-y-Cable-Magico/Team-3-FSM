import type { Prisma } from '../../generated/prisma/client.js';

/**
 * SC-260: lo que el tecnico ve de las ordenes anteriores de un cliente.
 *
 * La respuesta se arma CAMPO POR CAMPO y no devolviendo la fila de Prisma: la
 * ruta del historial de fallas le entregaba al tecnico la OT completa, con el
 * ticket y la llamada de cortesia. Aca, lo que no esta en `OrdenHistorial` no
 * llega al celular, agregue Prisma lo que agregue.
 *
 * Quedan fuera a proposito: RUT y telefono del cliente, la llamada de
 * cortesia, el ticket, el historial de estados (alli van los motivos de
 * rechazo del jefe tecnico) y los equipos faltantes.
 */

/** Cuantas ordenes anteriores se muestran. */
export const LIMITE_HISTORIAL_CLIENTE = 20;

/** OT ya trabajadas: el trabajo se hizo aunque falte la aprobacion. */
export const ESTADOS_HISTORIAL_CLIENTE = ['COMPLETADA', 'PENDIENTE_APROBACION'];

/**
 * El tecnico ve el historial solo si tiene con ese cliente una OT suya en uno
 * de estos estados: los que la vista de terreno muestra como activos.
 *
 * Es una lista de PERMITIDOS a proposito. Con una de excluidos, una OT que
 * vuelve de ASIGNADA a PENDIENTE --conserva el id_tecnico-- o cualquier estado
 * nuevo darian acceso sin que nadie lo decida.
 */
export const ESTADOS_CON_ACCESO = ['ASIGNADA', 'EN_CURSO', 'PENDIENTE_CLIENTE_AUSENTE'];

export const SELECT_HISTORIAL_CLIENTE = {
  id_ot: true,
  tipo_ot: true,
  estado: true,
  fecha_completada: true,
  potencia_optica_dbm: true,
  resuelto_remotamente: true,
  observaciones: true,
  cierre_equipos: true,
  tecnico: { select: { nombre_completo: true } },
  categoria_falla: { select: { nombre: true } },
  // Lo que escribio el tecnico cuando eligio "Otro": ahi no hay categoria.
  categoria_falla_otro: true,
  materiales: { select: { cantidad: true, tipo_equipo: { select: { nombre: true } } } },
  fotos: { select: { url_cloudinary: true, formato: true } },
} satisfies Prisma.orden_trabajoSelect;

export type FilaHistorial = Prisma.orden_trabajoGetPayload<{ select: typeof SELECT_HISTORIAL_CLIENTE }>;

export interface EquipoHistorial {
  numero_serie: string;
  accion: string | null;
  con_dano: boolean;
  diagnostico: string | null;
}

export interface OrdenHistorial {
  id_ot: number;
  tipo_ot: string;
  estado: string;
  fecha_completada: string | null;
  tecnico: string | null;
  categoria_falla: string | null;
  potencia_optica_dbm: number | null;
  resuelto_remotamente: boolean;
  observaciones: string | null;
  reparacion: { falla_reportada: string; solucion_aplicada: string; resultado: string } | null;
  equipos_instalados: EquipoHistorial[];
  equipos_retirados: EquipoHistorial[];
  materiales: { nombre: string; cantidad: number }[];
  fotos: { url_cloudinary: string; formato: string | null }[];
  comentario: string | null;
}

type Objeto = Record<string, unknown>;
const esObjeto = (v: unknown): v is Objeto => typeof v === 'object' && v !== null && !Array.isArray(v);
const texto = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * `cierre_equipos` es JSON en una base compartida: hay filas viejas y nada
 * garantiza la forma. Una lista que no es arreglo o una entrada sin serie se
 * descartan en vez de romper la respuesta.
 */
function equipos(v: unknown): EquipoHistorial[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((e): e is Objeto => esObjeto(e) && typeof e.numero_serie === 'string')
    .map((e) => ({
      numero_serie: e.numero_serie as string,
      accion: texto(e.accion),
      con_dano: e.con_dano === true,
      diagnostico: texto(e.diagnostico),
    }));
}

function reparacion(v: unknown): OrdenHistorial['reparacion'] {
  if (!esObjeto(v)) return null;
  const falla_reportada = texto(v.falla_reportada);
  const solucion_aplicada = texto(v.solucion_aplicada);
  const resultado = texto(v.resultado);
  if (falla_reportada === null || solucion_aplicada === null || resultado === null) return null;
  return { falla_reportada, solucion_aplicada, resultado };
}

export function aOrdenHistorial(ot: FilaHistorial): OrdenHistorial {
  const cierre: Objeto = esObjeto(ot.cierre_equipos) ? ot.cierre_equipos : {};
  return {
    id_ot: ot.id_ot,
    tipo_ot: ot.tipo_ot,
    estado: ot.estado,
    fecha_completada: ot.fecha_completada ? new Date(ot.fecha_completada).toISOString() : null,
    tecnico: ot.tecnico?.nombre_completo ?? null,
    categoria_falla: ot.categoria_falla?.nombre ?? ot.categoria_falla_otro ?? null,
    // Decimal: Prisma lo entrega como objeto o string, la pantalla espera numero.
    potencia_optica_dbm: ot.potencia_optica_dbm === null ? null : Number(ot.potencia_optica_dbm),
    resuelto_remotamente: ot.resuelto_remotamente,
    observaciones: ot.observaciones,
    reparacion: reparacion(cierre.reparacion),
    equipos_instalados: equipos(cierre.instalados),
    equipos_retirados: equipos(cierre.retirados),
    materiales: ot.materiales.map((m) => ({
      nombre: m.tipo_equipo?.nombre ?? 'Sin identificar',
      cantidad: Number(m.cantidad),
    })),
    fotos: ot.fotos.map((f) => ({ url_cloudinary: f.url_cloudinary, formato: f.formato })),
    comentario: texto(cierre.comentario),
  };
}
