import { API_URL } from './config.js';
import { pedirJson, pedirCrudo } from './http.js';

export interface LoginResponse {
  token: string;
  rol: string;
  id_empresa: number;
  cambiar_password: boolean;
}

export interface CrearUsuarioDto {
  nombre_completo: string;
  nombre_usuario: string;
  password_temporal: string;
  rol: string;
  id_empresa: number;
  /** Opcional. Los otros grupos identifican al tecnico por RUT. */
  rut?: string;
  email?: string;
}

/** `identificador`: el correo o el nombre de usuario (SC-255). */
export async function login(identificador: string, password: string): Promise<LoginResponse> {
  const res = await fetch(`${API_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nombre_usuario: identificador, password }),
  });

  if (res.status >= 400) {
    const data = await res.json();
    throw new Error(data.message || 'Error de autenticación');
  }

  return res.json();
}

/**
 * SC-168: cambiar la clave invalida todas las sesiones de la cuenta, tambien
 * la actual, y el backend responde con un token nuevo. Hay que guardarlo
 * (`authStore.reemplazarToken`): con el anterior, la peticion siguiente es 401.
 */
export async function cambiarPassword(
  token: string,
  nueva_password: string,
  confirmar_password: string
): Promise<LoginResponse> {
  return pedirJson<LoginResponse>(
    token,
    `${API_URL}/api/auth/cambiar-password`,
    {
      method: 'POST',
      body: JSON.stringify({ nueva_password, confirmar_password }),
    },
    'Error al cambiar contraseña',
  );
}

export async function crearUsuario(token: string, dto: CrearUsuarioDto): Promise<void> {
  await pedirCrudo(
    token,
    `${API_URL}/api/auth/usuarios`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dto),
    },
    'Error al crear usuario',
  );
}

export async function listarUsuarios(token: string): Promise<
  Array<{
    id_usuario: number;
    id_empresa: number | null;
    nombre_completo: string;
    nombre_usuario: string;
    email: string | null;
    fecha_creacion: string;
    rol: string;
    /** CU-43: el listado trae tambien las cuentas desactivadas. */
    activo: boolean;
  }>
> {
  return pedirJson(token, `${API_URL}/api/auth/usuarios`, undefined, 'Error al listar usuarios');
}

/**
 * CU-43: desactivar o reactivar una cuenta. Devuelve cuantas OT activas le
 * quedan al usuario, para avisar que hay que reasignarlas.
 */
export async function cambiarActivo(
  token: string,
  id_usuario: number,
  activo: boolean,
): Promise<{ id_usuario: number; activo: boolean; ot_activas: number }> {
  return pedirJson(
    token,
    `${API_URL}/api/auth/usuarios/${id_usuario}/activo`,
    { method: 'PATCH', body: JSON.stringify({ activo }) },
    'Error al cambiar el estado de la cuenta',
  );
}
