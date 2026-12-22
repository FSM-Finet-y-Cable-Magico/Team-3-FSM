import { Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { OnGatewayConnection, OnGatewayDisconnect } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import { AccesoTerrenoService } from '../../auth/acceso-terreno.js';

/** Mismo payload que firma `auth.service.ts` y que valida `jwt.strategy.ts`. */
export interface TokenPayload {
  userId: number;
  nombre_usuario: string;
  rol: string;
  id_empresa: number;
  /** SC-168. Los tokens emitidos antes no la traen: cuentan como 0. */
  version_sesion?: number;
  /** Vencimiento, en segundos (lo pone `jwtService.sign`). */
  exp?: number;
}

/** Lo que queda en `client.data.user`: la sesion ya validada contra la cuenta. */
export interface SesionSocket {
  userId: number;
  nombre_usuario: string;
  rol: string;
  id_empresa: number;
  version_sesion: number;
  exp?: number;
}

/**
 * SC-168: cada cuanto se revisan las conexiones ociosas. Ademas de esto, se
 * revalida al conectar, antes de cada accion y antes de cada envio; el latido
 * cubre al que esta conectado y no recibe nada, para que una cuenta revocada
 * no quede con el canal abierto hasta el proximo evento.
 */
export const LATIDO_MS = 30_000;

/**
 * Lo que se usa del servidor. Con `namespace`, Nest inyecta un `Namespace`; sin
 * el, un `Server`. Los dos tienen esto.
 */
interface ServidorSockets {
  in(sala: string): { fetchSockets(): Promise<unknown[]> };
  fetchSockets(): Promise<unknown[]>;
}

/** Lo minimo de un socket que se usa: sirve para `Socket` y `RemoteSocket`. */
interface SocketConectado {
  id: string;
  data: { user?: SesionSocket; autenticando?: Promise<void> };
  emit(evento: string, ...datos: unknown[]): unknown;
  disconnect(cerrar?: boolean): unknown;
}

/**
 * Base de los gateways que emiten por empresa.
 *
 * Existe para no repetir la autenticacion: los WebSocket no pasan por
 * `JwtAuthGuard` --ese guard es de HTTP-- asi que cada gateway tiene que
 * validar el token por su cuenta. Duplicar eso en cada uno es como se termina
 * con dos gateways que autentican distinto, y uno de los dos mal.
 *
 * Decisiones que hereda todo el que extienda esta clase:
 *
 * 1. La empresa sale SIEMPRE de la cuenta, nunca del mensaje del cliente. Si
 *    el cliente eligiera su sala, cualquiera podria escuchar la de la otra
 *    empresa.
 *
 * 2. La sala se une en el handler de `join_empresa`, NO en `handleConnection`.
 *    Es contraintuitivo y ya costo una vez: si el cliente no emite ese mensaje,
 *    se conecta bien pero no recibe nada, y el sintoma parece "el WebSocket no
 *    anda".
 *
 * 3. Sin token, con token vencido o sin acceso, se corta la conexion en vez de
 *    dejarla abierta sin sala. Falla ruidoso, no en silencio.
 *
 * 4. SC-168: una conexion abierta no conserva sus permisos. Con la regla de
 *    acceso de HTTP (acceso-terreno.ts) se revalida al conectar, antes de cada
 *    accion, antes de enviar a cada destinatario y cada LATIDO_MS. Si la
 *    cuenta perdio el acceso, cambio de version de sesion o de empresa, si el
 *    token vencio o si no se pudo leer, se corta la conexion --lo que la saca
 *    de sus salas-- sin enviarle antes el evento.
 */
export abstract class GatewayAutenticado implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  abstract server: ServidorSockets;

  protected abstract readonly logger: Logger;

  /** Nombre del evento con el que este gateway publica sus actualizaciones. */
  protected abstract readonly evento: string;

  private latido?: ReturnType<typeof setInterval>;

  constructor(
    protected readonly jwtService: JwtService,
    protected readonly configService: ConfigService,
    protected readonly acceso: AccesoTerrenoService,
  ) {}

  /**
   * La autenticacion lee la cuenta de la base, asi que termina despues de que
   * el cliente ya puede mandar mensajes; el navegador emite `join_empresa`
   * apenas conecta. Se deja la promesa en el socket para que `unirAEmpresa`
   * la espere: sin esto el join llegaba "sin sesion" y se cortaba.
   */
  handleConnection(client: Socket): Promise<void> {
    const autenticando = this.autenticar(client);
    client.data.autenticando = autenticando;
    return autenticando;
  }

  private async autenticar(client: Socket): Promise<void> {
    const token = this.extraerToken(client);
    if (!token) return this.rechazar(client, 'sin token');

    let payload: TokenPayload;
    try {
      // Mismo secreto que jwt.strategy.ts; verify() valida tambien la expiracion.
      payload = this.jwtService.verify<TokenPayload>(token, {
        secret: this.configService.get<string>('JWT_SECRET'),
      });
    } catch {
      return this.rechazar(client, 'token invalido o vencido');
    }

    const sesion = await this.validar(payload);
    if (typeof sesion === 'string') return this.rechazar(client, sesion);

    client.data.user = sesion;
    this.iniciarLatido();
    this.logger.log(`Cliente conectado: ${client.id} (empresa ${sesion.id_empresa})`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Cliente desconectado: ${client.id}`);
  }

  onModuleDestroy() {
    if (this.latido) clearInterval(this.latido);
    this.latido = undefined;
  }

  /** Une al cliente a la sala de SU empresa. Lo llama el `@SubscribeMessage`. */
  protected async unirAEmpresa(client: Socket) {
    await client.data.autenticando;
    if (!(await this.revalidar(client))) return;

    const room = this.sala(client.data.user.id_empresa);
    client.join(room);
    client.emit('joined', { room });
  }

  /**
   * Publica a los clientes de una empresa, revalidando a cada uno antes de
   * enviarle. No lanza: quien publica (una OT, el poller) no tiene por que
   * caerse si un socket falla.
   */
  async emitirActualizacion(id_empresa: number, datos: unknown): Promise<void> {
    try {
      const sockets = (await this.server.in(this.sala(id_empresa)).fetchSockets()) as unknown as SocketConectado[];
      await Promise.all(
        sockets.map(async (s) => {
          if (await this.revalidar(s, id_empresa)) s.emit(this.evento, datos);
        }),
      );
    } catch (error) {
      this.logger.error(
        `No se pudo publicar ${this.evento} a la empresa ${id_empresa}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private sala(id_empresa: number) {
    return `empresa_${id_empresa}`;
  }

  /**
   * Vuelve a validar una conexion abierta. Si ya no corresponde, la corta y
   * devuelve false. `id_empresa`, si viene, es la sala a la que se va a enviar:
   * tiene que seguir siendo la de la cuenta.
   */
  private async revalidar(client: SocketConectado, id_empresa?: number): Promise<boolean> {
    const actual = client.data.user;
    if (!actual) {
      this.rechazar(client, 'sin sesion');
      return false;
    }

    const sesion = await this.validar(actual);
    if (typeof sesion === 'string') {
      this.rechazar(client, sesion);
      return false;
    }
    if (sesion.id_empresa !== actual.id_empresa || (id_empresa !== undefined && sesion.id_empresa !== id_empresa)) {
      this.rechazar(client, 'cambio de empresa');
      return false;
    }

    client.data.user = sesion;
    return true;
  }

  /** La sesion vigente, o el motivo por el que ya no lo es. */
  private async validar(token: TokenPayload | SesionSocket): Promise<SesionSocket | string> {
    if (token.exp !== undefined && token.exp * 1000 <= Date.now()) return 'token vencido';

    const acceso = await this.acceso.resolver(token.userId);
    if (!acceso.permitido) return `sin acceso (${acceso.motivo})`;
    if ((token.version_sesion ?? 0) !== acceso.version_sesion) return 'version de sesion distinta';

    return {
      userId: token.userId,
      nombre_usuario: token.nombre_usuario,
      rol: acceso.perfil,
      id_empresa: acceso.id_empresa,
      version_sesion: acceso.version_sesion,
      exp: token.exp,
    };
  }

  private iniciarLatido() {
    if (this.latido) return;
    this.latido = setInterval(() => void this.revisarConexiones(), LATIDO_MS);
    // Que el latido no mantenga vivo el proceso al apagar.
    this.latido.unref?.();
  }

  private async revisarConexiones() {
    try {
      const sockets = (await this.server.fetchSockets()) as unknown as SocketConectado[];
      await Promise.all(sockets.map((s) => this.revalidar(s)));
    } catch (error) {
      this.logger.error('No se pudieron revisar las conexiones abiertas', error instanceof Error ? error.stack : String(error));
    }
  }

  private extraerToken(client: Socket): string | null {
    const desdeAuth = (client.handshake.auth as { token?: unknown })?.token;
    if (typeof desdeAuth === 'string' && desdeAuth.length > 0) return desdeAuth;

    // Un cliente Socket.io fuera del navegador puede mandarlo por cabecera.
    const header = client.handshake.headers.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) return header.slice(7);

    return null;
  }

  private rechazar(client: SocketConectado, motivo: string) {
    this.logger.warn(`Conexion rechazada (${motivo}): ${client.id}`);
    client.disconnect(true);
  }
}
