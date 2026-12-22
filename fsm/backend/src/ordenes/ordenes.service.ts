import { normalizarPaginacion } from '../common/utils/paginacion.util.js';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, forwardRef } from '@nestjs/common';
import { Prisma, type orden_trabajo } from '../../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ReparacionesRecurrentesService } from './reparaciones-recurrentes.service.js';
import { ESTADO_SIN_REAGENDAR, SinReagendarService, superaElUmbral } from './sin-reagendar.service.js';
import { validarRut, variantesRut } from '../common/utils/rut.util.js';
import { CrearOtDto } from './dto/crear-ot.dto.js';
import { cajaDelCliente, rechazarSiHayBajaActiva } from './baja-del-cliente.js';
import { AsignarTecnicoDto } from './dto/asignar-tecnico.dto.js';
import { ReasignarTecnicoDto } from './dto/reasignar-tecnico.dto.js';
import { CambiarPrioridadDto } from './dto/cambiar-prioridad.dto.js';
import { ActualizarEstadoDto } from './dto/actualizar-estado.dto.js';
import { CerrarOtDto } from './dto/cerrar-ot.dto.js';
import { ACCION_A_ESTADO_G1, ORIGENES_VALIDOS_G1 } from './estado-equipo.constants.js';
import { problemaDeEquipo, type EquipoAValidar } from './validar-equipos.js';
import type { ReparacionDeclarada } from './reparacion-cierre.constants.js';
import {
  FAN_OUT_CIERRE,
  type FanOutCierre,
  type EquipoDeclarado,
  type EquipoFaltante,
} from './fan-out/fan-out-cierre.js';
import { cierreGuardado, completarSolicitudBaja, construirPayloadCierre, INCLUDE_PAYLOAD_CIERRE } from './fan-out/payload-cierre.js';
import {
  MOMENTO_FAN_OUT,
  TIPO_OT_BAJA,
  momentoPara,
  type MomentoFanOut,
} from './fan-out/momento-fan-out.js';
import { AprobarCierreDto } from './dto/aprobar-cierre.dto.js';
import { RechazarCierreDto } from './dto/rechazar-cierre.dto.js';
import { ResolverRemotoDto } from './dto/resolver-remoto.dto.js';
import { RegistrarLlamadaDto } from './dto/registrar-llamada.dto.js';
import { ReagendarOtDto } from './dto/reagendar-ot.dto.js';
import { ACCION_REAGENDAR, ESTADOS_REAGENDABLES, observacionReagendamiento } from './reagendar-ot.js';
import { ESTADO_PROGRAMADO } from '../notificaciones/avisos-mantencion.service.js';
import {
  aOrdenHistorial,
  ESTADOS_HISTORIAL_CLIENTE,
  ESTADOS_CON_ACCESO,
  LIMITE_HISTORIAL_CLIENTE,
  SELECT_HISTORIAL_CLIENTE,
  type OrdenHistorial,
} from './historial-cliente-tecnico.js';

/**
 * CU-31: resultados de la llamada de cortesia. Entran en
 * llamada_cortes.resultado (VARCHAR(15)). SIN_CONTACTO es el cierre despues del
 * tercer SIN_RESPUESTA.
 */
const RESULTADO_LLAMADA = {
  CONFORME: 'CONFORME',
  NO_CONFORME: 'NO_CONFORME',
  SIN_RESPUESTA: 'SIN_RESPUESTA',
  SIN_CONTACTO: 'SIN_CONTACTO',
} as const;
// Un solo intento (decidido el 17-12-2026). Si no contesta, la llamada se
// cierra como SIN_CONTACTO en vez de agendar otra a las 2 horas. Las que
// quedaron SIN_RESPUESTA con la regla anterior (3 intentos) se cierran en su
// proximo intento.
const MAX_INTENTOS_LLAMADA = 1;
const HORAS_ENTRE_INTENTOS = 2;
import { ESTADO_TICKET } from '../tickets/tickets.constants.js';
import { ESTADO_PUERTO } from '../planta-externa/dto/editar-topologia.dto.js';
import {
  ADVERTENCIA_DIRECCION,
  MENSAJE_SOLO_ADMIN,
  MIN_JUSTIFICACION_RIESGO,
  direccionConAntecedentes,
  mensajeVetado,
  vetoDelCliente,
} from '../clientes/lista-roja.js';
import { CloudinaryService } from '../cloudinary/cloudinary.service.js';
import type { UsuarioAutenticado } from '../common/types/usuario-autenticado.js';
import { DashboardGateway } from '../dashboard/dashboard.gateway.js';
import { nombresEnBase, ROL } from '../auth/roles.constants.js';
import { conDireccionResuelta } from './direccion-ot.js';
import { ESTADOS_OT_ACTIVAS } from './ot-activas.js';

/**
 * MOD RF-04: el cierre del tecnico deja la OT esperando que el jefe tecnico o
 * el administrador la apruebe. 20 caracteres: entra en orden_trabajo.estado
 * (VARCHAR(25)) sin migrar (D4 del plan).
 */
export const ESTADO_PENDIENTE_APROBACION = 'PENDIENTE_APROBACION';

const TRANSICIONES_VALIDAS: Record<string, string[]> = {
  PENDIENTE: ['ASIGNADA', 'CANCELADA'],
  ASIGNADA: ['EN_CURSO', 'PENDIENTE', 'PENDIENTE_CLIENTE_AUSENTE', 'CANCELADA'],
  // A COMPLETADA no se llega por aca: solo por el cierre del tecnico
  // (cerrarOT, que exige fotos y potencia) y la aprobacion del jefe
  // tecnico (aprobarCierre). Antes EN_CURSO → COMPLETADA estaba abierto y
  // salteaba las dos cosas.
  EN_CURSO: ['PENDIENTE_CLIENTE_AUSENTE', 'CANCELADA'],
  PENDIENTE_CLIENTE_AUSENTE: ['ASIGNADA', 'CANCELADA'],
  // Sale solo por aprobarCierre o rechazarCierre.
  PENDIENTE_APROBACION: [],
  COMPLETADA: [],
  CANCELADA: [],
};

const PRIORIDAD_ORDEN: Record<string, number> = { CRITICA: 0, ALTA: 1, MEDIA: 2, BAJA: 3 };

const MAX_EVIDENCIAS_DETALLE = 50;

/**
 * P0-d del acuerdo con G8: la OT de instalacion que pide G8 no tiene cliente,
 * y la persona a visitar vive en el snapshot de la solicitud. Solo nombre y
 * telefono --lo que el tecnico necesita para saber a quien visita y llamarlo
 * antes de marcar cliente ausente--; ni RUT ni email.
 */
const CONTACTO_SOLICITUD = {
  select: {
    nombre_completo: true,
    telefono: true,
    // La direccion a visitar. Desde que dejamos de crear una fila en
    // `direccion_servicio` --tabla del CRM, sin permiso de escritura en la
    // base compartida-- esta es la unica copia. Ver direccion-ot.ts.
    direccion_completa: true,
    comuna: true,
  },
} as const;

/**
 * MOD RF-32: el nivel vigente del semaforo es la ultima fila del cliente en
 * lista_negra (ver clientes/lista-roja.ts). La Vista lo lee de aca.
 */
const NIVEL_RIESGO_VIGENTE = { orderBy: { id_vetado: 'desc' }, take: 1, select: { nivel: true } } as const;

/**
 * MOD RF-04: el ultimo rechazo del cierre (su motivo va en observaciones). El
 * tecnico trabaja en /terreno y no ve el historial del detalle: sin esto no
 * sabria que corregir.
 */
const ULTIMO_RECHAZO = {
  where: { estado_anterior: 'PENDIENTE_APROBACION', estado_nuevo: 'EN_CURSO' },
  orderBy: { fecha_hora: 'desc' },
  take: 1,
  select: { observaciones: true, fecha_hora: true },
} as const;

const OT_INCLUDE = {
  cliente: {
    select: { id_cliente: true, nombre_completo: true, rut: true, es_conflictivo: true, lista_negra: NIVEL_RIESGO_VIGENTE },
  },
  tecnico: { select: { id_usuario: true, nombre_completo: true, nombre_usuario: true } },
  direccion: { select: { direccion_completa: true, comuna: true } },
  categoria_falla: { select: { id_categoria: true, nombre: true, sla_horas: true } },
  solicitud_integracion: CONTACTO_SOLICITUD,
  historial: ULTIMO_RECHAZO,
} as const;

@Injectable()
export class OrdenesService {
  private readonly logger = new Logger(OrdenesService.name);

  constructor(
    private reparaciones: ReparacionesRecurrentesService,
    private sinReagendar: SinReagendarService,
    private prisma: PrismaService,
    private cloudinary: CloudinaryService,
    @Inject(forwardRef(() => DashboardGateway)) private dashboardGateway: DashboardGateway,
    @Inject(FAN_OUT_CIERRE) private fanOut: FanOutCierre,
    @Inject(MOMENTO_FAN_OUT) private momentoFanOut: MomentoFanOut,
  ) {}

  /**
   * `opciones.id_ticket`: la OT nace de un ticket (CU-30) y queda vinculada.
   * No viene del DTO: solo lo pasa TicketsService.escalar.
   */
  async crearOT(
    dto: CrearOtDto,
    userId: number,
    id_empresa: number,
    opciones: { id_ticket?: number; rol?: string } = {},
  ) {
    if (!validarRut(dto.rut_cliente)) {
      throw new BadRequestException('RUT inválido');
    }

    const cliente = await this.prisma.cliente.findFirst({
      where: { rut: { in: variantesRut(dto.rut_cliente) }, id_empresa },
      include: { direcciones: { where: { es_principal: true }, take: 1 } },
    });

    if (!cliente) throw new NotFoundException('Cliente no encontrado');

    // CU-35: un cliente en ROJO (vetoDelCliente, ver lista-roja.ts) no recibe
    // instalacion. El administrador puede anular el bloqueo con una
    // justificacion escrita; queda en la auditoria con la OT creada.
    const veto = await vetoDelCliente(this.prisma, cliente);
    const justificacion = dto.justificacion_lista_roja?.trim() ?? '';
    const anulaBloqueo = veto !== null && dto.tipo_ot === 'INSTALACION';
    if (anulaBloqueo) {
      if (!justificacion) {
        throw new BadRequestException(mensajeVetado(veto.motivo));
      }
      if (opciones.rol !== 'ADMIN') throw new ForbiddenException(MENSAJE_SOLO_ADMIN);
      if (justificacion.length < MIN_JUSTIFICACION_RIESGO) {
        throw new BadRequestException(
          `La justificación para anular el bloqueo debe tener al menos ${MIN_JUSTIFICACION_RIESGO} caracteres`,
        );
      }
    }

    let estado = 'PENDIENTE';
    if (dto.id_tecnico) {
      const tecnico = await this.prisma.usuario.findFirst({
        where: { id_usuario: dto.id_tecnico, id_empresa, activo: true, fecha_eliminacion: null },
      });
      if (!tecnico) throw new NotFoundException('Técnico no encontrado');
      estado = 'ASIGNADA';
    }

    // La direccion tiene que ser del cliente: antes se aceptaba cualquier id, y
    // la OT podia terminar apuntando a la casa de otro cliente o de otra empresa.
    let direccion: { id_direccion: number; direccion_completa: string; comuna: string } | null =
      cliente.direcciones[0] ?? null;
    if (dto.id_direccion !== undefined && dto.id_direccion !== direccion?.id_direccion) {
      direccion = await this.prisma.direccion_servicio.findFirst({
        where: { id_direccion: dto.id_direccion, id_cliente: cliente.id_cliente },
        select: { id_direccion: true, direccion_completa: true, comuna: true },
      });
      if (!direccion) throw new BadRequestException('La dirección no pertenece al cliente');
    }
    const id_direccion = direccion?.id_direccion ?? null;

    // CU-20: el puerto elegido se reserva para el cliente hasta que el tecnico
    // confirma la instalacion al cerrar la OT.
    let puerto: { id_puerto: number; id_caja_nap: number | null } | null = null;
    if (dto.id_puerto !== undefined) {
      if (dto.tipo_ot !== 'INSTALACION') {
        throw new BadRequestException('Solo una OT de instalación reserva un puerto NAP');
      }
      const p = await this.prisma.puerto_nap.findFirst({
        where: { id_puerto: dto.id_puerto, caja_nap: { id_empresa } },
        select: { id_puerto: true, id_caja_nap: true, estado: true, numero_puerto: true },
      });
      if (!p) throw new BadRequestException('El puerto no existe en la empresa');
      if ((p.estado ?? '').toUpperCase() !== ESTADO_PUERTO.LIBRE) {
        throw new BadRequestException(`El puerto ${p.numero_puerto ?? p.id_puerto} no está libre`);
      }
      puerto = p;
    }

    // Una BAJA creada aca (al derivar un ticket de termino de servicio) sigue
    // las mismas reglas que la que pide el CRM: una por cliente, y con la caja
    // del cliente para que aprobar el retiro libere su puerto.
    let id_caja_baja: number | null = null;
    if (dto.tipo_ot === TIPO_OT_BAJA) {
      await rechazarSiHayBajaActiva(this.prisma, cliente.id_cliente, id_empresa);
      id_caja_baja = await cajaDelCliente(this.prisma, cliente.id_cliente, id_empresa);
    }

    // CU-35, excepcion 2: la direccion es de un cliente en ROJO. No bloquea:
    // la OT se crea y vuelve con la advertencia para verificar la identidad.
    const advertencia_lista_roja =
      !veto && direccion && (await direccionConAntecedentes(this.prisma, id_empresa, direccion, cliente.id_cliente))
        ? ADVERTENCIA_DIRECCION
        : null;

    const nueva = await this.prisma.$transaction(async (tx) => {
      const ot = await tx.orden_trabajo.create({
        data: {
          id_empresa,
          id_cliente: cliente.id_cliente,
          id_tecnico: dto.id_tecnico ?? null,
          id_direccion,
          id_ticket: opciones.id_ticket ?? null,
          ...(puerto && { id_caja_nap: puerto.id_caja_nap }),
          ...(id_caja_baja != null && { id_caja_nap: id_caja_baja }),
          tipo_ot: dto.tipo_ot,
          prioridad: dto.prioridad ?? 'MEDIA',
          estado,
          fecha_creacion: new Date(),
          fecha_programada: dto.bloque_horario ? new Date(dto.bloque_horario) : null,
          observaciones: dto.observaciones ?? null,
        },
      });

      await tx.historial_ot.create({
        data: {
          id_ot: ot.id_ot,
          id_usuario: userId,
          estado_anterior: null,
          estado_nuevo: estado,
          fecha_hora: new Date(),
        },
      });

      if (puerto) {
        await tx.puerto_nap.update({
          where: { id_puerto: puerto.id_puerto },
          data: { estado: ESTADO_PUERTO.RESERVADO, id_cliente_asociado: cliente.id_cliente },
        });
      }

      await tx.log_auditoria.create({
        data: {
          id_usuario: userId,
          accion: 'CREAR_OT',
          entidad_afectada: 'orden_trabajo',
          id_entidad_afectada: ot.id_ot,
          fecha_hora: new Date(),
        },
      });

      if (anulaBloqueo) {
        await tx.log_auditoria.create({
          data: {
            id_usuario: userId,
            accion: 'ANULAR_BLOQUEO_LISTA_ROJA',
            entidad_afectada: 'orden_trabajo',
            id_entidad_afectada: ot.id_ot,
            valor_nuevo: { justificacion, motivo_bloqueo: veto?.motivo ?? 'CONFLICTIVO' },
          },
        });
      }

      return ot;
    });

    const creada = await this.prisma.orden_trabajo.findUnique({
      where: { id_ot: nueva.id_ot },
      include: OT_INCLUDE,
    });
    // Recien creada en la transaccion de arriba: la relectura siempre la encuentra.
    return { ...conDireccionResuelta(creada!), advertencia_lista_roja };
  }

  async listarOT(
    id_empresa: number,
    filtros: {
      estado?: string;
      tipo_ot?: string;
      prioridad?: string;
      id_tecnico?: number;
      /** SC-255: solo los estados de ESTADOS_OT_ACTIVAS. */
      activas?: boolean;
      fecha_desde?: string;
      fecha_hasta?: string;
      // Rango del dia de operacion, ya resuelto a instantes por el controlador
      // (ver dia-habil.util.ts). El servicio no calcula la zona horaria ni la
      // recibe como texto: solo compara.
      dia_desde?: Date;
      dia_hasta?: Date;
      page?: number;
      limit?: number;
    },
  ) {
    const { page, limit, skip } = normalizarPaginacion(filtros.page, filtros.limit);

    // PRECEDENCIA: `dia_desde`/`dia_hasta` (vista de terreno) mandan sobre
    // `estado`. Si llegaran los dos, `estado` se ignora por completo: ni entra
    // al WHERE ni influye en el ORDER BY de mas abajo. Antes se descartaba del
    // WHERE pero seguia cambiando el orden, que era una combinacion incoherente.
    const esVistaDia = filtros.dia_desde !== undefined && filtros.dia_hasta !== undefined;

    const condiciones: Prisma.Sql[] = [Prisma.sql`id_empresa = ${id_empresa}`];
    if (esVistaDia) {
      // Vista de terreno (CU-11, M11): "mi dia" del tecnico = los 3 estados
      // activos sin condicion de fecha —el trabajo pendiente se arrastra y
      // sigue siendo de hoy—, mas COMPLETADA solo si se cerro dentro del dia.
      condiciones.push(Prisma.sql`(
        estado IN ('ASIGNADA', 'EN_CURSO', 'PENDIENTE_CLIENTE_AUSENTE')
        OR (estado IN ('COMPLETADA', 'PENDIENTE_APROBACION') AND fecha_completada >= ${filtros.dia_desde} AND fecha_completada < ${filtros.dia_hasta})
      )`);
    } else if (filtros.estado) {
      condiciones.push(Prisma.sql`estado = ${filtros.estado}`);
    }
    if (filtros.activas) condiciones.push(Prisma.sql`estado IN (${Prisma.join([...ESTADOS_OT_ACTIVAS])})`);
    if (filtros.tipo_ot) condiciones.push(Prisma.sql`tipo_ot = ${filtros.tipo_ot}`);
    if (filtros.prioridad) condiciones.push(Prisma.sql`prioridad = ${filtros.prioridad}`);
    if (filtros.id_tecnico) condiciones.push(Prisma.sql`id_tecnico = ${filtros.id_tecnico}`);
    if (filtros.fecha_desde) condiciones.push(Prisma.sql`fecha_creacion >= ${new Date(filtros.fecha_desde)}`);
    if (filtros.fecha_hasta) condiciones.push(Prisma.sql`fecha_creacion <= ${new Date(filtros.fecha_hasta)}`);
    const where = Prisma.join(condiciones, ' AND ');

    // El orden por prioridad se resuelve en SQL porque es un VarChar sin
    // orden alfabetico util (CRITICA/ALTA/MEDIA/BAJA); ver PRIORIDAD_ORDEN.
    const casoPrioridad = Prisma.join(
      Object.entries(PRIORIDAD_ORDEN).map(([p, n]) => Prisma.sql`WHEN ${p} THEN ${n}`),
      ' ',
    );
    // CU-11 pide la vista de terreno ordenada por prioridad y despues por
    // bloque horario, que es `fecha_programada`: el tecnico recorre su dia en
    // ese orden. Solo aplica a la vista del dia; el listado de administracion
    // conserva su orden por antiguedad, que es otro caso de uso.
    //
    // NULLS LAST porque `fecha_programada` es opcional: una OT sin bloque va al
    // final del grupo de su prioridad, no al principio, que es lo que hace
    // Postgres por defecto al ordenar ASC.
    const orderBy = esVistaDia
      ? Prisma.sql`(CASE prioridad ${casoPrioridad} ELSE 99 END) ASC, fecha_programada ASC NULLS LAST, id_ot ASC`
      : filtros.estado === 'PENDIENTE_CLIENTE_AUSENTE'
        ? Prisma.sql`fecha_creacion ASC, id_ot ASC`
        : Prisma.sql`(CASE prioridad ${casoPrioridad} ELSE 99 END) ASC, fecha_creacion DESC, id_ot DESC`;

    // OJO: estas dos son las unicas consultas del backend cuyo aislamiento por
    // empresa NO pasa por un `where` de Prisma, sino por la condicion armada a
    // mano en `condiciones` (arriba). Un middleware (`$use`) o una extension
    // (`$extends` con `query`) que inyecte `id_empresa` no cubre `$queryRaw`:
    // si se agrega esa defensa, hay que revisar este metodo aparte.
    const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS total FROM orden_trabajo WHERE ${where}`,
    );

    const idsPagina = await this.prisma.$queryRaw<{ id_ot: number }[]>(
      Prisma.sql`SELECT id_ot FROM orden_trabajo WHERE ${where} ORDER BY ${orderBy} LIMIT ${limit} OFFSET ${skip}`,
    );
    const ids = idsPagina.map((r) => r.id_ot);

    const filas = ids.length
      ? await this.prisma.orden_trabajo.findMany({ where: { id_ot: { in: ids } }, include: OT_INCLUDE })
      : [];
    const porId = new Map(filas.map((ot) => [ot.id_ot, conDireccionResuelta(ot)]));

    const enEspera = ids.filter((id) => porId.get(id)?.estado === ESTADO_SIN_REAGENDAR);
    // Una sola consulta para toda la pagina, no una por OT.
    const marcas = await this.sinReagendar.marcasDeEntrada(enEspera);

    const data = ids
      .map((id) => porId.get(id))
      .filter((ot): ot is NonNullable<typeof ot> => ot !== undefined)
      .map((ot) => {
        // RF-09 mide dias "sin reagendarse", que no es lo mismo que la
        // antiguedad de la OT: se cuenta desde que entro al estado. Ver
        // SinReagendarService.
        const dias =
          ot.estado === ESTADO_SIN_REAGENDAR
            ? this.sinReagendar.dias(marcas.get(ot.id_ot) ?? ot.fecha_creacion)
            : undefined;
        return {
          ...ot,
          antiguedad_dias: this.calcularAntiguedadDias(ot.fecha_creacion),
          dias_sin_reagendar: dias,
          alerta_sin_reagendar: dias !== undefined && superaElUmbral(dias),
        };
      });

    return { data, total, page, limit };
  }

  /**
   * RF-45: "la alerta permite reasignar la OT o marcarla como CRITICA
   * directamente desde el panel".
   *
   * Reasignar no es asignar. `asignarTecnico` exige estado PENDIENTE porque es
   * la primera asignacion; las OT que muestra el panel de detenidas estan en
   * ASIGNADA o EN_CURSO, o sea que ya tienen tecnico.
   *
   * El estado NO se toca: reasignar no es una transicion de la maquina de
   * estados, es cambiar quien la tiene. Una EN_CURSO reasignada sigue EN_CURSO,
   * y el cambio queda en el historial, que es lo que ademas reinicia el reloj
   * de las 24 horas de RF-45.
   */
  async reasignarTecnico(
    id_ot: number,
    dto: ReasignarTecnicoDto,
    userId: number,
    id_empresa: number,
  ) {
    const ot = await this.prisma.orden_trabajo.findFirst({ where: { id_ot, id_empresa } });
    if (!ot) throw new NotFoundException('OT no encontrada');
    if (!['ASIGNADA', 'EN_CURSO'].includes(ot.estado)) {
      throw new BadRequestException(
        'Solo se pueden reasignar OT en estado ASIGNADA o EN_CURSO',
      );
    }
    if (ot.id_tecnico === dto.id_tecnico) {
      throw new BadRequestException('La OT ya está asignada a ese técnico');
    }

    const tecnico = await this.prisma.usuario.findFirst({
      where: { id_usuario: dto.id_tecnico, id_empresa, activo: true, fecha_eliminacion: null },
    });
    if (!tecnico) throw new NotFoundException('Técnico no encontrado');

    await this.prisma.$transaction(async (tx) => {
      await tx.orden_trabajo.update({
        where: { id_ot },
        data: { id_tecnico: dto.id_tecnico },
      });
      await tx.historial_ot.create({
        data: {
          id_ot,
          id_usuario: userId,
          estado_anterior: ot.estado,
          estado_nuevo: ot.estado,
          observaciones: `Reasignada a ${tecnico.nombre_completo}`,
        },
      });
    });

    return this.obtenerOT(id_ot, { userId, id_empresa, rol: 'JEFE_TECNICO' } as UsuarioAutenticado);
  }

  /**
   * RF-45: la otra accion del panel. Sirve para cualquier prioridad, no solo
   * CRITICA: bajarla tambien es una decision legitima del jefe tecnico y no
   * tiene sentido dejar el camino de vuelta cerrado.
   */
  async cambiarPrioridad(
    id_ot: number,
    dto: CambiarPrioridadDto,
    userId: number,
    id_empresa: number,
  ) {
    const ot = await this.prisma.orden_trabajo.findFirst({ where: { id_ot, id_empresa } });
    if (!ot) throw new NotFoundException('OT no encontrada');
    if (['COMPLETADA', 'CANCELADA'].includes(ot.estado)) {
      throw new BadRequestException('No se puede cambiar la prioridad de una OT cerrada');
    }
    if (ot.prioridad === dto.prioridad) return ot;

    await this.prisma.$transaction(async (tx) => {
      await tx.orden_trabajo.update({ where: { id_ot }, data: { prioridad: dto.prioridad } });
      await tx.historial_ot.create({
        data: {
          id_ot,
          id_usuario: userId,
          estado_anterior: ot.estado,
          estado_nuevo: ot.estado,
          observaciones: `Prioridad ${ot.prioridad} → ${dto.prioridad}`,
        },
      });
    });

    return this.prisma.orden_trabajo.findFirst({ where: { id_ot } });
  }

  /**
   * SC-228: el jefe tecnico mueve la fecha de la visita (el tecnico no alcanza,
   * el cliente avisa que no estara, o no estaba). Sin migracion: el registro
   * legible va al historial y el estructurado a la auditoria.
   *
   * Desde cliente ausente la OT vuelve a ASIGNADA con el mismo tecnico, como
   * "Reintentar visita", pero con una fecha que no esta vencida.
   *
   * Los avisos de mantencion PROGRAMADO se anulan: su hora de envio y su texto
   * se calcularon con la fecha vieja.
   */
  async reagendarOT(
    id_ot: number,
    dto: ReagendarOtDto,
    userId: number,
    id_empresa: number,
    ahora = new Date(),
  ) {
    const ot = await this.prisma.orden_trabajo.findFirst({ where: { id_ot, id_empresa } });
    if (!ot) throw new NotFoundException('OT no encontrada');
    if (!ESTADOS_REAGENDABLES.includes(ot.estado)) {
      throw new BadRequestException(`No se puede reagendar una OT en estado ${ot.estado}`);
    }
    const comentario = dto.comentario?.trim() || null;
    if (dto.motivo === 'OTRO' && !comentario) {
      throw new BadRequestException('Indique el motivo en el comentario');
    }
    const nueva = new Date(dto.fecha_programada);
    if (nueva.getTime() <= ahora.getTime()) {
      throw new BadRequestException('La nueva fecha debe ser futura');
    }
    if (ot.fecha_programada && ot.fecha_programada.getTime() === nueva.getTime()) {
      throw new BadRequestException('La nueva fecha es igual a la actual');
    }

    const desdeAusente = ot.estado === 'PENDIENTE_CLIENTE_AUSENTE';
    const estadoNuevo = desdeAusente ? 'ASIGNADA' : ot.estado;

    // La fecha leida, como rango de 1 ms: Postgres guarda microsegundos y JS lee
    // milisegundos, asi que una igualdad exacta fallaria con una fecha escrita
    // por otro sistema.
    const fechaLeida = ot.fecha_programada
      ? { gte: ot.fecha_programada, lt: new Date(ot.fecha_programada.getTime() + 1) }
      : null;

    const avisos_anulados = await this.prisma.$transaction(async (tx) => {
      // El estado y la fecha leidos van en el where: si otro jefe la cancelo, el
      // tecnico la inicio u otro jefe la reagendo entretanto, no se escribe nada.
      // Sin el estado, una CANCELADA volvia a ASIGNADA con su puerto liberado;
      // sin la fecha, el historial del segundo decia "del" una fecha que ya no
      // era la vigente (observacion de Eduardo en #166).
      const { count: tocadas } = await tx.orden_trabajo.updateMany({
        where: { id_ot, estado: ot.estado, fecha_programada: fechaLeida },
        data: {
          fecha_programada: nueva,
          ...(desdeAusente && { estado: estadoNuevo, obs_cliente_ausente: null }),
        },
      });
      if (tocadas === 0) {
        throw new ConflictException('La OT cambió mientras se reagendaba. Recargue e intente de nuevo.');
      }
      await tx.historial_ot.create({
        data: {
          id_ot,
          id_usuario: userId,
          estado_anterior: ot.estado,
          estado_nuevo: estadoNuevo,
          observaciones: observacionReagendamiento(ot.fecha_programada, nueva, dto.motivo, comentario),
          fecha_hora: new Date(),
        },
      });
      await tx.log_auditoria.create({
        data: {
          id_usuario: userId,
          accion: ACCION_REAGENDAR,
          entidad_afectada: 'orden_trabajo',
          id_entidad_afectada: id_ot,
          valor_anterior: { fecha_programada: ot.fecha_programada?.toISOString() ?? null, estado: ot.estado },
          valor_nuevo: {
            fecha_programada: nueva.toISOString(),
            estado: estadoNuevo,
            motivo: dto.motivo,
            comentario,
          },
          fecha_hora: new Date(),
        },
      });
      const { count } = await tx.log_notificacion.deleteMany({
        where: { id_ot, estado_envio: ESTADO_PROGRAMADO },
      });
      return count;
    });

    this.dashboardGateway.emitirActualizacion(id_empresa, { tipo: 'OT_ACTUALIZADA', id_ot });
    return { ...(await this.obtenerDetalle(id_ot, id_empresa)), avisos_anulados };
  }

  private asegurarAcceso<T extends Pick<orden_trabajo, 'id_tecnico'>>(
    ot: T | null,
    user: UsuarioAutenticado,
    soloTecnico = false,
  ): T {
    if (!ot) throw new NotFoundException('OT no encontrada');
    const rolesPermitidos = soloTecnico ? ['TECNICO'] : ['ADMIN', 'JEFE_TECNICO', 'TECNICO'];
    if (!rolesPermitidos.includes(user.rol)) {
      throw new ForbiddenException('No tiene permiso para realizar esta acción.');
    }
    if (user.rol === 'TECNICO' && ot.id_tecnico !== user.userId) {
      throw new ForbiddenException('No tiene permiso para ver esta OT.');
    }
    return ot;
  }

  private async comprobarAcceso(id_ot: number, user: UsuarioAutenticado, soloTecnico = false) {
    const ot = await this.prisma.orden_trabajo.findFirst({
      where: { id_ot, id_empresa: user.id_empresa },
      select: { id_tecnico: true },
    });
    return this.asegurarAcceso(ot, user, soloTecnico);
  }

  async subirFoto(id_ot: number, file: Express.Multer.File | undefined, user: UsuarioAutenticado) {
    await this.comprobarAcceso(id_ot, user, true);
    return this.cloudinary.subirEvidencia(file);
  }

  async obtenerOT(id_ot: number, user: UsuarioAutenticado) {
    await this.comprobarAcceso(id_ot, user);
    return this.obtenerDetalle(id_ot, user.id_empresa, user.rol === 'TECNICO' ? user.userId : undefined);
  }

  private async obtenerDetalle(id_ot: number, id_empresa: number, id_tecnico?: number) {
    const ot = await this.prisma.orden_trabajo.findFirst({
      where: { id_ot, id_empresa, ...(id_tecnico !== undefined && { id_tecnico }) },
      include: {
        cliente: {
          select: {
            id_cliente: true,
            nombre_completo: true,
            rut: true,
            es_conflictivo: true,
            lista_negra: NIVEL_RIESGO_VIGENTE,
            // El tecnico debe poder llamar al cliente antes de marcar PENDIENTE_CLIENTE_AUSENTE; el email no hace falta para eso y se deja fuera por minima exposicion.
            telefono: true,
            direcciones: { where: { es_principal: true }, take: 1 },
          },
        },
        tecnico: { select: { id_usuario: true, nombre_completo: true, nombre_usuario: true } },
        direccion: { select: { direccion_completa: true, comuna: true } },
        categoria_falla: { select: { id_categoria: true, nombre: true, sla_horas: true } },
        // Las OT generadas por el monitoreo no cuelgan de un cliente sino de
        // una caja: sin esto la pantalla no tendría qué mostrar en "dónde ir".
        caja_nap: {
          select: { id_caja_nap: true, identificador_unico: true, latitud: true, longitud: true, zona: true },
        },
        // M14: sin `take` una OT muy manipulada arrastra su historial entero en
        // cada lectura del detalle. Se acotan las 20 transiciones mas recientes,
        // el mismo techo que ya usan `historialFallas` aca abajo y el historial
        // de OT de clientes.service. Alcanza porque la vista de detalle solo
        // itera el timeline, sin paginar; si alguna vez se le agrega un "ver
        // mas", este `take` hay que revisarlo y probablemente convertirlo en un
        // endpoint aparte y paginado.
        historial: { orderBy: { fecha_hora: 'desc' }, take: 20 },
        // El cierre no limita cuantas fotos ni materiales acepta, asi que la
        // lectura del detalle tampoco tiene cota natural. Mismo criterio que el
        // historial de aca arriba: un techo holgado para el caso real (3 a 5
        // fotos por OT) que evita arrastrar una OT anomala entera.
        fotos: {
          select: { id_foto: true, url_cloudinary: true, formato: true },
          orderBy: { fecha_subida: 'asc' },
          take: MAX_EVIDENCIAS_DETALLE,
        },
        materiales: {
          include: { tipo_equipo: { select: { nombre: true, categoria: true } } },
          take: MAX_EVIDENCIAS_DETALLE,
        },
        llamada: true,
        solicitud_integracion: CONTACTO_SOLICITUD,
      },
    });

    if (!ot) throw new NotFoundException('OT no encontrada');

    // potencia_optica_dbm y cantidad son Decimal: se serializan como string y
    // llegarian al front como "3.00" o "-21.50". Se normalizan a numero aqui
    // para que el tipo declarado en la vista sea el que realmente recibe.
    return {
      ...conDireccionResuelta(ot),
      potencia_optica_dbm:
        ot.potencia_optica_dbm === null ? null : Number(ot.potencia_optica_dbm),
      materiales: ot.materiales.map((material) => ({
        ...material,
        cantidad: Number(material.cantidad),
      })),
    };
  }

  async listarTecnicos(id_empresa: number) {
    const tecnicos = await this.prisma.usuario.findMany({
      where: {
        id_empresa,
        activo: true,
        fecha_eliminacion: null,
        // Acepta 'TECNICO' y 'Terreno': la base compartida nombra los roles
        // distinto. Ver src/auth/roles.constants.ts
        roles: { some: { rol: { nombre_rol: { in: nombresEnBase(ROL.TECNICO) } } } },
      },
      select: { id_usuario: true, nombre_completo: true, nombre_usuario: true },
    });

    if (tecnicos.length === 0) return [];

    // Un solo groupBy en lugar de un count por técnico. El filtro por
    // id_empresa evita sumar OT de otro tenant asignadas al mismo técnico.
    const activasPorTecnico = await this.prisma.orden_trabajo.groupBy({
      by: ['id_tecnico'],
      where: {
        id_empresa,
        id_tecnico: { in: tecnicos.map((t) => t.id_usuario) },
        estado: { in: ['ASIGNADA', 'EN_CURSO'] },
      },
      _count: { id_ot: true },
    });

    const activas = new Map(activasPorTecnico.map((row) => [row.id_tecnico, row._count.id_ot]));

    // Los técnicos sin OT no aparecen en el groupBy: se recorre la lista de
    // técnicos, no la del conteo, para que sigan saliendo con 0.
    return tecnicos.map((t) => ({ ...t, ot_activas_hoy: activas.get(t.id_usuario) ?? 0 }));
  }

  async asignarTecnico(
    id_ot: number,
    dto: AsignarTecnicoDto,
    userId: number,
    id_empresa: number,
  ) {
    const ot = await this.prisma.orden_trabajo.findFirst({ where: { id_ot, id_empresa } });
    if (!ot) throw new NotFoundException('OT no encontrada');
    if (ot.estado !== 'PENDIENTE') {
      throw new BadRequestException('Solo se pueden asignar OT en estado PENDIENTE');
    }

    const tecnico = await this.prisma.usuario.findFirst({
      where: { id_usuario: dto.id_tecnico, id_empresa, activo: true, fecha_eliminacion: null },
    });
    if (!tecnico) throw new NotFoundException('Técnico no encontrado');

    await this.prisma.$transaction(async (tx) => {
      await tx.orden_trabajo.update({
        where: { id_ot },
        data: {
          id_tecnico: dto.id_tecnico,
          estado: 'ASIGNADA',
          fecha_programada: dto.bloque_horario
            ? new Date(dto.bloque_horario)
            : ot.fecha_programada,
        },
      });

      await tx.historial_ot.create({
        data: {
          id_ot,
          id_usuario: userId,
          estado_anterior: 'PENDIENTE',
          estado_nuevo: 'ASIGNADA',
          fecha_hora: new Date(),
        },
      });

      await tx.log_auditoria.create({
        data: {
          id_usuario: userId,
          accion: 'ASIGNAR_TECNICO',
          entidad_afectada: 'orden_trabajo',
          id_entidad_afectada: id_ot,
          fecha_hora: new Date(),
        },
      });
    });

    return this.obtenerDetalle(id_ot, id_empresa);
  }

  async actualizarEstado(id_ot: number, dto: ActualizarEstadoDto, user: UsuarioAutenticado) {
    const { userId, id_empresa } = user;
    const ot = this.asegurarAcceso(
      await this.prisma.orden_trabajo.findFirst({ where: { id_ot, id_empresa } }),
      user,
    );

    const transicionesValidas = TRANSICIONES_VALIDAS[ot.estado] ?? [];
    if (!transicionesValidas.includes(dto.estado)) {
      throw new BadRequestException(
        `Transición de estado no permitida: ${ot.estado} → ${dto.estado}`,
      );
    }

    if (dto.estado === 'CANCELADA' && !dto.obs_cancelacion) {
      throw new BadRequestException('Se requiere motivo de cancelación');
    }

    if (dto.estado === 'PENDIENTE_CLIENTE_AUSENTE' && !dto.obs_cliente_ausente) {
      throw new BadRequestException('Se requiere observacion de cliente ausente');
    }

    const observacionEstado = dto.obs_cancelacion ?? dto.obs_cliente_ausente ?? null;
    // CU-30: si la OT venia de un ticket y se cancela, el ticket vuelve a
    // ABIERTO para que el jefe tecnico decida de nuevo, y se desvincula:
    // `id_ticket` es UNIQUE en la OT y vinculado no se podria volver a derivar.
    const soltarTicket = dto.estado === 'CANCELADA' && ot.id_ticket ? ot.id_ticket : null;

    await this.prisma.$transaction(async (tx) => {
      await tx.orden_trabajo.update({
        where: { id_ot },
        data: {
          estado: dto.estado,
          // El motivo de la cancelacion va solo al historial (abajo). Antes
          // se escribia tambien en `observaciones` y borraba lo que se habia
          // anotado al crear la OT (sc-265). El detalle lo lee del historial.
          ...(dto.estado === 'PENDIENTE_CLIENTE_AUSENTE' && {
            obs_cliente_ausente: dto.obs_cliente_ausente,
          }),
          ...(dto.estado === 'ASIGNADA' &&
            ot.estado === 'PENDIENTE_CLIENTE_AUSENTE' && {
              obs_cliente_ausente: null,
            }),
          ...(dto.estado === 'COMPLETADA' && { fecha_completada: new Date() }),
          ...(soltarTicket && { id_ticket: null }),
        },
      });
      if (soltarTicket) await this.moverTicket(tx, soltarTicket, id_ot, userId, 'cancelada');
      // CU-20: una instalacion cancelada devuelve su puerto RESERVADO.
      //
      // Se excluye la BAJA a proposito. Cancelar una baja significa que el
      // cliente sigue con servicio, y su puerto tiene que seguir OCUPADO. El
      // `liberar` de aca actua sobre puertos RESERVADO, asi que hoy no tocaba
      // uno ocupado --pero una baja sobre una instalacion todavia sin confirmar
      // si tiene puerto reservado, y cancelarla lo soltaba--. Vale dejarlo
      // explicito: es el tipo de OT, no el estado del puerto, lo que decide.
      if (dto.estado === 'CANCELADA' && ot.tipo_ot !== TIPO_OT_BAJA) {
        await this.moverPuerto(tx, ot, 'liberar');
      }

      await tx.historial_ot.create({
        data: {
          id_ot,
          id_usuario: userId,
          estado_anterior: ot.estado,
          estado_nuevo: dto.estado,
          observaciones: observacionEstado,
          fecha_hora: new Date(),
        },
      });

      await tx.log_auditoria.create({
        data: {
          id_usuario: userId,
          accion: 'ACTUALIZAR_ESTADO_OT',
          entidad_afectada: 'orden_trabajo',
          id_entidad_afectada: id_ot,
          valor_anterior: { estado: ot.estado },
          valor_nuevo: { estado: dto.estado, observacion: observacionEstado },
          fecha_hora: new Date(),
        },
      });
    });

    const resultado = await this.obtenerOT(id_ot, user);
    this.dashboardGateway.emitirActualizacion(id_empresa, { tipo: 'OT_ACTUALIZADA', id_ot });
    return resultado;
  }

  async cerrarOT(id_ot: number, dto: CerrarOtDto, user: UsuarioAutenticado) {
    const { userId, id_empresa } = user;
    const ot = this.asegurarAcceso(
      await this.prisma.orden_trabajo.findFirst({ where: { id_ot, id_empresa } }),
      user,
      true,
    );
    if (ot.estado !== 'EN_CURSO') {
      throw new BadRequestException('Solo se pueden cerrar OT en estado EN_CURSO');
    }

    // CU-56: sin visita no hay que fotografiar; con visita, la evidencia es
    // obligatoria (CU-17).
    const remota = dto.resuelto_remotamente ?? false;
    if (!remota && dto.fotos.length === 0) {
      throw new BadRequestException('Una resolución presencial requiere al menos una foto de evidencia');
    }

    let categoriaFalla: { id_categoria: number; nombre: string; sla_horas: number | null } | null = null;
    if (ot.tipo_ot === 'REPARACION') {
      if (!dto.id_categoria_falla) {
        throw new BadRequestException('Debe seleccionar la categoría de falla');
      }

      categoriaFalla = await this.prisma.categoria_falla.findUnique({
        where: { id_categoria: dto.id_categoria_falla },
      });

      if (!categoriaFalla) {
        throw new NotFoundException('Categoria de falla no encontrada');
      }

      if (
        categoriaFalla.nombre.toLowerCase() === 'otro' &&
        !dto.categoria_falla_otro?.trim()
      ) {
        throw new BadRequestException('Debe describir la categoría de falla');
      }
    }

    // G1 (8-nov-2026) exige tres datos para registrar el cierre de una
    // reparacion; sin ellos lo anota como DATOS_REPARACION_INCOMPLETOS. La
    // obligatoriedad se impone aca y no en el DTO porque depende del
    // `tipo_ot`, que el DTO no conoce --mismo caso que la categoria de falla--.
    //
    // El largo y los valores permitidos ya los valido el DTO. Aca solo se
    // comprueba que esten: un mensaje por campo faltante, no uno generico, que
    // es lo que el tecnico necesita leer desde el celular.
    let reparacion: ReparacionDeclarada | null = null;
    if (ot.tipo_ot === 'REPARACION') {
      const falla = dto.falla_reportada?.trim();
      const solucion = dto.solucion_aplicada?.trim();
      if (!falla) {
        throw new BadRequestException('Debe indicar qué falla encontró');
      }
      if (!solucion) {
        throw new BadRequestException('Debe indicar qué hizo para resolverla');
      }
      if (!dto.resultado_reparacion) {
        throw new BadRequestException('Debe indicar cómo quedó la reparación');
      }
      reparacion = {
        falla_reportada: falla,
        solucion_aplicada: solucion,
        resultado: dto.resultado_reparacion,
      };
    }

    // ACUERDO G1↔G3: los equipos individualizables van sobre numero_serie. Se
    // mapean a la accion semantica + literal de G1 y viajan en el fan-out; G1
    // aplica la transicion. Antes, la serie se valida aca contra el inventario
    // (ver validar-equipos.ts): el tecnico se entera en el domicilio y no
    // despues de que G1 procese el cierre.
    await this.validarSeries([...(dto.equipos_instalados ?? []), ...(dto.equipos_retirados ?? [])], {
      id_empresa,
      id_tecnico: userId,
    });
    const conEstadoG1 = (xs: CerrarOtDto['equipos_instalados']): EquipoDeclarado[] =>
      (xs ?? []).map((e) => ({
        numero_serie: e.numero_serie,
        accion: e.accion,
        estado_g1: ACCION_A_ESTADO_G1[e.accion],
        motivo: e.motivo,
        observacion_estado_fisico: e.observacion_estado_fisico,
        con_dano: e.con_dano,
        diagnostico: e.diagnostico,
      }));
    const equipos_instalados = conEstadoG1(dto.equipos_instalados);
    const equipos_retirados = conEstadoG1(dto.equipos_retirados);
    // NO pasan por `validarSeries`: esa comprueba que la serie este asignada al
    // tecnico que cierra, y un equipo que no se recupero es exactamente el que
    // el tecnico no tiene. Validarlos ahi haria imposible declarar un faltante.
    const equipos_faltantes: EquipoFaltante[] = (dto.equipos_faltantes ?? []).map((e) => ({
      numero_serie: e.numero_serie,
      motivo: e.motivo.trim(),
    }));

    // G3 valida que el material EXISTA en el catálogo de la empresa (input
    // propio); el SALDO lo valida G1 (ACUERDO G1↔G3). Sin esto, un id malo da
    // un 500 por FK en vez de un 400 claro.
    if (dto.materiales.length > 0) {
      const ids = [...new Set(dto.materiales.map((m) => m.id_tipo_equipo))];
      const existen = await this.prisma.tipo_equipo.count({
        where: { id_tipo_equipo: { in: ids }, id_empresa },
      });
      if (existen !== ids.length) {
        throw new BadRequestException('Uno o más materiales no existen en el catálogo de la empresa');
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.evidencia_foto.createMany({
        data: dto.fotos.map((f) => ({
          id_ot,
          url_cloudinary: f.url_cloudinary,
          formato: f.formato.slice(0, 5),
          tamano_kb: f.tamano_kb,
        })),
      });

      // ACUERDO G1↔G3 (Opcion A): G3 ya NO descuenta stock ni escribe
      // movimiento_inventario. Solo declara el uso; G1 valida saldo (CU-68) y
      // descuenta una sola vez (CU-58). Saldo insuficiente es una discrepancia
      // que G1 registra como ajuste, nunca un rechazo del cierre.
      if (dto.materiales.length > 0) {
        await tx.uso_material_ot.createMany({
          data: dto.materiales.map((m) => ({
            id_ot,
            id_tipo_equipo: m.id_tipo_equipo,
            cantidad: m.cantidad,
          })),
        });
      }

      // CU-31: la llamada de cortesia no se registra al cerrar. La hace siempre
      // el jefe tecnico, con la OT completada, desde el panel de llamadas.

      await tx.orden_trabajo.update({
        where: { id_ot },
        data: {
          // MOD RF-04: queda esperando aprobacion. fecha_completada es cuando
          // se termino el trabajo en terreno, no cuando se aprobo: es la que
          // miden los reportes y la que forma la clave de idempotencia.
          estado: ESTADO_PENDIENTE_APROBACION,
          // Tras un rechazo se conserva la del primer cierre: con el aviso al
          // cierre del tecnico, ese cierre ya se aviso con la clave
          // id_ot + fecha_completada, y una fecha nueva haria que G1 lo tome por
          // un cierre distinto y descuente el material dos veces. Con la misma
          // clave lo descarta como duplicado.
          fecha_completada: ot.fecha_completada ?? new Date(),
          potencia_optica_dbm: dto.potencia_optica_dbm,
          id_categoria_falla: categoriaFalla?.id_categoria ?? null,
          categoria_falla_otro: dto.categoria_falla_otro?.trim() || null,
          resuelto_remotamente: dto.resuelto_remotamente ?? false,
          // Snapshot para la reconciliacion por GET (mismo contenido que el webhook).
          //
          // La columna lleva DOS secciones independientes --los equipos y los
          // datos de reparacion-- y cada una puede venir sola. Se arma por
          // partes a proposito: con el `||` anterior, una reparacion sin
          // equipos habria dejado la columna en null y los tres datos se
          // habrian perdido entre el cierre y la aprobacion, que es cuando se
          // leen para avisarle a G1.
          cierre_equipos: cierreGuardado(
            equipos_instalados,
            equipos_retirados,
            reparacion,
            equipos_faltantes,
            dto.comentario_tecnico?.trim() || null,
          ),
        },
      });

      // CU-20: el tecnico confirma la instalacion; el puerto reservado para el
      // cliente queda OCUPADO.
      if (ot.tipo_ot === 'INSTALACION') await this.moverPuerto(tx, ot, 'confirmar');
      // La BAJA ya NO desconecta aca: lo hace `aprobarCierre`. Desconectar al
      // cerrar dejaba el puerto LIBRE mientras el equipo seguia en el domicilio
      // --y si el jefe tecnico rechazaba el cierre, libre para siempre, porque
      // `rechazarCierre` no lo devolvia--. Lo levanto G8 el 12-11-2026.

      await tx.historial_ot.create({
        data: {
          id_ot,
          id_usuario: userId,
          estado_anterior: 'EN_CURSO',
          estado_nuevo: ESTADO_PENDIENTE_APROBACION,
          // CU-56: la modalidad queda en el historial de la OT.
          observaciones: `Modalidad de resolución: ${remota ? 'REMOTA' : 'PRESENCIAL'}`,
        },
      });

      await tx.log_auditoria.create({
        data: {
          id_usuario: userId,
          accion: 'CERRAR_OT',
          entidad_afectada: 'orden_trabajo',
          id_entidad_afectada: id_ot,
        },
      });
    });

    const otActualizada = await this.prisma.orden_trabajo.findUnique({
      where: { id_ot },
      include: {
        cliente: { select: { id_cliente: true, nombre_completo: true, rut: true, es_conflictivo: true } },
        tecnico: { select: { id_usuario: true, nombre_completo: true, nombre_usuario: true } },
        direccion: { select: { direccion_completa: true, comuna: true } },
        categoria_falla: { select: { id_categoria: true, nombre: true, sla_horas: true } },
        fotos: true,
        materiales: { include: { tipo_equipo: { select: { nombre: true } } } },
        llamada: true,
        // Para resolver la direccion de una OT de G8, que no tiene fila en
        // `direccion_servicio`. Ver direccion-ot.ts.
        solicitud_integracion: CONTACTO_SOLICITUD,
      },
    });

    // Fan-out best-effort: el cierre ya se comprometio arriba. Si esto falla,
    // G1/G8 reconcilian por GET /api/integraciones/ordenes/:id/cierre.
    //
    // NO se espera, y eso es el punto. `WebhookFanOut` reintenta 3 veces con
    // 8 s de timeout y espera entre medio: con un webhook caido son ~27 s. Con
    // el `await` que habia antes, esos 27 s se los comia el tecnico en terreno,
    // desde el celular, esperando por algo que ya estaba guardado -- y con el
    // riesgo de que reintentara el cierre creyendo que fallo.
    // Con el aviso movido a la aprobacion (CIERRE_FAN_OUT_MOMENTO), aca no se
    // avisa: el jefe tecnico todavia puede rechazar. Una BAJA nunca avisa aca,
    // sea cual sea la variable (ver momentoPara).
    if (momentoPara(ot.tipo_ot, this.momentoFanOut) === 'CIERRE') void this.notificarCierre(id_ot);

    const advertencia_potencia =
      dto.potencia_optica_dbm < -24 || dto.potencia_optica_dbm > -19;
    const alerta_reparaciones_30_dias = otActualizada?.id_cliente
      ? await this.reparaciones.evaluar(otActualizada.id_cliente, id_empresa)
      : null;

    this.dashboardGateway.emitirActualizacion(id_empresa, { tipo: 'OT_ACTUALIZADA', id_ot });
    return {
      ...(otActualizada ? conDireccionResuelta(otActualizada) : otActualizada),
      advertencia_potencia,
      alerta_reparaciones_30_dias,
    };
  }

  /**
   * CU-20: el puerto que la OT reservo (RESERVADO, en su caja, a nombre de su
   * cliente) se confirma al cerrar o se libera al cancelar. La OT no guarda el
   * id del puerto: lo identifican la caja y el cliente.
   */
  private async moverPuerto(
    tx: Prisma.TransactionClient,
    ot: { id_caja_nap: number | null; id_cliente: number | null },
    como: 'confirmar' | 'liberar' | 'desconectar',
  ) {
    if (!ot.id_caja_nap || !ot.id_cliente) return;
    await tx.puerto_nap.updateMany({
      where: {
        id_caja_nap: ot.id_caja_nap,
        // Desconectar (CU-25) suelta el puerto ya ocupado; las otras dos
        // acciones actuan sobre la reserva de la instalacion (CU-20).
        estado: como === 'desconectar' ? ESTADO_PUERTO.OCUPADO : ESTADO_PUERTO.RESERVADO,
        id_cliente_asociado: ot.id_cliente,
      },
      data:
        como === 'confirmar'
          ? { estado: ESTADO_PUERTO.OCUPADO }
          : { estado: ESTADO_PUERTO.LIBRE, id_cliente_asociado: null },
    });
  }

  /**
   * Lo que le pasa al ticket cuando su OT termina (CU-30). Solo si el ticket
   * sigue DERIVADO_OT: un ticket que alguien ya movio a mano no se pisa.
   */
  private async moverTicket(
    tx: Prisma.TransactionClient,
    id_ticket: number,
    id_ot: number,
    userId: number,
    como: 'completada' | 'cancelada',
    remoto = false,
  ) {
    const data =
      como === 'completada'
        ? { estado: ESTADO_TICKET.RESUELTO, fecha_cierre: new Date(), resuelto_remotamente: remoto }
        : { estado: ESTADO_TICKET.ABIERTO };
    const r = await tx.ticket.updateMany({ where: { id_ticket, estado: ESTADO_TICKET.DERIVADO_OT }, data });
    if (r.count === 0) return;
    await tx.log_auditoria.create({
      data: {
        id_usuario: userId,
        accion: 'CAMBIAR_ESTADO_TICKET',
        entidad_afectada: 'ticket',
        id_entidad_afectada: id_ticket,
        valor_anterior: { estado: ESTADO_TICKET.DERIVADO_OT },
        valor_nuevo: { estado: data.estado, id_ot },
      },
    });
  }

  /**
   * CU-56: el jefe tecnico resuelve la OT a distancia (por telefono o
   * reconfigurando la ONT), sin que nadie vaya. No hay fotos, materiales ni
   * potencia medida en terreno. Queda COMPLETADA sin pasar por aprobacion: la
   * resolvio quien aprueba. Por eso el aviso a G1 y G8 sale aca en los dos
   * modos de CIERRE_FAN_OUT_MOMENTO.
   */
  async resolverRemoto(id_ot: number, dto: ResolverRemotoDto, user: UsuarioAutenticado) {
    const { userId, id_empresa } = user;
    const observaciones = dto.observaciones?.trim();
    if (!observaciones) throw new BadRequestException('Anota qué se hizo para resolverla');

    const ot = await this.prisma.orden_trabajo.findFirst({ where: { id_ot, id_empresa } });
    if (!ot) throw new NotFoundException('OT no encontrada');
    if (!['PENDIENTE', 'ASIGNADA', 'EN_CURSO', 'PENDIENTE_CLIENTE_AUSENTE'].includes(ot.estado)) {
      throw new BadRequestException(`Una OT ${ot.estado} no se puede resolver a distancia`);
    }
    if (dto.id_categoria_falla) {
      const cat = await this.prisma.categoria_falla.findUnique({ where: { id_categoria: dto.id_categoria_falla } });
      if (!cat) throw new NotFoundException('Categoria de falla no encontrada');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.orden_trabajo.update({
        where: { id_ot },
        data: {
          estado: 'COMPLETADA',
          fecha_completada: new Date(),
          resuelto_remotamente: true,
          ...(dto.id_categoria_falla && { id_categoria_falla: dto.id_categoria_falla }),
        },
      });
      await tx.historial_ot.create({
        data: {
          id_ot,
          id_usuario: userId,
          estado_anterior: ot.estado,
          estado_nuevo: 'COMPLETADA',
          observaciones: `Modalidad de resolución: REMOTA. ${observaciones}`,
        },
      });
      await tx.log_auditoria.create({
        data: {
          id_usuario: userId,
          accion: 'RESOLVER_REMOTO_OT',
          entidad_afectada: 'orden_trabajo',
          id_entidad_afectada: id_ot,
          valor_anterior: { estado: ot.estado },
          valor_nuevo: { estado: 'COMPLETADA', resuelto_remotamente: true, observaciones },
        },
      });
      if (ot.id_ticket) await this.moverTicket(tx, ot.id_ticket, id_ot, userId, 'completada', true);
    });

    void this.notificarCierre(id_ot);
    this.dashboardGateway.emitirActualizacion(id_empresa, { tipo: 'OT_ACTUALIZADA', id_ot });
    return this.obtenerDetalle(id_ot, id_empresa);
  }

  /**
   * CU-31: OT completadas que esperan la llamada de cortesia, con a quien
   * llamar. Las de G8 no tienen cliente todavia: se llama a la persona de la
   * solicitud. Las OT de una caja (monitoreo) no tienen a quien llamar.
   */
  async llamadasPendientes(id_empresa: number, ahora = new Date()) {
    const ots = await this.prisma.orden_trabajo.findMany({
      where: {
        id_empresa,
        estado: 'COMPLETADA',
        OR: [{ llamada: { is: null } }, { llamada: { resultado: RESULTADO_LLAMADA.SIN_RESPUESTA } }],
        AND: [{ OR: [{ id_cliente: { not: null } }, { solicitud_integracion: { isNot: null } }] }],
      },
      orderBy: { fecha_completada: 'asc' },
      take: 100,
      select: {
        id_ot: true,
        tipo_ot: true,
        fecha_completada: true,
        cliente: { select: { nombre_completo: true, telefono: true } },
        solicitud_integracion: { select: { nombre_completo: true, telefono: true } },
        tecnico: { select: { nombre_completo: true } },
        llamada: { select: { resultado: true, fecha_llamada: true, observaciones: true } },
      },
    });

    return ots.map((o) => {
      const persona = o.cliente ?? o.solicitud_integracion;
      // El numero de intento lo escribe registrarLlamadaCortesia en la observacion.
      const intentos = o.llamada ? Number(/intento (\d+)/.exec(o.llamada.observaciones ?? '')?.[1] ?? 1) : 0;
      const proximo = o.llamada ? new Date(o.llamada.fecha_llamada.getTime() + HORAS_ENTRE_INTENTOS * 3_600_000) : null;
      return {
        id_ot: o.id_ot,
        tipo_ot: o.tipo_ot,
        fecha_completada: o.fecha_completada,
        tecnico: o.tecnico?.nombre_completo ?? null,
        contacto: persona ? { nombre: persona.nombre_completo, telefono: persona.telefono } : null,
        intentos,
        proximo_intento: proximo?.toISOString() ?? null,
        toca_llamar: !proximo || ahora >= proximo,
      };
    });
  }

  /**
   * CU-31: registra el resultado de la llamada de cortesia.
   *  - CONFORME: cierra el ciclo de la OT.
   *  - NO_CONFORME: nueva OT de REPARACION, prioridad ALTA, para el mismo
   *    cliente y direccion, con el reclamo en las observaciones. Si la OT
   *    venia de un ticket, el ticket se reactiva y pasa a la OT nueva.
   *  - SIN_RESPUESTA: con un solo intento (MAX_INTENTOS_LLAMADA) queda
   *    SIN_CONTACTO, "Conformidad no confirmada por falta de contacto".
   */
  async registrarLlamadaCortesia(id_ot: number, dto: RegistrarLlamadaDto, user: UsuarioAutenticado) {
    const { userId, id_empresa } = user;
    const ot = await this.prisma.orden_trabajo.findFirst({ where: { id_ot, id_empresa }, include: { llamada: true } });
    if (!ot) throw new NotFoundException('OT no encontrada');
    if (ot.estado !== 'COMPLETADA') {
      throw new BadRequestException('La llamada de cortesía se registra con la OT completada');
    }
    if (ot.llamada && ot.llamada.resultado !== RESULTADO_LLAMADA.SIN_RESPUESTA) {
      throw new BadRequestException('La llamada de cortesía de esta OT ya está registrada');
    }
    const obs = dto.observaciones?.trim() || null;
    if (dto.resultado === RESULTADO_LLAMADA.NO_CONFORME && !obs) {
      throw new BadRequestException('Describa el problema que reporta el cliente');
    }

    let resultado: string = dto.resultado;
    let observaciones = obs;
    let intento: number | null = null;
    if (dto.resultado === RESULTADO_LLAMADA.SIN_RESPUESTA) {
      const previos = await this.prisma.log_auditoria.count({
        where: { accion: 'LLAMADA_CORTESIA', entidad_afectada: 'orden_trabajo', id_entidad_afectada: id_ot },
      });
      intento = previos + 1;
      if (intento >= MAX_INTENTOS_LLAMADA) {
        resultado = RESULTADO_LLAMADA.SIN_CONTACTO;
        observaciones = 'Conformidad no confirmada por falta de contacto.';
      } else {
        observaciones = `Sin respuesta (intento ${intento} de ${MAX_INTENTOS_LLAMADA})`;
      }
    }

    const id_ot_reparacion = await this.prisma.$transaction(async (tx) => {
      const ahora = new Date();
      await tx.llamada_cortes.upsert({
        where: { id_ot },
        create: { id_ot, resultado, observaciones, fecha_llamada: ahora },
        update: { resultado, observaciones, fecha_llamada: ahora },
      });

      let nueva: number | null = null;
      if (resultado === RESULTADO_LLAMADA.NO_CONFORME) {
        // id_ticket es UNIQUE en la OT: se suelta de la original antes.
        if (ot.id_ticket) await tx.orden_trabajo.update({ where: { id_ot }, data: { id_ticket: null } });
        const reparacion = await tx.orden_trabajo.create({
          data: {
            id_empresa,
            id_cliente: ot.id_cliente,
            id_direccion: ot.id_direccion,
            id_ticket: ot.id_ticket,
            tipo_ot: 'REPARACION',
            prioridad: 'ALTA',
            estado: 'PENDIENTE',
            fecha_creacion: ahora,
            observaciones: `Reclamo en la llamada de cortesía de la OT #${id_ot}: ${obs}`,
          },
        });
        nueva = reparacion.id_ot;
        await tx.historial_ot.create({
          data: { id_ot: nueva, id_usuario: userId, estado_anterior: null, estado_nuevo: 'PENDIENTE', observaciones: `Nace de la OT #${id_ot}` },
        });
        await tx.log_auditoria.create({
          data: {
            id_usuario: userId,
            accion: 'CREAR_OT',
            entidad_afectada: 'orden_trabajo',
            id_entidad_afectada: nueva,
            valor_nuevo: { origen: 'LLAMADA_CORTESIA', id_ot_original: id_ot },
          },
        });
        if (ot.id_ticket) {
          await tx.ticket.update({
            where: { id_ticket: ot.id_ticket },
            data: { estado: ESTADO_TICKET.DERIVADO_OT, fecha_cierre: null, resuelto_remotamente: false },
          });
          await tx.log_auditoria.create({
            data: {
              id_usuario: userId,
              accion: 'CAMBIAR_ESTADO_TICKET',
              entidad_afectada: 'ticket',
              id_entidad_afectada: ot.id_ticket,
              valor_anterior: { estado: ESTADO_TICKET.RESUELTO },
              valor_nuevo: { estado: ESTADO_TICKET.DERIVADO_OT, id_ot: nueva, motivo: 'Cliente no conforme en la llamada de cortesía' },
            },
          });
        }
      }

      await tx.historial_ot.create({
        data: {
          id_ot,
          id_usuario: userId,
          estado_anterior: 'COMPLETADA',
          estado_nuevo: 'COMPLETADA',
          observaciones: `Llamada de cortesía: ${resultado}${nueva ? ` → OT #${nueva}` : ''}`,
        },
      });
      await tx.log_auditoria.create({
        data: {
          id_usuario: userId,
          accion: 'LLAMADA_CORTESIA',
          entidad_afectada: 'orden_trabajo',
          id_entidad_afectada: id_ot,
          valor_nuevo: { resultado, intento, observaciones, id_ot_reparacion: nueva },
        },
      });
      return nueva;
    });

    this.dashboardGateway.emitirActualizacion(id_empresa, { tipo: 'OT_ACTUALIZADA', id_ot });
    return { id_ot, resultado, intento, id_ot_reparacion };
  }

  private async otPendienteDeAprobacion(id_ot: number, id_empresa: number) {
    const ot = await this.prisma.orden_trabajo.findFirst({ where: { id_ot, id_empresa } });
    if (!ot) throw new NotFoundException('OT no encontrada');
    if (ot.estado !== ESTADO_PENDIENTE_APROBACION) {
      throw new BadRequestException('Solo se puede aprobar o rechazar el cierre de una OT que espera aprobación');
    }
    return ot;
  }

  /**
   * MOD RF-04: el jefe tecnico o el administrador aprueba el cierre del
   * tecnico. Recien aca la OT queda COMPLETADA. Quien aprobo y lo que anoto
   * quedan en historial_ot, que ya guarda usuario y observaciones (D4).
   */
  async aprobarCierre(id_ot: number, dto: AprobarCierreDto, user: UsuarioAutenticado) {
    const { userId, id_empresa } = user;
    const ot = await this.otPendienteDeAprobacion(id_ot, id_empresa);
    const observaciones = dto.observaciones?.trim() || null;

    await this.prisma.$transaction(async (tx) => {
      await tx.orden_trabajo.update({ where: { id_ot }, data: { estado: 'COMPLETADA' } });
      await tx.historial_ot.create({
        data: {
          id_ot,
          id_usuario: userId,
          estado_anterior: ESTADO_PENDIENTE_APROBACION,
          estado_nuevo: 'COMPLETADA',
          observaciones,
        },
      });
      await tx.log_auditoria.create({
        data: {
          id_usuario: userId,
          accion: 'APROBAR_CIERRE_OT',
          entidad_afectada: 'orden_trabajo',
          id_entidad_afectada: id_ot,
          valor_anterior: { estado: ESTADO_PENDIENTE_APROBACION },
          valor_nuevo: { estado: 'COMPLETADA', observaciones },
        },
      });
      // CU-25: la baja desconecta el puerto del cliente recien aca, con el
      // cierre aprobado. Antes se hacia en `cerrarOT`: ver el comentario de
      // alla sobre el puerto que quedaba libre con el equipo aun instalado.
      if (ot.tipo_ot === TIPO_OT_BAJA) await this.moverPuerto(tx, ot, 'desconectar');

      // CU-30: el ticket derivado se resuelve cuando su OT se completa.
      if (ot.id_ticket) await this.moverTicket(tx, ot.id_ticket, id_ot, userId, 'completada', ot.resuelto_remotamente);
    });

    if (momentoPara(ot.tipo_ot, this.momentoFanOut) === 'APROBACION') void this.notificarCierre(id_ot);

    this.dashboardGateway.emitirActualizacion(id_empresa, { tipo: 'OT_ACTUALIZADA', id_ot });
    return this.obtenerDetalle(id_ot, id_empresa);
  }

  /**
   * MOD RF-04: el cierre no se acepta y la OT vuelve al tecnico, EN_CURSO,
   * con el motivo en el historial para que sepa que corregir.
   *
   * Se deshace la declaracion del cierre para que el tecnico pueda volver a
   * cerrar: la llamada de cortesia es 1:1 con la OT (id_ot UNIQUE) y el segundo
   * cierre reventaria, y los materiales se sumarian dos veces. Las fotos se
   * conservan: son evidencia de lo que se rechazo. Lo borrado queda en la
   * auditoria.
   *
   * Nunca avisa a G1 ni G8. Con el aviso todavia al cierre del tecnico, el
   * rechazo llega tarde: ese es el motivo para moverlo a la aprobacion.
   */
  async rechazarCierre(id_ot: number, dto: RechazarCierreDto, user: UsuarioAutenticado) {
    const { userId, id_empresa } = user;
    const motivo = dto.motivo?.trim();
    if (!motivo) throw new BadRequestException('Se requiere el motivo del rechazo');
    const ot = await this.otPendienteDeAprobacion(id_ot, id_empresa);

    await this.prisma.$transaction(async (tx) => {
      await tx.uso_material_ot.deleteMany({ where: { id_ot } });
      await tx.llamada_cortes.deleteMany({ where: { id_ot } });
      await tx.orden_trabajo.update({
        where: { id_ot },
        data: {
          estado: 'EN_CURSO',
          // fecha_completada NO se borra: forma la clave de idempotencia del
          // aviso a G1/G8. Ver cerrarOT.
          potencia_optica_dbm: null,
          id_categoria_falla: null,
          categoria_falla_otro: null,
          resuelto_remotamente: false,
          cierre_equipos: Prisma.JsonNull,
        },
      });
      await tx.historial_ot.create({
        data: {
          id_ot,
          id_usuario: userId,
          estado_anterior: ESTADO_PENDIENTE_APROBACION,
          estado_nuevo: 'EN_CURSO',
          observaciones: `Cierre rechazado: ${motivo}`,
        },
      });
      await tx.log_auditoria.create({
        data: {
          id_usuario: userId,
          accion: 'RECHAZAR_CIERRE_OT',
          entidad_afectada: 'orden_trabajo',
          id_entidad_afectada: id_ot,
          valor_anterior: {
            estado: ESTADO_PENDIENTE_APROBACION,
            fecha_completada: ot.fecha_completada?.toISOString() ?? null,
            potencia_optica_dbm: ot.potencia_optica_dbm == null ? null : Number(ot.potencia_optica_dbm),
            cierre_equipos: (ot.cierre_equipos ?? null) as Prisma.InputJsonValue,
          },
          valor_nuevo: { estado: 'EN_CURSO', motivo },
        },
      });
    });

    this.dashboardGateway.emitirActualizacion(id_empresa, { tipo: 'OT_ACTUALIZADA', id_ot });
    return this.obtenerDetalle(id_ot, id_empresa);
  }

  /**
   * Arma el payload desde la fila GUARDADA, con el mismo constructor que usa el
   * GET de reconciliacion: asi lo que recibe G1/G8 por webhook es, por
   * construccion, lo mismo que recuperan por GET si el webhook falla.
   *
   * Nunca lanza: el cierre ya esta comprometido y un error aca solo se
   * registra. La interfaz de fan-out tampoco lanza, pero leer la fila si puede.
   */
  private async notificarCierre(id_ot: number): Promise<void> {
    try {
      const ot = await this.prisma.orden_trabajo.findUnique({
        where: { id_ot },
        include: INCLUDE_PAYLOAD_CIERRE,
      });
      if (!ot) throw new Error('la OT cerrada no se encontro al releerla');
      await this.fanOut.notificar(construirPayloadCierre(await completarSolicitudBaja(this.prisma, ot, this.logger)));
    } catch (e) {
      this.logger.error(`fan-out del cierre ${id_ot}: ${(e as Error).message}`);
    }
  }

  /**
   * SC-260: las ordenes anteriores del cliente, para el tecnico en terreno.
   * Solo si tiene con ese cliente una OT suya que todavia no termina; si no, ni
   * se lee el historial. Un cliente de otra empresa da el mismo 403, para no
   * revelar que existe.
   */
  async historialClienteTecnico(id_cliente: number, user: UsuarioAutenticado): Promise<OrdenHistorial[]> {
    const enCurso = await this.prisma.orden_trabajo.count({
      where: {
        id_cliente,
        id_empresa: user.id_empresa,
        id_tecnico: user.userId,
        estado: { in: ESTADOS_CON_ACCESO },
      },
    });
    if (enCurso === 0) {
      throw new ForbiddenException('Solo puede ver el historial de clientes con una OT suya en curso');
    }

    const ots = await this.prisma.orden_trabajo.findMany({
      where: { id_cliente, id_empresa: user.id_empresa, estado: { in: ESTADOS_HISTORIAL_CLIENTE } },
      orderBy: [{ fecha_completada: 'desc' }, { id_ot: 'desc' }],
      take: LIMITE_HISTORIAL_CLIENTE,
      select: {
        ...SELECT_HISTORIAL_CLIENTE,
        fotos: { ...SELECT_HISTORIAL_CLIENTE.fotos, take: MAX_EVIDENCIAS_DETALLE },
      },
    });
    return ots.map(aOrdenHistorial);
  }

  async historialFallas(id_cliente: number, id_empresa: number) {
    const ots = await this.prisma.orden_trabajo.findMany({
      where: { id_cliente, id_empresa, tipo_ot: 'REPARACION' },
      orderBy: { fecha_creacion: 'desc' },
      take: 20,
      include: {
        historial: { orderBy: { fecha_hora: 'desc' }, take: 1 },
        fotos: { select: { url_cloudinary: true, formato: true } },
        materiales: {
          include: { tipo_equipo: { select: { nombre: true, categoria: true } } },
        },
        categoria_falla: true,
        llamada: true,
        ticket: { include: { categoria: true } },
      },
    });

    // Categoría de falla más frecuente
    const conteo = new Map<number, number>();
    for (const ot of ots) {
      const idCat = ot.id_categoria_falla ?? ot.ticket?.id_categoria;
      if (idCat) conteo.set(idCat, (conteo.get(idCat) ?? 0) + 1);
    }

    let categoria_frecuente: { id_categoria: number; nombre: string; sla_horas: number | null } | null = null;
    if (conteo.size > 0) {
      const [idTop] = [...conteo.entries()].sort((a, b) => b[1] - a[1])[0];
      const cat = await this.prisma.categoria_falla.findUnique({ where: { id_categoria: idTop } });
      if (cat) categoria_frecuente = { id_categoria: cat.id_categoria, nombre: cat.nombre, sla_horas: cat.sla_horas };
    }

    // Estadísticas
    const completadas = ots.filter((o) => o.estado === 'COMPLETADA');

    let tiempo_promedio_dias: number | null = null;
    const conTiempo = completadas.filter((o) => o.fecha_completada);
    if (conTiempo.length > 0) {
      const suma = conTiempo.reduce((acc, o) => {
        return acc + (new Date(o.fecha_completada!).getTime() - new Date(o.fecha_creacion).getTime());
      }, 0);
      tiempo_promedio_dias = Math.round((suma / conTiempo.length / 86400000) * 10) / 10;
    }

    let potencia_promedio_dbm: number | null = null;
    const conPotencia = completadas.filter((o) => o.potencia_optica_dbm !== null).slice(0, 5);
    if (conPotencia.length > 0) {
      const suma = conPotencia.reduce((acc, o) => acc + Number(o.potencia_optica_dbm), 0);
      potencia_promedio_dbm = Math.round((suma / conPotencia.length) * 10) / 10;
    }

    return {
      historial: ots,
      categoria_frecuente,
      estadisticas: {
        total_reparaciones: ots.length,
        reparaciones_completadas: completadas.length,
        tiempo_promedio_dias,
        potencia_promedio_dbm,
      },
    };
  }

  /**
   * Catalogo del paso "Materiales utilizados" del cierre: SOLO consumibles.
   *
   * Los equipos individualizables (router, ONU) quedan fuera a proposito. Por
   * el ACUERDO G1<->G3 esos se declaran por numero de serie en `equipos`, que
   * G1 mapea a su maquina de estados; no se cuentan por cantidad ni salen de
   * `stock_consumible`. Mientras se listaban aca, los 14 tipos de G1 aparecian
   * con "Stock: 0" y el boton de sumar deshabilitado, y el tecnico concluia
   * que los materiales de G1 "no aparecen" cuando en realidad iban en el paso
   * siguiente.
   *
   * El filtro es `false` o nulo, no `NOT true`: la columna admite nulos (hay
   * tipos cargados sin el dato) y en SQL `NOT (col = true)` tambien descarta
   * los nulos, que es justo lo que no queremos.
   */
  async obtenerMateriales(id_empresa: number) {
    const tipos = await this.prisma.tipo_equipo.findMany({
      where: {
        id_empresa,
        activo: true,
        OR: [{ requiere_serie_individual: false }, { requiere_serie_individual: null }],
      },
      include: {
        stock: {
          // El tipo_equipo ya esta acotado por empresa, pero su stock puede
          // vivir en una bodega del otro tenant. Las filas sin bodega asignada
          // se mantienen: no son atribuibles a otra empresa.
          where: { OR: [{ bodega: { id_empresa } }, { id_bodega: null }] },
          select: { id_stock: true, cantidad_disponible: true, umbral_minimo: true },
          take: 1,
        },
      },
    });

    return tipos.map((t) => ({
      id_tipo_equipo: t.id_tipo_equipo,
      nombre: t.nombre,
      categoria: t.categoria,
      requiere_serie_individual: t.requiere_serie_individual ?? false,
      stock: t.stock[0]
        ? {
            cantidad_disponible: Number(t.stock[0].cantidad_disponible),
            umbral_minimo: t.stock[0].umbral_minimo
              ? Number(t.stock[0].umbral_minimo)
              : null,
          }
        : null,
    }));
  }

  /**
   * Los equipos que el tecnico lleva encima: los que G1 le asigno y siguen en
   * "Asignado a técnico". El formulario de cierre los sugiere al escribir la
   * serie de un equipo instalado.
   */
  async misEquipos(user: UsuarioAutenticado) {
    const unidades = await this.prisma.unidad_equipo.findMany({
      where: {
        id_empresa: user.id_empresa,
        id_tecnico_asignado: user.userId,
        // Los mismos origenes que valida el cierre, enteros: lo que se sugiere
        // es exactamente lo que despues se acepta.
        estado: { in: ORIGENES_VALIDOS_G1.INSTALADO_EN_CLIENTE },
      },
      select: { numero_serie: true, modelo: true, tipo_equipo: { select: { nombre: true } } },
      orderBy: { numero_serie: 'asc' },
    });
    return unidades.map((u) => ({ numero_serie: u.numero_serie, modelo: u.modelo, tipo: u.tipo_equipo?.nombre ?? null }));
  }

  /**
   * Valida contra `unidad_equipo` las series declaradas al cerrar. Junta los
   * problemas de todos los equipos en un solo 400, para que el tecnico los
   * corrija de una vez desde el celular. Las reglas, en validar-equipos.ts.
   */
  private async validarSeries(equipos: EquipoAValidar[], ctx: { id_empresa: number; id_tecnico: number }) {
    if (equipos.length === 0) return;

    const series = [...new Set(equipos.map((e) => e.numero_serie))];
    // Solo la empresa del tecnico: lo de otra cuenta como desconocido. Y sin
    // distinguir mayusculas, porque el formulario sube la serie a mayusculas
    // y el inventario de G1 no promete guardarla asi.
    const unidades = await this.prisma.unidad_equipo.findMany({
      where: { numero_serie: { in: series, mode: 'insensitive' }, id_empresa: ctx.id_empresa },
      select: { numero_serie: true, estado: true, id_empresa: true, id_tecnico_asignado: true },
    });
    const clave = (serie: string) => serie.toUpperCase();
    const porSerie = new Map(unidades.map((u) => [clave(u.numero_serie), u]));

    const problemas = equipos
      .map((e) => problemaDeEquipo(e, porSerie.get(clave(e.numero_serie)), ctx))
      .filter((p): p is string => p !== null);
    if (problemas.length > 0) throw new BadRequestException(problemas.join('. '));
  }

  async listarCategoriasFalla() {
    return this.prisma.categoria_falla.findMany({
      select: { id_categoria: true, nombre: true, sla_horas: true },
      orderBy: { nombre: 'asc' },
    });
  }

  private calcularAntiguedadDias(fecha: Date) {
    return Math.max(0, Math.floor((Date.now() - new Date(fecha).getTime()) / 86400000));
  }

}
