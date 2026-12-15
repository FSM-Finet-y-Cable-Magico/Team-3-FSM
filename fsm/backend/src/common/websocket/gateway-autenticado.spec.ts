import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { GatewayAutenticado, LATIDO_MS } from './gateway-autenticado.js';
import type { AccesoTerrenoService, ResultadoAcceso } from '../../auth/acceso-terreno.js';

/**
 * Fija el aislamiento de los WebSocket.
 *
 * Importa mas que en un endpoint HTTP: los gateways NO pasan por el
 * `JwtAuthGuard` global --ese es de HTTP-- asi que si esta clase se equivoca,
 * no hay una segunda barrera detras. Un cliente que lograra unirse a la sala de
 * otra empresa recibiria sus lecturas de red en vivo.
 *
 * SC-168: una conexion abierta no conserva sus permisos. Se revalida la cuenta
 * (acceso, empresa, version de sesion y vencimiento del token) al conectar,
 * antes de cada accion, antes de cada envio y cada LATIDO_MS. Si algo cambio o
 * no se pudo leer, se corta la conexion sin enviar nada.
 */
class GatewayDePrueba extends GatewayAutenticado {
  conectados: any[] = [];
  server: any = {
    in: jest.fn((sala: string) => ({
      fetchSockets: async () => this.conectados.filter((s) => s.salas.has(sala)),
    })),
    fetchSockets: jest.fn(async () => this.conectados),
  };
  protected readonly logger = new Logger('prueba');
  protected readonly evento = 'evento_prueba';
  // `unirAEmpresa` es protected: se expone para poder ejercitarlo.
  unir(client: any) {
    return this.unirAEmpresa(client);
  }
}

let acceso: ResultadoAcceso;
const resolver = jest.fn(async (_id: number) => acceso);

const socket = (over: Record<string, unknown> = {}) => {
  const s: any = {
    id: 'sock-1',
    handshake: { auth: { token: 't' }, headers: {} },
    data: {} as Record<string, unknown>,
    salas: new Set<string>(),
    emit: jest.fn(),
    disconnect: jest.fn(),
    ...over,
  };
  s.join = jest.fn((sala: string) => s.salas.add(sala));
  return s;
};

const TOKEN = { userId: 1, nombre_usuario: 'x', rol: 'ADMIN', id_empresa: 7, version_sesion: 2 };

const construir = (verify: () => unknown = () => TOKEN) =>
  new GatewayDePrueba(
    { verify } as any,
    { get: () => 'secreto' } as any,
    { resolver } as unknown as AccesoTerrenoService,
  );

/** Conecta, se une a su sala y queda en la lista del servidor. */
async function conectado(g: GatewayDePrueba, over: Record<string, unknown> = {}) {
  const c = socket(over);
  await g.handleConnection(c);
  await g.unir(c);
  g.conectados.push(c);
  return c;
}

beforeEach(() => {
  jest.clearAllMocks();
  acceso = { permitido: true, perfil: 'ADMIN', id_empresa: 7, version_sesion: 2, origen: 'GESTIONADA' };
});

describe('autenticacion de los gateways', () => {
  let g: GatewayDePrueba;
  afterEach(() => g?.onModuleDestroy());

  it('corta la conexion si no viene token', async () => {
    g = construir();
    const c = socket({ handshake: { auth: {}, headers: {} } });

    await g.handleConnection(c);

    expect(c.disconnect).toHaveBeenCalledWith(true);
    expect(c.data.user).toBeUndefined();
  });

  it('corta la conexion si el token no es valido o vencio', async () => {
    g = construir(() => {
      throw new Error('jwt expired');
    });
    const c = socket();

    await g.handleConnection(c);

    expect(c.disconnect).toHaveBeenCalledWith(true);
  });

  it('acepta el token por cabecera Authorization, no solo por auth', async () => {
    // Un cliente Socket.io fuera del navegador lo manda asi.
    g = construir();
    const c = socket({ handshake: { auth: {}, headers: { authorization: 'Bearer t' } } });

    await g.handleConnection(c);

    expect(c.disconnect).not.toHaveBeenCalled();
    expect(c.data.user.id_empresa).toBe(7);
  });

  it('la sala sale de la CUENTA, nunca de lo que mande el cliente ni del token', async () => {
    // Lo central: si el cliente eligiera su sala, cualquiera escucharia la de
    // la otra empresa mandando otro numero.
    g = construir(() => ({ ...TOKEN, id_empresa: 9 }));
    const c = await conectado(g);

    expect(c.join).toHaveBeenCalledWith('empresa_7');
    expect(c.join).toHaveBeenCalledTimes(1);
  });

  it('un join que llega mientras se autentica espera a que termine', async () => {
    // El navegador emite `join_empresa` apenas conecta, y la autenticacion lee
    // la cuenta de la base: el mensaje llega antes de que termine. Sin esperar,
    // se rechazaba "sin sesion" y el dashboard quedaba sin tiempo real. Paso
    // de verdad, probado contra el backend levantado.
    let liberar!: () => void;
    resolver.mockImplementationOnce(() => new Promise((ok) => (liberar = () => ok(acceso))));
    g = construir();
    const c = socket();

    const conectando = g.handleConnection(c);
    const uniendo = g.unir(c);
    liberar();
    await Promise.all([conectando, uniendo]);

    expect(c.disconnect).not.toHaveBeenCalled();
    expect(c.join).toHaveBeenCalledWith('empresa_7');
  });

  it('no une a nadie que no haya pasado por la autenticacion', async () => {
    g = construir();
    const c = socket();

    await g.unir(c);

    expect(c.join).not.toHaveBeenCalled();
    expect(c.disconnect).toHaveBeenCalledWith(true);
  });

  it.each([
    ['sin acceso a Terreno', () => (acceso = { permitido: false, motivo: 'SIN_CONCESION_TERRENO' })],
    ['con otra version de sesion', () => (acceso = { ...acceso, version_sesion: 3 } as ResultadoAcceso)],
    ['si no se pudo leer el acceso', () => (acceso = { permitido: false, motivo: 'ERROR_LECTURA' })],
  ])('corta la conexion %s al conectar', async (_n, preparar) => {
    preparar();
    g = construir();
    const c = socket();

    await g.handleConnection(c);

    expect(c.disconnect).toHaveBeenCalledWith(true);
    expect(c.data.user).toBeUndefined();
  });
});

describe('revalidacion de conexiones abiertas (SC-168)', () => {
  let g: GatewayDePrueba;
  afterEach(() => g?.onModuleDestroy());

  it('entrega a quien sigue vigente', async () => {
    g = construir();
    const c = await conectado(g);

    await g.emitirActualizacion(7, { hola: true });

    expect(g.server.in).toHaveBeenCalledWith('empresa_7');
    expect(c.emit).toHaveBeenCalledWith('evento_prueba', { hola: true });
  });

  it('antes de unirse a la sala revalida: si perdio el acceso, no entra', async () => {
    g = construir();
    const c = socket();
    await g.handleConnection(c);
    acceso = { permitido: false, motivo: 'CUENTA_INACTIVA' };

    await g.unir(c);

    expect(c.join).not.toHaveBeenCalled();
    expect(c.disconnect).toHaveBeenCalledWith(true);
  });

  it.each([
    ['perdio el acceso', () => (acceso = { permitido: false, motivo: 'SIN_CONCESION_TERRENO' })],
    ['cambio la version de sesion', () => (acceso = { ...acceso, version_sesion: 3 } as ResultadoAcceso)],
    ['cambio de empresa', () => (acceso = { ...acceso, id_empresa: 8 } as ResultadoAcceso)],
    ['no se pudo leer el acceso', () => (acceso = { permitido: false, motivo: 'ERROR_LECTURA' })],
  ])('si %s, corta sin enviar el evento', async (_n, cambiar) => {
    g = construir();
    const c = await conectado(g);
    cambiar();

    await g.emitirActualizacion(7, { secreto: true });

    expect(c.emit).not.toHaveBeenCalledWith('evento_prueba', expect.anything());
    expect(c.disconnect).toHaveBeenCalledWith(true);
  });

  it('un token vencido deja de recibir, aunque la cuenta siga vigente', async () => {
    g = construir(() => ({ ...TOKEN, exp: Math.floor(Date.now() / 1000) + 60 }));
    const c = await conectado(g);
    c.data.user.exp = Math.floor(Date.now() / 1000) - 1;

    await g.emitirActualizacion(7, { secreto: true });

    expect(c.emit).not.toHaveBeenCalledWith('evento_prueba', expect.anything());
    expect(c.disconnect).toHaveBeenCalledWith(true);
  });

  it('el latido revisa las conexiones ociosas cada 30 segundos', async () => {
    expect(LATIDO_MS).toBe(30_000);
    jest.useFakeTimers();
    try {
      g = construir();
      const c = await conectado(g);
      acceso = { permitido: false, motivo: 'CUENTA_INACTIVA' };

      await jest.advanceTimersByTimeAsync(LATIDO_MS);

      expect(c.disconnect).toHaveBeenCalledWith(true);
    } finally {
      g.onModuleDestroy();
      jest.useRealTimers();
    }
  });
});
