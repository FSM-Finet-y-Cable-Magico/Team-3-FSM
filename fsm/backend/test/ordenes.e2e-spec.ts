import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { Controller, Get, INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { UploadApiOptions, UploadApiResponse, UploadResponseCallback } from 'cloudinary';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { AuthService } from '../src/auth/auth.service.js';
import { CLOUDINARY_CLIENT } from '../src/cloudinary/cloudinary.service.js';
import { FAN_OUT_CIERRE } from '../src/ordenes/fan-out/fan-out-cierre.js';
import { Prisma } from '../generated/prisma/client.js';

/**
 * SC-168: la estrategia JWT ya no cree el rol ni la empresa del token; los lee
 * de la cuenta en cada peticion. Aca la cuenta es la del ultimo token firmado
 * con `token(...)`: las peticiones de estas pruebas salen de a una, asi que
 * cada una encuentra la cuenta de su token.
 */
let cuentaDelToken = { rol: 'TECNICO', id_empresa: 1 };
const firmarComo = (jwt: JwtService, rol: string, id_empresa: number) => {
  cuentaDelToken = { rol, id_empresa };
  return jwt.sign({ userId: 7, rol, id_empresa });
};
const leerCuenta = async () => ({
  id_usuario: 7, nombre_usuario: 'prueba.usuario', id_empresa: cuentaDelToken.id_empresa,
  activo: true, fecha_eliminacion: null, acceso_pendiente: false, version_sesion: 0,
  roles: [{ rol: { nombre_rol: cuentaDelToken.rol } }], gestion_accesos: null,
});

// Evolución del arnés de #43/#42: los guards, DTO, servicios de OT/clientes y
// el cliente Prisma generado son reales. Solo se sustituyen persistencia,
// autenticación de credenciales y transporte del SDK (nunca la autorización).
@Controller('test-denegado')
class SinRolesController {
  @Get() obtener() { return { expuesto: true }; }
}

const historial = Array.from({ length: 25 }, (_, i) => ({
  id_historial: i + 1, fecha_hora: new Date(2026, 0, i + 1), estado_nuevo: 'ASIGNADA',
}));
const crearOrdenes = () => [
  { id_ot: 1, id_empresa: 1, id_tecnico: 7, estado: 'EN_CURSO', tipo_ot: 'REPARACION', id_cliente: 1 },
  { id_ot: 2, id_empresa: 1, id_tecnico: 8, estado: 'EN_CURSO', tipo_ot: 'REPARACION', id_cliente: 2 },
  { id_ot: 3, id_empresa: 2, id_tecnico: 7, estado: 'EN_CURSO', tipo_ot: 'REPARACION', id_cliente: 3 },
  { id_ot: 4, id_empresa: 1, id_tecnico: null, estado: 'PENDIENTE', tipo_ot: 'INSTALACION', id_cliente: 4 },
];
let ordenes = crearOrdenes();
const clientes = Array.from({ length: 130 }, (_, i) => ({ id_cliente: i + 1, id_empresa: i < 125 ? 1 : 2 }));
const prisma = {
  $connect: async () => undefined,
  $disconnect: async () => undefined,
  orden_trabajo: {
    findFirst: jest.fn(async ({ where, select, include }: Prisma.orden_trabajoFindFirstArgs = {}) => {
      const row = ordenes.find(o => o.id_ot === where?.id_ot && o.id_empresa === where?.id_empresa &&
        (where.id_tecnico === undefined || o.id_tecnico === where.id_tecnico));
      if (!row) return null;
      if (select) return { id_tecnico: row.id_tecnico };
      const historyArgs = include?.historial;
      const take = typeof historyArgs === 'object' ? historyArgs.take : undefined;
      // Prisma SIEMPRE devuelve el array cuando la relacion va en `include`,
      // nunca undefined. El doble tiene que modelar eso: si omite `materiales`
      // o `fotos`, el servicio hace .map sobre undefined y todo
      // GET /ordenes/:id responde 500 solo dentro del arnes.
      return {
        ...row,
        historial: [...historial].reverse().slice(0, take),
        cliente: { nombre_completo: 'Cliente de prueba' },
        materiales: [],
        fotos: [],
        llamada: null,
      };
    }),
    // Mismo criterio que `findFirst`: con `include`, Prisma devuelve las
    // relaciones siempre (array vacio o null), nunca las omite. El payload del
    // fan-out se arma desde esta relectura.
    findUnique: jest.fn(async ({ where, include }: Prisma.orden_trabajoFindUniqueArgs) => {
      const row = ordenes.find(o => o.id_ot === where.id_ot);
      if (!row || !include) return row;
      return {
        ...row,
        fecha_creacion: new Date(2026, 0, 1),
        fecha_completada: new Date(2026, 0, 2),
        cliente: null, direccion: null, categoria_falla: null, llamada: null,
        solicitud_integracion: null, materiales: [], fotos: [],
      };
    }),
    update: jest.fn(async ({ where, data }: Prisma.orden_trabajoUpdateArgs) => {
      const row = ordenes.find(o => o.id_ot === where.id_ot)!;
      if (typeof data.estado === 'string') row.estado = data.estado;
      return row;
    }),
    // SC-228: reagendar escribe con el estado leido en el where.
    updateMany: jest.fn(async ({ where, data }: Prisma.orden_trabajoUpdateManyArgs) => {
      const row = ordenes.find(o => o.id_ot === where?.id_ot && o.estado === where?.estado);
      if (!row) return { count: 0 };
      if (typeof data.estado === 'string') row.estado = data.estado;
      return { count: 1 };
    }),
    findMany: jest.fn(async (_args: Prisma.orden_trabajoFindManyArgs) => []),
    count: jest.fn(async () => 1),
  },
  cliente: {
    // El cliente esta guardado SIN guion a proposito: la columna cliente.rut
    // es compartida con los otros grupos y en produccion hay mitad
    // "12345678-5" y mitad "123456785". El doble compara contra el texto
    // guardado, como compara Postgres, y no contra lo que llega en la URL.
    findFirst: jest.fn(async ({ where }: Prisma.clienteFindFirstArgs = {}) => {
      const grafias = typeof where?.rut === 'string' ? [where.rut] : ((where?.rut as { in?: string[] })?.in ?? []);
      return grafias.includes('123456785') && where?.id_empresa === 1
        ? { id_cliente: 1, rut: '123456785', nombre_completo: 'Cliente de prueba', direcciones: [], contratos: [] }
        : null;
    }),
    findMany: jest.fn(async ({ where, skip = 0, take }: Prisma.clienteFindManyArgs = {}) =>
      clientes.filter(c => c.id_empresa === where?.id_empresa).slice(skip, take === undefined ? undefined : skip + take)),
    count: jest.fn(async ({ where }: Prisma.clienteCountArgs = {}) => clientes.filter(c => c.id_empresa === where?.id_empresa).length),
  },
  // MOD RF-32: la ficha trae el nivel del semaforo desde lista_negra.
  lista_negra: { findMany: jest.fn(async () => []) },
  // RF-53: la ficha trae la zona desde la ONT o la caja del puerto.
  registro_ont: { findFirst: jest.fn(async () => null) },
  puerto_nap: { findFirst: jest.fn(async () => null) },
  // CU-43 y SC-168: la estrategia JWT lee la cuenta en cada peticion.
  usuario: { findUnique: jest.fn(leerCuenta) },
  // CU-33: la estrategia JWT valida que la empresa activa del ADMIN exista.
  empresa: {
    findUnique: jest.fn(async ({ where }: Prisma.empresaFindUniqueArgs) =>
      [1, 2].includes(where.id_empresa as number) ? { id_empresa: where.id_empresa } : null),
  },
  categoria_falla: { findUnique: jest.fn(async () => ({ id_categoria: 1, nombre: 'Señal', sla_horas: 24 })) },
  evidencia_foto: { createMany: jest.fn(async (_args: Prisma.evidencia_fotoCreateManyArgs) => ({ count: 1 })) },
  historial_ot: { create: jest.fn(async (_args: Prisma.historial_otCreateArgs) => ({})) },
  log_auditoria: { create: jest.fn(async (_args: Prisma.log_auditoriaCreateArgs) => ({})) },
  // SC-228: reagendar anula los avisos de mantencion programados de la OT.
  log_notificacion: { deleteMany: jest.fn(async (_args: Prisma.log_notificacionDeleteManyArgs) => ({ count: 0 })) },
  llamada_cortes: {
    create: jest.fn(async (_args: Prisma.llamada_cortesCreateArgs) => ({})),
    deleteMany: jest.fn(async (_args: Prisma.llamada_cortesDeleteManyArgs) => ({ count: 1 })),
  },
  // Inventario de G1 en la base compartida: el cierre valida ahi la serie de
  // cada equipo declarado, y el tecnico lista lo que lleva encima.
  unidad_equipo: {
    findMany: jest.fn(async (_args: Prisma.unidad_equipoFindManyArgs) => [] as unknown[]),
  },
  tipo_equipo: {
    findFirst: jest.fn(async () => ({ nombre: 'Cable' })),
    // La rama de monitoreo agrego al cierre una validacion de que el material
    // exista en el catalogo de la empresa (ACUERDO G1-G3: G3 valida existencia,
    // G1 valida saldo). Devolver el largo de `where.id_tipo_equipo.in` simula
    // "todos los ids existen", que es el caso feliz que ejercitan estos tests;
    // un doble que devolviera 0 haria fallar el cierre con 400, no con 500.
    count: jest.fn(async (args: Prisma.tipo_equipoCountArgs = {}) => {
      const ids = (args.where?.id_tipo_equipo as { in?: number[] })?.in;
      return ids ? ids.length : 1;
    }),
  },
  stock_consumible: {
    findFirst: jest.fn(async () => ({ id_stock: 1, id_bodega: null, cantidad_disponible: 10 })),
    update: jest.fn(async (_args: Prisma.stock_consumibleUpdateArgs) => ({})),
  },
  movimiento_inventario: { create: jest.fn(async (_args: Prisma.movimiento_inventarioCreateArgs) => ({})) },
  uso_material_ot: {
    createMany: jest.fn(async (_args: Prisma.uso_material_otCreateManyArgs) => ({ count: 1 })),
    deleteMany: jest.fn(async (_args: Prisma.uso_material_otDeleteManyArgs) => ({ count: 1 })),
  },
  $queryRaw: jest.fn(async (sql: Prisma.Sql) => sql.sql.includes('COUNT(*)') ? [{ total: 0 }] : []),
  $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
};
// Espia del aviso a G1. El cierre no descuenta stock: declara el uso y
// notifica, y G1 confirma el descuento desde su inventario.
const notificarG1 = jest.fn(async () => {});

const imagenRemota = { secure_url: 'https://res.cloudinary.com/demo/image/upload/v1/evidencia.jpg', format: 'jpg', bytes: 2048 } as UploadApiResponse;
const sdk = { uploader: { upload_stream: jest.fn((_options: UploadApiOptions, callback?: UploadResponseCallback) => ({
  end: (_buffer: Buffer) => callback?.(undefined, imagenRemota),
})) } };
// Las OT 1, 2 y 3 son REPARACION, asi que un cierre valido lleva los tres
// datos que exige G1 (falla, solucion y resultado). Sin ellos el DTO responde
// 400 antes de llegar al servicio, que es justo lo que prueba
// 'una reparacion sin los datos de G1 no se puede cerrar'.
const cierre = () => ({
  fotos: [{ url_cloudinary: 'https://res.cloudinary.com/demo/image/upload/v1/evidencia.jpg', formato: 'jpg', tamano_kb: 1 }],
  materiales: [{ id_tipo_equipo: 1, cantidad: 2 }],
  potencia_optica_dbm: -21, resultado_llamada: 'CONFORME', id_categoria_falla: 1,
  falla_reportada: 'Fibra cortada en el poste', solucion_aplicada: 'Se empalmo la fibra',
  resultado_reparacion: 'RESUELTO',
});

describe('API real: autenticación, permisos, evidencias y consultas', () => {
  let app: INestApplication;
  let appConCloud: INestApplication;
  let jwt: JwtService;
  const token = (rol = 'TECNICO', id_empresa = 1) => firmarComo(jwt, rol, id_empresa);
  const get = (id: number, rol = 'TECNICO', empresa = 1) => request(app.getHttpServer())
    .get('/api/ordenes/' + id).auth(token(rol, empresa), { type: 'bearer' });
  const foto = (id: number, rol = 'TECNICO') => request(app.getHttpServer())
    .post('/api/ordenes/' + id + '/foto').auth(token(rol), { type: 'bearer' })
    .attach('file', Buffer.from('imagen de prueba'), { filename: 'foto.jpg', contentType: 'image/jpeg' });
  const cerrar = (id: number, rol = 'TECNICO', dto = cierre()) => request(app.getHttpServer())
    .post('/api/ordenes/' + id + '/cerrar').auth(token(rol), { type: 'bearer' }).send(dto);
  const estado = (id: number, rol = 'TECNICO', nuevo = 'CANCELADA') => request(app.getHttpServer())
    .patch('/api/ordenes/' + id + '/estado').auth(token(rol), { type: 'bearer' })
    .send({ estado: nuevo, obs_cancelacion: 'Cancelación de prueba' });

  async function crearApp(configurada: boolean) {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule], controllers: [SinRolesController] })
      .overrideProvider(ConfigService).useValue(new ConfigService({
        JWT_SECRET: process.env.JWT_SECRET, JWT_EXPIRES_IN: '8h',
        FRONTEND_URL: 'http://127.0.0.1:5173',
        CLOUDINARY_CLOUD_NAME: configurada ? 'cloud-de-prueba' : '',
        CLOUDINARY_API_KEY: configurada ? 'key-de-prueba' : '',
        CLOUDINARY_API_SECRET: configurada ? 'secret-de-prueba' : '',
      }))
      .overrideProvider(PrismaService).useValue(prisma)
      .overrideProvider(CLOUDINARY_CLIENT).useValue(sdk)
      .overrideProvider(FAN_OUT_CIERRE).useValue({ nombre: 'doble', notificar: notificarG1 })
      .overrideProvider(AuthService).useValue({
        login: async () => ({ access_token: 'prueba' }),
        cambiarPassword: async () => ({ ok: true }),
        listarUsuarios: async () => [],
      }).compile();
    const nuevaApp = moduleRef.createNestApplication();
    nuevaApp.setGlobalPrefix('api');
    nuevaApp.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await nuevaApp.init();
    return nuevaApp;
  }
  beforeAll(async () => {
    app = await crearApp(false);
    appConCloud = await crearApp(true);
    jwt = app.get(JwtService);
  });
  beforeEach(() => { ordenes = crearOrdenes(); jest.clearAllMocks(); });
  afterAll(async () => { await app?.close(); await appConCloud?.close(); });

  it('carga el SQL del cliente Prisma ESM real', () => {
    expect(Prisma.sql`SELECT ${7}`.values).toEqual([7]);
  });
  it('login público conserva acceso sin token', async () => {
    await request(app.getHttpServer()).post('/api/auth/login')
      .send({ nombre_usuario: 'prueba.usuario', password: 'Prueba123!' }).expect(201);
  });
  it.each(['/dashboard', '/clientes', '/clientes/rut/12345678-5', '/ordenes', '/dashboard/empresas', '/auth/usuarios'])
    ('GET %s sin token responde 401 antes de evaluar roles', async ruta => {
      await request(app.getHttpServer()).get('/api' + ruta).expect(401);
    });
  it.each(['foto', 'cerrar'])('POST OT/%s sin token responde 401', async operacion => {
    await request(app.getHttpServer()).post('/api/ordenes/1/' + operacion).send(cierre()).expect(401);
  });
  it('PATCH estado sin token responde 401', async () => {
    await request(app.getHttpServer()).patch('/api/ordenes/1/estado').send({ estado: 'EN_CURSO' }).expect(401);
  });
  it.each(['basura', 'firma', 'vencido'])('rechaza token %s', async caso => {
    const invalido = caso === 'basura' ? 'no-es-token' : jwt.sign({ userId: 7, rol: 'TECNICO', id_empresa: 1 },
      caso === 'firma' ? { secret: 'otro-secreto' } : { expiresIn: -1 });
    await request(app.getHttpServer()).get('/api/ordenes/1').auth(invalido, { type: 'bearer' }).expect(401);
  });
  it('sirve las acciones y diagnosticos de equipo con los literales exactos de G1', async () => {
    // La Vista los pide de aca en vez de tener su propia copia: G1 los compara
    // con tildes, y una copia en el navegador se desincroniza sin que nadie se
    // entere hasta que G1 rechaza un cierre. Si alguien edita las constantes
    // sin avisarle a G1, esta prueba cae primero.
    const res = await request(app.getHttpServer())
      .get('/api/ordenes/acciones-equipo').auth(token(), { type: 'bearer' }).expect(200);

    expect(res.body.diagnosticos).toEqual([
      'No enciende', 'Se reinicia continuamente', 'Sin señal óptica', 'Copla o puerto dañado',
      'Falla de configuración', 'Daño físico visible', 'Causa desconocida', 'Otro',
    ]);
    expect(res.body.diagnostico_por_defecto).toBe('Causa desconocida');

    // Son DOS, no cuatro. G1 elimino `RETIRADO_A_BODEGA` y `BAJA_EN_TERRENO` el
    // 8-sept-2026: todo retiro entra a su taller como "En revisión" y ellos
    // deciden despues si vuelve a bodega o se da de baja. Al tecnico le queda un
    // solo boton de retiro.
    const porAccion = Object.fromEntries(res.body.acciones.map((a: any) => [a.accion, a]));
    expect(Object.keys(porAccion).sort()).toEqual(['INSTALADO_EN_CLIENTE', 'RETIRADO_PARA_DIAGNOSTICO']);
    // `es_retiro` es lo que decide si el formulario exige diagnostico.
    expect(porAccion.INSTALADO_EN_CLIENTE).toMatchObject({ es_retiro: false, estado_g1: 'Instalado en cliente' });
    expect(porAccion.RETIRADO_PARA_DIAGNOSTICO).toMatchObject({ es_retiro: true, estado_g1: 'En revisión' });
  });

  it('no confunde "acciones-equipo" con el detalle de una OT', async () => {
    // `@Get(':id')` esta declarada despues a proposito. Si alguien la sube de
    // lugar, esta ruta pasaria a buscar la OT numero "acciones-equipo".
    const res = await request(app.getHttpServer())
      .get('/api/ordenes/acciones-equipo').auth(token(), { type: 'bearer' }).expect(200);
    expect(res.body.acciones).toBeDefined();
  });

  it('el tecnico lista los equipos que lleva encima; el jefe no tiene "mis equipos"', async () => {
    prisma.unidad_equipo.findMany.mockResolvedValueOnce([
      { numero_serie: 'ONT-1', modelo: 'HG8145', tipo_equipo: { nombre: 'ONT' } },
    ]);
    // Tambien prueba el orden de las rutas: no la toma `@Get(':id')`.
    const res = await request(app.getHttpServer())
      .get('/api/ordenes/mis-equipos').auth(token('TECNICO'), { type: 'bearer' }).expect(200);
    expect(res.body).toEqual([{ numero_serie: 'ONT-1', modelo: 'HG8145', tipo: 'ONT' }]);
    expect(prisma.unidad_equipo.findMany.mock.calls.at(-1)?.[0]?.where).toMatchObject({
      id_empresa: 1,
      id_tecnico_asignado: 7,
    });

    await request(app.getHttpServer())
      .get('/api/ordenes/mis-equipos').auth(token('JEFE_TECNICO'), { type: 'bearer' }).expect(403);
  });

  it('un handler sin @Roles permanece cerrado', async () => {
    await request(app.getHttpServer()).get('/api/test-denegado').auth(token('ADMIN'), { type: 'bearer' }).expect(403);
  });
  it.each(['ADMIN', 'JEFE_TECNICO', 'TECNICO'])('cambiar contraseña permite %s autenticado', async rol => {
    await request(app.getHttpServer()).post('/api/auth/cambiar-password').auth(token(rol), { type: 'bearer' })
      .send({ nueva_password: 'Nueva1234!', confirmar_password: 'Nueva1234!' }).expect(201);
  });
  it('TECNICO no accede a clientes ni empresas administrativas', async () => {
    for (const ruta of ['/clientes', '/clientes/rut/12345678-5', '/dashboard/empresas', '/auth/usuarios']) {
      await request(app.getHttpServer()).get('/api' + ruta).auth(token(), { type: 'bearer' }).expect(403);
    }
  });
  it('TECNICO no consulta la ficha ni su historial en persistencia', async () => {
    await request(app.getHttpServer()).get('/api/clientes/rut/12345678-5')
      .auth(token(), { type: 'bearer' }).expect(403);
    expect(prisma.cliente.findFirst).not.toHaveBeenCalled();
    expect(prisma.orden_trabajo.findMany).not.toHaveBeenCalled();
  });
  it.each(['ADMIN', 'JEFE_TECNICO'])('%s consulta la ficha por RUT solo en su empresa', async rol => {
    const res = await request(app.getHttpServer()).get('/api/clientes/rut/12345678-5')
      .auth(token(rol), { type: 'bearer' }).expect(200);
    expect(res.body.cliente).toMatchObject({ id_cliente: 1, rut: '123456785' });
    await request(app.getHttpServer()).get('/api/clientes/rut/12345678-5')
      .auth(token(rol, 2), { type: 'bearer' }).expect(404);
    expect(prisma.cliente.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { rut: { in: expect.arrayContaining(['123456785', '12345678-5']) }, id_empresa: 2 },
    }));
  });

  // El operador no tiene por que saber con que grafia cargo el RUT el grupo
  // que dio de alta al cliente. Las tres formas llegan al mismo cliente.
  it.each(['12345678-5', '123456785', '12.345.678-5'])('la ficha se encuentra escribiendo el RUT como %s', async escrito => {
    const res = await request(app.getHttpServer()).get(`/api/clientes/rut/${escrito}`)
      .auth(token('ADMIN'), { type: 'bearer' }).expect(200);
    expect(res.body.cliente).toMatchObject({ id_cliente: 1 });
  });
  it.each(['ADMIN', 'JEFE_TECNICO', 'TECNICO'])('%s consulta OT propia y nunca otra empresa', async rol => {
    await get(1, rol).expect(200);
    await get(3, rol).expect(404);
    await get(999, rol).expect(404);
  });
  it.each(['ADMIN', 'JEFE_TECNICO'])('%s consulta y cambia OT de otro técnico de su empresa', async rol => {
    await get(2, rol).expect(200);
    await get(4, rol).expect(200);
    await estado(2, rol).expect(200);
    await estado(3, rol).expect(404);
  });
  it.each([2, 4])('TECNICO no hidrata ni lee la OT ajena/sin asignar %s', async id => {
    const res = await get(id).expect(403);
    expect(res.body.message).toBe('No tiene permiso para ver esta OT.');
    expect(res.body.cliente).toBeUndefined();
    expect(prisma.orden_trabajo.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.orden_trabajo.findFirst).toHaveBeenCalledWith({ where: { id_ot: id, id_empresa: 1 }, select: { id_tecnico: true } });
  });
  it.each(['ADMIN', 'JEFE_TECNICO'])('%s no puede subir ni cerrar aunque sea el usuario asignado', async rol => {
    await foto(1, rol).expect(403); await cerrar(1, rol).expect(403);
    expect(prisma.$transaction).not.toHaveBeenCalled(); expect(sdk.uploader.upload_stream).not.toHaveBeenCalled();
  });
  it('no modifica, sube ni cierra una OT ajena; otra empresa/inexistente conserva 404', async () => {
    for (const [id, status] of [[2, 403], [3, 404], [999, 404]]) {
      await estado(id).expect(status); await foto(id).expect(status); await cerrar(id).expect(status);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled(); expect(sdk.uploader.upload_stream).not.toHaveBeenCalled();
  });
  it('subida sin Cloudinary responde 503 sin persistir ni invocar el SDK', async () => {
    const res = await foto(1).expect(503);
    expect(res.body.message).toContain('Cloudinary no está configurado');
    expect(prisma.evidencia_foto.createMany).not.toHaveBeenCalled();
    expect(sdk.uploader.upload_stream).not.toHaveBeenCalled();
  });
  it('sube por el servicio real y permite persistir su respuesta en el cierre', async () => {
    const subida = await request(appConCloud.getHttpServer()).post('/api/ordenes/1/foto')
      .auth(token(), { type: 'bearer' }).attach('file', Buffer.from('foto'), 'foto.jpg').expect(201);
    expect(subida.body).toEqual({ url_cloudinary: imagenRemota.secure_url, formato: 'jpg', tamano_kb: 2 });
    expect(sdk.uploader.upload_stream).toHaveBeenCalledWith(expect.objectContaining({ folder: 'fsm_evidencias', resource_type: 'image' }), expect.any(Function));
    const dto = cierre(); dto.fotos = [subida.body];
    await cerrar(1, 'TECNICO', dto).expect(201);
    expect(prisma.evidencia_foto.createMany).toHaveBeenCalledWith({ data: [{ id_ot: 1, ...subida.body }] });
  });
  it('un error del SDK responde 503 sin filtrar detalles del proveedor', async () => {
    sdk.uploader.upload_stream.mockImplementationOnce(() => { throw new Error('detalle interno secreto'); });
    const res = await request(appConCloud.getHttpServer()).post('/api/ordenes/1/foto')
      .auth(token(), { type: 'bearer' }).attach('file', Buffer.from('foto'), 'foto.jpg').expect(503);
    expect(JSON.stringify(res.body)).not.toContain('detalle interno secreto');
  });
  it('subida sin archivo responde 400', async () => {
    await request(app.getHttpServer()).post('/api/ordenes/1/foto').auth(token(), { type: 'bearer' }).expect(400);
  });
  it.each(['data:image/jpeg;base64,YWJj', 'javascript:alert(1)', 'ftp://example.com/foto.jpg', '//example.com/foto.jpg', 'https://', ''])
    ('el DTO directo rechaza %s antes de persistir evidencia', async url => {
      const dto = cierre(); dto.fotos[0].url_cloudinary = url;
      await cerrar(1, 'TECNICO', dto).expect(400);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  it.each(['falla_reportada', 'solucion_aplicada', 'resultado_reparacion'])
    ('una reparacion sin %s no se puede cerrar', async campo => {
      // Por la API real, con el pipe de validacion puesto: es la unica forma
      // de comprobar que la regla llega hasta el borde y no se queda en una
      // prueba de unidad del servicio.
      const dto = cierre();
      // El cast es solo para borrar la clave: `dto` conserva su tipo, que es
      // lo que `cerrar` espera.
      delete (dto as unknown as Record<string, unknown>)[campo];
      await cerrar(1, 'TECNICO', dto).expect(400);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

  it.each(['http', 'https'])('cierre con %s persiste evidencia, material, historial y auditoría (sin llamada)', async protocolo => {
    const dto = cierre(); dto.fotos[0].url_cloudinary = protocolo + '://example.com/foto.jpg';
    const res = await cerrar(1, 'TECNICO', dto).expect(201);
    // MOD RF-04: el cierre del tecnico espera la aprobacion del jefe tecnico.
    expect(res.body.estado).toBe('PENDIENTE_APROBACION');
    expect(prisma.evidencia_foto.createMany).toHaveBeenCalledWith({ data: [{ id_ot: 1, ...dto.fotos[0] }] });
    // ACUERDO G1-G3 (Opcion A): al cerrar, G3 DECLARA el material usado y avisa
    // a G1; el descuento lo confirma G1 desde su inventario. Antes este test
    // afirmaba lo contrario (RNF-14 / PR #37), que era el contrato anterior.
    expect(prisma.uso_material_ot.createMany).toHaveBeenCalledWith({
      data: [{ id_ot: 1, id_tipo_equipo: 1, cantidad: 2 }],
    });
    expect(notificarG1).toHaveBeenCalled();
    // Lo que NO debe pasar. Va explicito para que reintroducir el descuento en
    // G3 rompa la prueba en vez de duplicar el movimiento en el lado de G1.
    expect(prisma.stock_consumible.update).not.toHaveBeenCalled();
    expect(prisma.movimiento_inventario.create).not.toHaveBeenCalled();
    // CU-31: la llamada de cortesia la registra SIEMPRE el jefe tecnico, con la
    // OT ya completada. El body de `cierre()` trae `resultado_llamada` a
    // proposito: un frontend viejo puede seguir mandandolo y se ignora.
    expect(prisma.llamada_cortes.create).not.toHaveBeenCalled();
    expect(prisma.historial_ot.create).toHaveBeenCalled();
    expect(prisma.log_auditoria.create).toHaveBeenCalled();
  });
  describe('CU-33: empresa activa del ADMIN', () => {
    const verOT = (id: number, rol: string, empresa?: string) => {
      const req = request(app.getHttpServer()).get(`/api/ordenes/${id}`).auth(token(rol), { type: 'bearer' });
      return empresa === undefined ? req : req.set('X-Empresa-Activa', empresa);
    };
    it('el ADMIN que elige la otra empresa ve sus OT', async () => {
      await verOT(3, 'ADMIN').expect(404);
      await verOT(3, 'ADMIN', '2').expect(200);
    });
    it('al JEFE_TECNICO el header no le abre la otra empresa', async () => {
      await verOT(3, 'JEFE_TECNICO', '2').expect(404);
    });
    it('una empresa que no existe es 400', async () => {
      await verOT(1, 'ADMIN', '99').expect(400);
    });
  });
  describe('MOD RF-04: aprobacion del cierre', () => {
    const aprobar = (id: number, rol: string, body: object = {}) => request(app.getHttpServer())
      .patch(`/api/ordenes/${id}/aprobar-cierre`).auth(token(rol), { type: 'bearer' }).send(body);
    const rechazar = (id: number, rol: string, body: object = { motivo: 'Falta foto de la roseta' }) =>
      request(app.getHttpServer())
        .patch(`/api/ordenes/${id}/rechazar-cierre`).auth(token(rol), { type: 'bearer' }).send(body);

    it('el tecnico no aprueba ni rechaza cierres', async () => {
      ordenes[0].estado = 'PENDIENTE_APROBACION';
      await aprobar(1, 'TECNICO').expect(403);
      await rechazar(1, 'TECNICO').expect(403);
      expect(ordenes[0].estado).toBe('PENDIENTE_APROBACION');
    });
    it.each(['ADMIN', 'JEFE_TECNICO'])('%s aprueba y la OT queda COMPLETADA', async (rol) => {
      ordenes[0].estado = 'PENDIENTE_APROBACION';
      await aprobar(1, rol).expect(200);
      expect(ordenes[0].estado).toBe('COMPLETADA');
    });
    it('rechazar sin motivo es 400 y no toca la OT', async () => {
      ordenes[0].estado = 'PENDIENTE_APROBACION';
      await rechazar(1, 'JEFE_TECNICO', {}).expect(400);
      expect(ordenes[0].estado).toBe('PENDIENTE_APROBACION');
    });
    it('el rechazo devuelve la OT al tecnico EN_CURSO', async () => {
      ordenes[0].estado = 'PENDIENTE_APROBACION';
      await rechazar(1, 'JEFE_TECNICO').expect(200);
      expect(ordenes[0].estado).toBe('EN_CURSO');
    });
    it('no se aprueba el cierre de una OT de otra empresa', async () => {
      ordenes[2].estado = 'PENDIENTE_APROBACION';
      await aprobar(3, 'JEFE_TECNICO').expect(404);
      expect(ordenes[2].estado).toBe('PENDIENTE_APROBACION');
    });
  });
  describe('Reagendar OT (SC-228)', () => {
    const futura = () => new Date(Date.now() + 2 * 86_400_000).toISOString();
    const valido = () => ({ fecha_programada: futura(), motivo: 'CLIENTE_NO_PUEDE', comentario: 'Llamó' });
    const reagendar = (id: number, rol: string, body: object) => request(app.getHttpServer())
      .patch('/api/ordenes/' + id + '/reagendar').auth(token(rol), { type: 'bearer' }).send(body);

    it('el tecnico no reagenda', async () => {
      await reagendar(4, 'TECNICO', valido()).expect(403);
    });
    it.each(['ADMIN', 'JEFE_TECNICO'])('%s reagenda una OT PENDIENTE de su empresa', async (rol) => {
      const res = await reagendar(4, rol, valido()).expect(200);
      expect(res.body.avisos_anulados).toBe(0);
    });
    it('una OT de otra empresa es 404', async () => {
      ordenes[2].estado = 'ASIGNADA';
      await reagendar(3, 'JEFE_TECNICO', valido()).expect(404);
    });
    it('un motivo fuera del catalogo es 400', async () => {
      await reagendar(4, 'JEFE_TECNICO', { ...valido(), motivo: 'LLUVIA' }).expect(400);
    });
    it('una fecha que no es fecha es 400', async () => {
      await reagendar(4, 'JEFE_TECNICO', { ...valido(), fecha_programada: 'mañana' }).expect(400);
    });
    it('un comentario de mas de 500 caracteres es 400', async () => {
      await reagendar(4, 'JEFE_TECNICO', { ...valido(), comentario: 'x'.repeat(501) }).expect(400);
    });
  });
  describe('Historial del cliente para el tecnico (SC-260)', () => {
    const pedir = (ruta: string, rol: string) => request(app.getHttpServer())
      .get('/api/ordenes/' + ruta).auth(token(rol), { type: 'bearer' });

    it('el tecnico ya no usa historial-fallas, que trae la OT completa', async () => {
      await pedir('historial-fallas/1', 'TECNICO').expect(403);
    });
    it('el jefe tecnico no usa la ruta del tecnico: ya tiene la ficha del cliente', async () => {
      await pedir('historial-cliente/1', 'JEFE_TECNICO').expect(403);
    });
    it('sin una OT suya en curso con el cliente, 403', async () => {
      prisma.orden_trabajo.count.mockResolvedValueOnce(0);
      const res = await pedir('historial-cliente/1', 'TECNICO').expect(403);
      expect(res.body.message).toBe('Solo puede ver el historial de clientes con una OT suya en curso');
    });
    it('con una OT suya en curso, lista las ordenes anteriores', async () => {
      const res = await pedir('historial-cliente/1', 'TECNICO').expect(200);
      expect(res.body).toEqual([]);
    });
    it('un id de cliente que no es numero es 400', async () => {
      await pedir('historial-cliente/abc', 'TECNICO').expect(400);
    });
  });
  describe('Consumo mensual de materiales (SC-240)', () => {
    const consumo = (rol: string, mes?: string) => request(app.getHttpServer())
      .get('/api/reportes/materiales/mensual' + (mes ? '?mes=' + mes : '')).auth(token(rol), { type: 'bearer' });

    it('el tecnico no lo ve', async () => {
      await consumo('TECNICO', '2026-12').expect(403);
    });
    it.each(['ADMIN', 'JEFE_TECNICO'])('%s lo ve', async (rol) => {
      const res = await consumo(rol, '2026-12').expect(200);
      expect(res.body).toMatchObject({ mes: '2026-12', total_ot: 0, materiales: [], equipos: [] });
    });
    it('un mes mal escrito es 400', async () => {
      await consumo('JEFE_TECNICO', '2026-13').expect(400);
    });
  });
  it('técnico inicia su OT y se rechazan transiciones inválidas', async () => {
    ordenes[0].estado = 'ASIGNADA';
    await estado(1, 'TECNICO', 'EN_CURSO').expect(200);
    expect(ordenes[0].estado).toBe('EN_CURSO');
    await estado(1, 'TECNICO', 'ASIGNADA').expect(400);
  });
  it('no cierra una OT fuera de EN_CURSO', async () => {
    ordenes[0].estado = 'ASIGNADA'; await cerrar(1).expect(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('devuelve las 20 transiciones más recientes', async () => {
    const res = await get(1).expect(200);
    expect(res.body.historial.map((h: { id_historial: number }) => h.id_historial)).toEqual(
      Array.from({ length: 20 }, (_, i) => 25 - i));
    expect(prisma.orden_trabajo.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      include: expect.objectContaining({ historial: { orderBy: { fecha_hora: 'desc' }, take: 20 } }),
    }));
  });
  it('clientes limita a 100 por página y conserva empresa y metadatos', async () => {
    const res = await request(app.getHttpServer()).get('/api/clientes?limit=100000').auth(token('ADMIN'), { type: 'bearer' }).expect(200);
    expect(res.body).toMatchObject({ total: 125, page: 1, limit: 100 }); expect(res.body.data).toHaveLength(100);
    const segunda = await request(app.getHttpServer()).get('/api/clientes?limit=100&page=2').auth(token('JEFE_TECNICO'), { type: 'bearer' }).expect(200);
    expect(segunda.body.data).toHaveLength(25);
    expect(segunda.body.data.every((c: { id_empresa: number }) => c.id_empresa === 1)).toBe(true);
  });
  it('el listado de OT normaliza infinitos antes de construir el SQL parametrizado', async () => {
    const res = await request(app.getHttpServer()).get('/api/ordenes?page=Infinity&limit=Infinity')
      .auth(token(), { type: 'bearer' }).expect(200);
    expect(res.body).toEqual({ data: [], total: 0, page: 1, limit: 20 });
    const sql = prisma.$queryRaw.mock.calls[1][0];
    expect(sql.values.slice(-2)).toEqual([20, 0]);
    expect(sql.sql).toContain('id_empresa =');
    expect(sql.sql).toContain('id_tecnico =');
  });
  it.each(['Infinity', '-Infinity', 'NaN', 'abc', '1e300'])('clientes normaliza page=%s sin enviarlo a Prisma', async valor => {
    const res = await request(app.getHttpServer()).get('/api/clientes?page=' + valor).auth(token('ADMIN'), { type: 'bearer' }).expect(200);
    expect(res.body).toMatchObject({ page: 1, limit: 20 }); expect(res.body.data).toHaveLength(20);
  });
});
