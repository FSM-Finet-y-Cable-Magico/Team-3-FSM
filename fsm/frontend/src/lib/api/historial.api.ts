import { API_URL } from './config.js';
import { pedirJson } from './http.js';

export interface HistorialFalla {
  id_ot: number;
  tipo_ot: string;
  estado: string;
  prioridad: string;
  fecha_creacion: string;
  fecha_completada?: string | null;
  potencia_optica_dbm?: number | null;
  observaciones?: string | null;
  resuelto_remotamente: boolean;
  fotos: { url_cloudinary: string; formato: string }[];
  materiales: { cantidad: number; tipo_equipo: { nombre: string; categoria?: string | null } | null }[];
  categoria_falla?: { id_categoria: number; nombre: string; sla_horas?: number | null } | null;
  categoria_falla_otro?: string | null;
  llamada?: { resultado: string; observaciones?: string | null } | null;
}

export interface CategoriaFrecuente {
  id_categoria: number;
  nombre: string;
  sla_horas?: number | null;
}

export interface Estadisticas {
  total_reparaciones: number;
  reparaciones_completadas: number;
  tiempo_promedio_dias: number | null;
  potencia_promedio_dbm: number | null;
}

export interface HistorialFallasResponse {
  historial: HistorialFalla[];
  categoria_frecuente: CategoriaFrecuente | null;
  estadisticas: Estadisticas;
}

export async function obtenerHistorialFallas(
  token: string,
  id_cliente: number,
): Promise<HistorialFallasResponse> {
  return pedirJson(token, `${API_URL}/api/ordenes/historial-fallas/${id_cliente}`, undefined, 'Error al obtener historial');
}

/** SC-260: un equipo declarado en el cierre, tal como lo ve el tecnico. */
export interface EquipoHistorial {
  numero_serie: string;
  accion: string | null;
  con_dano: boolean;
  diagnostico: string | null;
}

/** SC-260: una orden anterior del cliente, recortada para el tecnico. */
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

export function obtenerHistorialCliente(token: string, id_cliente: number): Promise<OrdenHistorial[]> {
  return pedirJson(token, `${API_URL}/api/ordenes/historial-cliente/${id_cliente}`, undefined, 'Error al cargar el historial del cliente');
}
