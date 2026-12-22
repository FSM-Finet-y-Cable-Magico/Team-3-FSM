import { writable, get } from 'svelte/store';
import { goto } from '$app/navigation';
import * as authApi from '$lib/api/auth.api';
import { elegirEmpresa } from './empresa-activa.store';

interface UsuarioPayload {
  userId: number;
  /** Para mostrar. Las cuentas del CRM pueden no tener nombre de usuario (SC-255). */
  nombre: string;
  rol: string;
  id_empresa: number;
}

interface AuthState {
  token: string | null;
  usuario: UsuarioPayload | null;
  isAuthenticated: boolean;
}

/**
 * La pantalla de /admin que se pidio sin sesion. La sesion es por pestaña, asi
 * que un enlace desde otro sistema (el CRM, SC-255) siempre pasa por el login:
 * sin esto se perdia y la persona terminaba en el dashboard.
 */
const CLAVE_DESTINO = 'fsm_destino';

export function recordarDestino(ruta: string) {
  sessionStorage.setItem(CLAVE_DESTINO, ruta);
}

function tomarDestino(): string | null {
  const ruta = sessionStorage.getItem(CLAVE_DESTINO);
  sessionStorage.removeItem(CLAVE_DESTINO);
  return ruta?.startsWith('/admin/') ? ruta : null;
}

function createAuthStore() {
  const { subscribe, set, update } = writable<AuthState>({
    token: null,
    usuario: null,
    isAuthenticated: false,
  });

  /**
   * El contenido del token. `atob` entrega bytes, no texto: sin pasarlos por
   * UTF-8, "José" se ve "JosÃ©". Y el JWT usa base64url, que `atob` no acepta.
   */
  function leerPayload(parte: string) {
    const binario = atob(parte.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(binario, (c) => c.charCodeAt(0))));
  }

  function decodeJwt(token: string): UsuarioPayload | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const payload = leerPayload(parts[1]);
      return {
        userId: payload.userId,
        // Los tokens emitidos antes de SC-255 no traen el nombre completo.
        nombre: payload.nombre_completo ?? payload.nombre_usuario ?? '',
        rol: payload.rol,
        id_empresa: payload.id_empresa,
      };
    } catch {
      return null;
    }
  }

  async function login(identificador: string, password: string): Promise<string> {
    const response = await authApi.login(identificador, password);
    const { token, rol, id_empresa, cambiar_password } = response;

    sessionStorage.setItem('fsm_token', token);
    elegirEmpresa(null);
    const usuario = decodeJwt(token);

    set({
      token,
      usuario,
      isAuthenticated: true,
    });

    const destino = tomarDestino();
    if (cambiar_password) {
      return '/cambiar-password';
    }
    // Un area por rol (MOD RF-34): el tecnico trabaja en /terreno y el resto
    // en /admin. Esta funcion es el UNICO lugar que decide eso tras el login;
    // la raiz y el layout de /admin lo repiten para el caso de volver con la
    // sesion ya abierta.
    if (rol === 'TECNICO') {
      return '/terreno';
    }
    return destino ?? '/admin/dashboard';
  }

  /**
   * SC-168: guarda el token nuevo que entrega el cambio de clave. El anterior
   * quedo invalido en el backend.
   */
  function reemplazarToken(token: string) {
    sessionStorage.setItem('fsm_token', token);
    set({ token, usuario: decodeJwt(token), isAuthenticated: true });
  }

  function logout() {
    sessionStorage.removeItem('fsm_token');
    // CU-33: la empresa elegida es de esta sesion, no de la siguiente.
    elegirEmpresa(null);
    set({ token: null, usuario: null, isAuthenticated: false });
    goto('/login');
  }

  function checkAuth() {
    const token = sessionStorage.getItem('fsm_token');
    if (!token) return;

    const usuario = decodeJwt(token);
    if (!usuario) {
      sessionStorage.removeItem('fsm_token');
      return;
    }

    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const payload = leerPayload(parts[1]);
        if (payload.exp) {
          const exp = payload.exp * 1000;
          if (Date.now() >= exp) {
            sessionStorage.removeItem('fsm_token');
            return;
          }
        }
      }
    } catch {
      sessionStorage.removeItem('fsm_token');
      return;
    }

    set({ token, usuario, isAuthenticated: true });
  }

  return {
    subscribe,
    login,
    reemplazarToken,
    logout,
    checkAuth,
  };
}

export const authStore = createAuthStore();
