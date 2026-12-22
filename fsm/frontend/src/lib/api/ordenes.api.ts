import { API_URL } from './config.js';
import { pedirJson } from './http.js';

export interface OT {
  id_ot: number;
  id_tecnico?: number;
  tipo_ot: string;
  prioridad: string;
  estado: string;
  fecha_creacion: string;
  fecha_programada?: string;
  fecha_completada?: string;
  antiguedad_dias?: number;
  /** RF-09: dias desde que la OT entro en cliente ausente. Solo en ese estado. */
  dias_sin_reagendar?: number;
  /** RF-09: true cuando lleva mas de 30 dias sin reagendarse. */
  alerta_sin_reagendar?: boolean;
  observaciones?: string;
  obs_cliente_ausente?: string;
  categoria_falla_otro?: string | null;
  categoria_falla?: CategoriaFalla | null;
  cliente?: {
    id_cliente: number;
    nombre_completo: string;
    rut: string;
    es_conflictivo: boolean;
    /** Solo en el detalle: el tecnico debe poder llamar antes de marcar ausente. */
    telefono?: string | null;
    /** MOD RF-32: la ultima fila del semaforo; ver utils/riesgo. */
    lista_negra?: { nivel: string | null }[];
    direcciones?: { direccion_completa: string; comuna: string }[];
  } | null;
  /**
   * P0-d del acuerdo con G8: la OT de instalacion que pide G8 no tiene cliente
   * todavia. La persona a visitar viene de la solicitud. Null en las demas OT.
   */
  solicitud_integracion?: { nombre_completo: string; telefono: string } | null;
  tecnico?: {
    id_usuario: number;
    nombre_completo: string;
    nombre_usuario: string;
  } | null;
  direccion?: { direccion_completa: string; comuna: string } | null;
  /** Caja sobre la que se trabaja, en las OT generadas por el monitoreo. */
  caja_nap?: {
    id_caja_nap: number;
    identificador_unico: string | null;
    latitud: string | null;
    longitud: string | null;
    zona: string | null;
  } | null;
  historial?: {
    id_historial_ot: number | string;
    estado_anterior?: string | null;
    estado_nuevo?: string | null;
    fecha_hora: string;
    observaciones?: string | null;
  }[];
  fotos?: { id_foto: number; url_cloudinary: string; formato?: string | null }[];
  materiales?: {
    id_uso: number;
    id_tipo_equipo: number | null;
    cantidad: number;
    tipo_equipo?: { nombre: string; categoria?: string | null } | null;
  }[];
  llamada?: { resultado: string; observaciones?: string | null; fecha_llamada: string } | null;
  potencia_optica_dbm?: number | null;
  /** Lo que el tecnico declaro al cerrar. Null mientras no cierre o si no declaro nada. */
  cierre_equipos?: CierreTecnico | null;
}

/** Un equipo declarado en el cierre, tal como lo guarda el backend. */
export interface EquipoCierre {
  numero_serie: string;
  accion?: string;
  diagnostico?: string;
  motivo?: string;
  observacion_estado_fisico?: string;
}

/**
 * Forma de `orden_trabajo.cierre_equipos` (ver `CierreGuardado` en el
 * backend). Cada seccion es opcional e independiente.
 */
export interface CierreTecnico {
  comentario?: string;
  reparacion?: {
    falla_reportada: string;
    solucion_aplicada: string;
    resultado: 'RESUELTO' | 'PARCIAL' | 'SIN_SOLUCION';
  };
  instalados?: EquipoCierre[];
  retirados?: EquipoCierre[];
  /** Equipos que no se pudieron recuperar; el motivo es obligatorio. */
  faltantes?: { numero_serie: string; motivo: string }[];
}

export interface Tecnico {
  id_usuario: number;
  nombre_completo: string;
  nombre_usuario: string;
  ot_activas_hoy: number;
}

export interface CategoriaFalla {
  id_categoria: number;
  nombre: string;
  sla_horas: number | null;
}

/** Delega en el envoltorio compartido, que ademas cierra la sesion en un 401. */
async function fetchApi<T>(token: string, url: string, init?: RequestInit): Promise<T> {
  return pedirJson<T>(token, url, init, 'Error en la solicitud');
}

export async function listarOT(
  token: string,
  filtros?: {
    estado?: string;
    tipo_ot?: string;
    prioridad?: string;
    page?: number;
    limit?: number;
    /**
     * Vista de terreno (CU-11): pide "mi día" ya filtrado por el Controlador.
     * No lleva fecha: el día lo resuelve el backend en la zona de operación de
     * FiNet, no el reloj del dispositivo.
     */
    mi_dia?: boolean;
    /** SC-255: las OT activas de un tecnico. Los estados los decide el Controlador. */
    id_tecnico?: number;
    activas?: boolean;
  },
): Promise<{ data: OT[]; total: number; page: number; limit: number }> {
  const params = new URLSearchParams();
  if (filtros?.estado) params.set('estado', filtros.estado);
  if (filtros?.tipo_ot) params.set('tipo_ot', filtros.tipo_ot);
  if (filtros?.prioridad) params.set('prioridad', filtros.prioridad);
  if (filtros?.page) params.set('page', String(filtros.page));
  if (filtros?.limit) params.set('limit', String(filtros.limit));
  if (filtros?.mi_dia) params.set('mi_dia', 'true');
  if (filtros?.id_tecnico) params.set('id_tecnico', String(filtros.id_tecnico));
  if (filtros?.activas) params.set('activas', 'true');
  const qs = params.toString();
  return fetchApi(token, `${API_URL}/api/ordenes${qs ? '?' + qs : ''}`);
}

export async function obtenerOT(token: string, id: number): Promise<OT> {
  return fetchApi(token, `${API_URL}/api/ordenes/${id}`);
}

export async function crearOT(token: string, dto: Record<string, unknown>): Promise<OT> {
  return fetchApi(token, `${API_URL}/api/ordenes`, {
    method: 'POST',
    body: JSON.stringify(dto),
  });
}

/**
 * RF-45: reasignar una OT que ya tiene tecnico, desde el panel de detenidas.
 * No es lo mismo que `asignarTecnico`, que solo acepta OT en PENDIENTE.
 */
export async function reasignarTecnico(
  token: string,
  id: number,
  id_tecnico: number,
): Promise<OT> {
  return fetchApi(token, `${API_URL}/api/ordenes/${id}/reasignar`, {
    method: 'PATCH',
    body: JSON.stringify({ id_tecnico }),
  });
}

/** RF-45: la otra accion del panel. Sirve para subir y para bajar la prioridad. */
export async function cambiarPrioridad(
  token: string,
  id: number,
  prioridad: 'CRITICA' | 'ALTA' | 'MEDIA' | 'BAJA',
): Promise<OT> {
  return fetchApi(token, `${API_URL}/api/ordenes/${id}/prioridad`, {
    method: 'PATCH',
    body: JSON.stringify({ prioridad }),
  });
}

/** SC-228: por qué se mueve la fecha de la visita. Mismo catálogo que el backend. */
export const MOTIVOS_REAGENDAR = {
  TECNICO_NO_PUEDE: 'Técnico no puede asistir',
  CLIENTE_NO_PUEDE: 'Cliente no estará',
  CLIENTE_AUSENTE: 'Cliente ausente',
  OTRO: 'Otro',
} as const;
export type MotivoReagendar = keyof typeof MOTIVOS_REAGENDAR;

/**
 * SC-228: cambia la fecha programada. Desde cliente ausente la OT vuelve a
 * ASIGNADA. `avisos_anulados` cuenta los avisos de mantención que se anularon
 * porque eran para la fecha anterior.
 */
export async function reagendarOT(
  token: string,
  id: number,
  dto: { fecha_programada: string; motivo: MotivoReagendar; comentario?: string },
): Promise<OT & { avisos_anulados: number }> {
  return fetchApi(token, `${API_URL}/api/ordenes/${id}/reagendar`, {
    method: 'PATCH',
    body: JSON.stringify(dto),
  });
}

export async function asignarTecnico(
  token: string,
  id: number,
  dto: { id_tecnico: number; bloque_horario?: string },
): Promise<OT> {
  return fetchApi(token, `${API_URL}/api/ordenes/${id}/asignar`, {
    method: 'PATCH',
    body: JSON.stringify(dto),
  });
}

export async function actualizarEstado(
  token: string,
  id: number,
  estado: string,
  obs_cancelacion?: string,
  obs_cliente_ausente?: string,
): Promise<OT> {
  return fetchApi(token, `${API_URL}/api/ordenes/${id}/estado`, {
    method: 'PATCH',
    body: JSON.stringify({ estado, obs_cancelacion, obs_cliente_ausente }),
  });
}

/**
 * MOD RF-04: el cierre del tecnico queda PENDIENTE_APROBACION hasta que el
 * jefe tecnico o el administrador lo aprueba (queda COMPLETADA) o lo rechaza
 * (vuelve EN_CURSO al tecnico, con el motivo en el historial).
 */
export async function aprobarCierre(token: string, id: number, observaciones?: string): Promise<OT> {
  return fetchApi(token, `${API_URL}/api/ordenes/${id}/aprobar-cierre`, {
    method: 'PATCH',
    body: JSON.stringify(observaciones ? { observaciones } : {}),
  });
}

export async function rechazarCierre(token: string, id: number, motivo: string): Promise<OT> {
  return fetchApi(token, `${API_URL}/api/ordenes/${id}/rechazar-cierre`, {
    method: 'PATCH',
    body: JSON.stringify({ motivo }),
  });
}

/** CU-31: una OT completada que espera la llamada de cortesia. */
export interface LlamadaPendiente {
  id_ot: number;
  tipo_ot: string;
  fecha_completada: string | null;
  tecnico: string | null;
  contacto: { nombre: string; telefono: string | null } | null;
  intentos: number;
  proximo_intento: string | null;
  /** Nunca se llamo, o ya pasaron las 2 horas desde el ultimo intento. */
  toca_llamar: boolean;
}

export async function llamadasPendientes(token: string): Promise<LlamadaPendiente[]> {
  return fetchApi(token, `${API_URL}/api/ordenes/llamadas-cortesia`);
}

export async function registrarLlamada(
  token: string,
  id: number,
  resultado: 'CONFORME' | 'NO_CONFORME' | 'SIN_RESPUESTA',
  observaciones?: string,
): Promise<{ id_ot: number; resultado: string; intento: number | null; id_ot_reparacion: number | null }> {
  return fetchApi(token, `${API_URL}/api/ordenes/${id}/llamada-cortesia`, {
    method: 'POST',
    body: JSON.stringify(observaciones ? { resultado, observaciones } : { resultado }),
  });
}

/** CU-56: el jefe tecnico resuelve la OT a distancia, sin visita. */
export async function resolverRemoto(token: string, id: number, observaciones: string): Promise<OT> {
  return fetchApi(token, `${API_URL}/api/ordenes/${id}/resolver-remoto`, {
    method: 'PATCH',
    body: JSON.stringify({ observaciones }),
  });
}

export async function listarTecnicos(token: string): Promise<Tecnico[]> {
  return fetchApi(token, `${API_URL}/api/ordenes/tecnicos`);
}

export async function listarCategoriasFalla(token: string): Promise<CategoriaFalla[]> {
  return fetchApi(token, `${API_URL}/api/ordenes/categorias-falla`);
}
