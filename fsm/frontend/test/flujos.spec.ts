import { readFileSync } from 'node:fs';
import { test, expect, type Page, type Route } from '@playwright/test';
import { urlMiniaturaEvidencia } from '../src/lib/utils/cloudinary';
import { urlSegura } from '../src/lib/utils/url';
import { armarBloqueHorario } from '../src/lib/utils/bloque-horario';

const imagen = readFileSync(new URL('../static/logo_finet.png', import.meta.url));
const archivo = { name: 'evidencia.png', mimeType: 'image/png', buffer: imagen };
const remota = 'https://res.cloudinary.com/demo/image/upload/v1/evidencia.png';
const cliente = { id_cliente: 1, rut: '12345678-5', nombre_completo: 'Cliente de prueba', estado: 'ACTIVO', es_conflictivo: false,
  telefono: '912345678', email: 'prueba@example.com', fecha_creacion: '2026-01-01T12:00:00Z', direccion_principal: { direccion_completa: 'Calle de prueba 100', comuna: 'El Quisco' } };
const ot = { id_ot: 1, id_tecnico: 7, id_empresa: 1, id_cliente: 1, tipo_ot: 'INSTALACION', estado: 'EN_CURSO', prioridad: 'ALTA',
  fecha_creacion: '2026-01-01T12:00:00Z', cliente, tecnico: { nombre_completo: 'Técnico de prueba' }, historial: [] };

async function preparar(page: Page) {
  page.on('pageerror', error => console.error('Error de navegador:', error.message));
  const registro = { cierres: [] as unknown[], estados: [] as Record<string, unknown>[], clientes: 0, fotos: 0, imagenesRemotas: 0, pendientes: [] as Route[], modo: 'ok', equiposCaidos: false, tokenVencido: false, estadoFalla: false, tecnicos: [] as any[], detenidas: [] as any[], descartadas: [] as number[], reasignaciones: [] as any[], prioridades: [] as any[], alertas: [] as any[], destinatarios: null as any, avisos: [] as any[], reagendamientos: [] as any[], avisosAnulados: 0, configuracion: { umbral: null as number | null, guardados: [] as (number | null)[] }, plantillas: [{ id_plantilla: 5, id_empresa: 1, tipo_evento: 'FALLA', canal: 'SMS', contenido_texto: 'Hola', tiempo_estimado_reparacion: '1 hora', activa: true, es_base: false, editable: true, variables_usadas: [] }] as any[] };
  await page.addInitScript(() => {
    const urls = { creadas: [] as string[], liberadas: [] as string[] };
    Object.assign(window, { urlsDePrueba: urls });
    const crear = URL.createObjectURL.bind(URL), liberar = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = crear(blob); urls.creadas.push(url); return url; };
    URL.revokeObjectURL = url => { urls.liberadas.push(url); liberar(url); };
  });
  await page.route('https://res.cloudinary.com/**', async route => {
    registro.imagenesRemotas++;
    await route.fulfill({ contentType: 'image/png', body: imagen });
  });
  await page.route('http://127.0.0.1:3000/api/**', async route => {
    const req = route.request(), url = new URL(req.url()), ruta = url.pathname;
    const responder = (json: unknown, status = 200) => route.fulfill({ json, status });
    // Cualquier ruta autenticada pasa a responder 401 cuando se simula el
    // vencimiento. El login se deja fuera: su 401 es "clave incorrecta".
    if (registro.tokenVencido && ruta !== '/api/auth/login') {
      return responder({ message: 'Unauthorized', statusCode: 401 }, 401);
    }
    if (ruta === '/api/auth/login') {
      const rol = req.postDataJSON().nombre_usuario.startsWith('tecnico') ? 'TECNICO' : 'ADMIN';
      const payload = { rol, id_empresa: 1, userId: 7, nombre_usuario: 'prueba.usuario', exp: Math.floor(Date.now()/1000) + 3600 };
      const token = ['e30', Buffer.from(JSON.stringify(payload)).toString('base64'), 'prueba'].join('.');
      return responder({ token, rol, id_empresa: 1, cambiar_password: false });
    }
    if (ruta === '/api/clientes' || ruta.startsWith('/api/clientes/')) registro.clientes++;
    if (ruta === '/api/clientes') {
      const pageNumber = Number(url.searchParams.get('page') || 1), limit = Number(url.searchParams.get('limit') || 20);
      const todos = Array.from({ length: 21 }, (_, i) => ({ ...cliente, id_cliente: i + 1, nombre_completo: 'Cliente ' + (i + 1) }));
      return responder({ data: todos.slice((pageNumber-1)*limit,pageNumber*limit), total: 21, page: pageNumber, limit });
    }
    if (ruta.startsWith('/api/clientes/rut/')) return responder({ cliente, historial_ot: [] });
    if (ruta.includes('/historial-fallas/')) return responder({
      historial: [{ ...ot, tipo_ot: 'REPARACION', estado: 'COMPLETADA', fotos: [{ url_cloudinary: remota, formato: 'png' }], materiales: [], resuelto_remotamente: false }],
      categoria_frecuente: null, estadisticas: { total_reparaciones: 1, reparaciones_completadas: 1, tiempo_promedio_dias: 1, potencia_promedio_dbm: -21 },
    });
    if (ruta === '/api/ordenes/acciones-equipo') {
      // Se sirven los literales tal cual los manda el backend, con tildes: si
      // la Vista los deformara al mostrarlos, G1 rechazaria el cierre.
      if (registro.equiposCaidos) return responder({ message: 'no disponible' }, 503);
      return responder({
        acciones: [
          { accion: 'INSTALADO_EN_CLIENTE', es_retiro: false, estado_g1: 'Instalado en cliente' },
          { accion: 'RETIRADO_A_BODEGA', es_retiro: true, estado_g1: 'En bodega' },
          { accion: 'RETIRADO_PARA_DIAGNOSTICO', es_retiro: true, estado_g1: 'En revisión' },
          { accion: 'BAJA_EN_TERRENO', es_retiro: true, estado_g1: 'Dado de baja' },
        ],
        diagnosticos: ['No enciende', 'Sin señal óptica', 'Daño físico visible', 'Causa desconocida', 'Otro'],
        diagnostico_por_defecto: 'Causa desconocida',
      });
    }
    // Con al menos un material la vista dibuja los contadores - / +, que es
    // lo que mide la prueba de tamano tactil.
    if (ruta === '/api/ordenes/materiales') return responder([
      { id_tipo_equipo: 3, nombre: 'Conector SC/APC', categoria: 'Fibra', requiere_serie_individual: false, stock: { cantidad_disponible: 12 } },
    ]);
    if (ruta === '/api/ordenes/categorias-falla' || ruta === '/api/auth/usuarios') return responder([]);
    if (ruta === '/api/ordenes/tecnicos') return responder(registro.tecnicos);
    // --- RF-45: panel de OT detenidas ---
    // --- RF-46: umbral de desconexion configurable ---
    if (ruta === '/api/configuracion') {
      if (req.method() === 'PATCH') {
        const v = req.postDataJSON().umbral_desconexion_min;
        registro.configuracion.guardados.push(v);
        registro.configuracion.umbral = v;
      }
      const u = registro.configuracion.umbral;
      return responder({
        id_empresa: 1, nombre: 'FiNet', umbral_desconexion_min: u,
        umbral_vigente: u ?? 30, umbral_por_defecto: 30, umbral_min: 10, umbral_max: 120,
      });
    }
    if (ruta === '/api/notificaciones/opciones') return responder({
      canales: ['SMS'], tipos_evento: ['FALLA'], variables: ['zona'],
      horas_ot_inactiva: 24, envio_real_disponible: false,
    });
    if (ruta === '/api/notificaciones/plantillas') return responder(registro.plantillas);
    // --- RF-42: aviso a clientes afectados ---
    if (ruta === '/api/monitoreo/alertas/resumen') return responder({ total_abiertas: registro.alertas.length, por_tipo: {} });
    if (ruta === '/api/monitoreo/alertas/facetas') return responder({ zonas: [], cajas: [] });
    if (ruta === '/api/monitoreo/alertas') return responder(registro.alertas);
    if (/alertas\/\d+\/destinatarios$/.test(ruta)) return responder(registro.destinatarios);
    if (/alertas\/\d+\/notificar$/.test(ruta)) {
      const cuerpo = req.postDataJSON();
      registro.avisos.push({ id_alerta: Number(ruta.split('/').at(-2)), ...cuerpo });
      const ds = registro.destinatarios?.destinatarios ?? [];
      return responder({
        id_alerta: Number(ruta.split('/').at(-2)),
        destinatarios: ds.length,
        enviadas: ds.filter((d: any) => d.contactable && !d.ya_avisado).length,
        sin_contacto: ds.filter((d: any) => !d.contactable).length,
        ya_avisados: ds.filter((d: any) => d.ya_avisado).length,
        canal: 'SMS', simulado: true, tiempo_estimado: cuerpo.tiempo_estimado ?? null,
      });
    }
    if (ruta === '/api/notificaciones/ot-detenidas') return responder(registro.detenidas);
    if (/\/notificaciones\/ot-detenidas\/\d+\/descartar$/.test(ruta)) {
      const id = Number(ruta.split('/').at(-2));
      registro.descartadas.push(id);
      registro.detenidas = registro.detenidas.filter((o) => o.id_ot !== id);
      return responder({ id_ot: id, descartada_en: new Date().toISOString(), reaparece_en: new Date().toISOString(), horas_silencio: 48 });
    }
    if (/\/ordenes\/\d+\/reasignar$/.test(ruta)) {
      registro.reasignaciones.push({ id_ot: Number(ruta.split('/').at(-2)), ...req.postDataJSON() });
      registro.detenidas = [];
      return responder(ot);
    }
    if (/\/ordenes\/\d+\/reagendar$/.test(ruta)) {
      const cuerpo = req.postDataJSON();
      registro.reagendamientos.push(cuerpo);
      return responder({ ...ot, estado: 'ASIGNADA', fecha_programada: cuerpo.fecha_programada, avisos_anulados: registro.avisosAnulados });
    }
    if (/\/ordenes\/\d+\/prioridad$/.test(ruta)) {
      const id = Number(ruta.split('/').at(-2));
      registro.prioridades.push({ id_ot: id, ...req.postDataJSON() });
      registro.detenidas = registro.detenidas.map((o) => (o.id_ot === id ? { ...o, prioridad: 'CRITICA' } : o));
      return responder(ot);
    }
    if (ruta === '/api/ordenes') return responder({ data: [ot], page: 1, limit: 20, total: 1 });
    if (/\/ordenes\/\d+\/foto$/.test(ruta)) {
      registro.fotos++;
      if (registro.modo === 'pendiente') { registro.pendientes.push(route); return; }
      if (registro.modo === 'error') return responder({ message: 'Cloudinary no está configurado. No se puede subir evidencia.' }, 503);
      return responder({ url_cloudinary: remota, formato: 'png', tamano_kb: 1 }, 201);
    }
    if (/\/ordenes\/\d+\/cerrar$/.test(ruta)) { registro.cierres.push(req.postDataJSON()); return responder({ ...ot, estado: 'COMPLETADA' },201); }
    if (/\/ordenes\/\d+\/estado$/.test(ruta)) {
      registro.estados.push(req.postDataJSON());
      if (registro.estadoFalla) return responder({ message: 'Sin conexión con el servidor' }, 503);
      return responder({ ...ot, estado: req.postDataJSON().estado });
    }
    if (/\/ordenes\/\d+$/.test(ruta)) return responder({ ...ot, id_ot: Number(ruta.split('/').pop()) });
    // Dashboard no participa en estas pruebas. No se hace ninguna petición real al backend.
    return responder({ message: 'Sin datos de prueba para esta vista' }, 400);
  });
  return registro;
}
async function login(page: Page, rol = 'tecnico', identificador = rol + '.prueba') {
  await page.goto('/login');
  // El HTML llega antes de que Svelte hidrate el formulario. Esperar una
  // interacción real evita que el navegador haga un submit nativo prematuro.
  await expect(async () => {
    await page.getByRole('button', { name: 'Mostrar contraseña' }).click();
    await expect(page.getByRole('button', { name: 'Ocultar contraseña' })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 10000 });
  await page.getByLabel('Correo o usuario', { exact: true }).fill(identificador);
  await page.getByLabel('Contraseña', { exact: true }).fill('PruebaLocal123!');
  await page.getByRole('button', { name: 'Ingresar al Sistema' }).click();
  await expect(page).toHaveURL(rol === 'tecnico' ? /\/terreno$/ : /\/dashboard$/);
}
async function urls(page: Page) {
  return page.evaluate(() => (window as unknown as { urlsDePrueba: { creadas: string[]; liberadas: string[] } }).urlsDePrueba);
}

test('miniaturas conservan URLs históricas o no transformables', () => {
  expect(urlMiniaturaEvidencia(remota)).toContain('/image/upload/f_auto,q_auto,w_128,h_128,c_fill/v1/');
  for (const original of ['data:image/png;base64,YWJj', 'https://example.com/image/upload/foto.jpg', 'https://res.cloudinary.com/demo/image/upload/s--firma--/v1/foto.jpg', '/foto.jpg']) {
    expect(urlMiniaturaEvidencia(original)).toBe(original);
  }
});
test('urlSegura solo deja enlazar URLs https', () => {
  expect(urlSegura(remota)).toBe(remota);
  // Las variantes con mayusculas, espacios o tabuladores son las que se usan
  // para saltarse un filtro que compara el texto en vez de parsear la URL.
  for (const insegura of [
    'javascript:alert(document.domain)', 'JavaScript:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)',
    'data:image/png;base64,YWJj', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)',
    'http://res.cloudinary.com/demo/image/upload/v1/evidencia.png', '/foto.jpg', '', null, undefined,
  ]) {
    expect(urlSegura(insegura), JSON.stringify(insegura)).toBeNull();
  }
});
test('la galería de la OT solo enlaza evidencias https y muestra igual las demás', async ({ page }) => {
  // Svelte no revisa el esquema de un href: un javascript: guardado en la base
  // se ejecutaria al hacer clic en la foto. La base es compartida y ya guarda
  // filas que el DTO de hoy rechazaria, asi que la Vista no puede confiar en ella.
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/ordenes/1', route => route.fulfill({ json: { ...ot, fotos: [
    { id_foto: 1, url_cloudinary: remota, formato: 'png' },
    { id_foto: 2, url_cloudinary: 'javascript:alert(document.domain)', formato: 'png' },
    { id_foto: 3, url_cloudinary: 'data:image/png;base64,YWJj', formato: 'png' },
  ] } }));
  await login(page, 'admin'); await page.goto('/admin/ot/1');
  const fotos = page.getByAltText(/^Evidencia \d de la OT #1$/);
  await expect(fotos).toHaveCount(3);
  const enlaces = page.getByRole('link').filter({ has: fotos });
  await expect(enlaces).toHaveCount(1);
  await expect(enlaces).toHaveAttribute('href', remota);
});
test('paginación de clientes conserva mensajes y permite ir y volver', async ({ page }, info) => {
  await preparar(page); await login(page, 'admin'); await page.goto('/admin/clientes');
  await expect(page.getByText('Cliente 1', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '← Anterior' })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('clientes-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'Siguiente →' }).click();
  await expect(page.getByText('Cliente 21', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Siguiente →' })).toBeDisabled();
  await page.getByRole('button', { name: '← Anterior' }).click();
  await expect(page.getByText('Cliente 1', { exact: true })).toBeVisible();
});
test('TECNICO no consulta Clientes mediante navegación directa', async ({ page }) => {
  const registro = await preparar(page); await login(page);
  for (const ruta of ['/admin/clientes', '/admin/clientes/12345678-5']) {
    await page.goto(ruta); await expect(page).toHaveURL(/\/terreno$/);
  }
  expect(registro.clientes).toBe(0);
  await page.goto('/admin/ot');
  await expect(page.getByRole('link', { name: 'Clientes', exact: true })).toHaveCount(0);
});
test('historial usa miniaturas diferidas con formato y calidad automáticos', async ({ page }, info) => {
  await preparar(page); await login(page, 'admin'); await page.goto('/admin/clientes/12345678-5');
  await page.getByRole('row').filter({ hasText: 'COMPLETADA' }).click();
  const foto = page.getByAltText('evidencia', { exact: true });
  await expect(foto).toHaveAttribute('src', /f_auto,q_auto,w_128,h_128,c_fill/);
  await expect(foto).toHaveAttribute('loading', 'lazy');
  await foto.scrollIntoViewIfNeeded();
  await expect(foto).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('historial-desktop.png'), fullPage: true });
});
test('eliminar una foto anterior durante otra subida conserva la respuesta correcta', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const registro = await preparar(page); await login(page); await page.goto('/terreno/cerrar/1');
  const input = page.locator('input[type=file]');
  await input.setInputFiles(archivo);
  await expect(page.getByRole('button', { name: 'Siguiente', exact: true })).toBeEnabled();
  registro.modo = 'pendiente'; await input.setInputFiles({ ...archivo, name: 'segunda.png' });
  await expect(page.locator('img[src^="blob:"]')).toHaveCount(2);
  await expect.poll(() => registro.pendientes.length).toBe(1);
  await page.getByRole('button', { name: 'Eliminar evidencia 1' }).click();
  await registro.pendientes[0].fulfill({ json: { url_cloudinary: remota, formato: 'png', tamano_kb: 1 } });
  await expect(page.getByRole('button', { name: 'Siguiente', exact: true })).toBeEnabled();
  const estado = await urls(page);
  await expect(page.locator('img[src^="blob:"]')).toHaveAttribute('src', estado.creadas[1]);
  expect(estado.liberadas).toContain(estado.creadas[0]); expect(registro.imagenesRemotas).toBe(0);
  await page.screenshot({ path: info.outputPath('evidencia-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Volver a terreno' }).click();
  await expect(page).toHaveURL(/\/terreno$/);
  expect((await urls(page)).liberadas).toContain(estado.creadas[1]);
});
test('una subida fallida libera la previsualización y muestra el error', async ({ page }, info) => {
  const registro = await preparar(page); registro.modo = 'error'; await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await expect(page.getByRole('alert')).toContainText('Cloudinary no está configurado');
  await expect(page.locator('img[src^="blob:"]')).toHaveCount(0);
  const estado = await urls(page); expect(estado.liberadas).toContain(estado.creadas[0]);
  await page.screenshot({ path: info.outputPath('subida-error.png'), fullPage: true });
});
test('salir durante una subida cancela el lote y libera sus object URLs', async ({ page }) => {
  const registro = await preparar(page); registro.modo = 'pendiente'; await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles([archivo, { ...archivo, name: 'segunda.png' }]);
  await expect.poll(() => registro.pendientes.length).toBe(1);
  await expect(page.locator('img[src^="blob:"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Volver a terreno' }).click();
  await expect(page).toHaveURL(/\/terreno$/);
  const estado = await urls(page); expect(estado.creadas).toHaveLength(1); expect(estado.liberadas).toContain(estado.creadas[0]);
  await registro.pendientes[0].fulfill({ json: { url_cloudinary: remota, formato: 'png', tamano_kb: 1 } }).catch(() => undefined);
  expect(registro.fotos).toBe(1);
});

test('el cierre envía la URL remota y libera la previsualización al terminar', async ({ page }) => {
  const registro = await preparar(page); await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.locator('input[type=number]').fill('-21');
  await page.getByRole('button', { name: 'Cerrar OT', exact: true }).click();
  await expect(page).toHaveURL(/\/terreno$/);
  expect(registro.cierres).toHaveLength(1);
  expect(registro.cierres[0]).toMatchObject({ fotos: [{ url_cloudinary: remota, formato: 'png', tamano_kb: 1 }] });
  const estado = await urls(page); expect(estado.liberadas).toContain(estado.creadas[0]);
});
test('el retiro de un equipo viaja con su diagnostico y separado de lo instalado', async ({ page }) => {
  // El acuerdo con G1: los equipos van por numero de serie, y el retiro lleva
  // que le pasa al equipo. Se separan instalados de retirados porque G1 les
  // aplica transiciones distintas.
  const registro = await preparar(page); await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();

  await page.getByRole('button', { name: '+ Agregar' }).click();
  // Minusculas y simbolos: el formulario normaliza al formato que exige G1.
  await page.locator('#serie-0').fill('altx retirada/01');
  await expect(page.locator('#serie-0')).toHaveValue('ALTXRETIRADA01');
  await page.locator('#accion-0').selectOption('RETIRADO_PARA_DIAGNOSTICO');
  await page.locator('#diag-0').selectOption('Sin señal óptica');

  await page.getByRole('button', { name: '+ Agregar' }).click();
  await page.locator('#serie-1').fill('ONT-NUEVA-02');
  await page.locator('#accion-1').selectOption('INSTALADO_EN_CLIENTE');
  // La instalacion no pregunta diagnostico: no hay nada que diagnosticar.
  await expect(page.locator('#diag-1')).toHaveCount(0);

  await page.locator('input[type=number]').fill('-21');
  await page.getByRole('button', { name: 'Cerrar OT', exact: true }).click();
  await expect(page).toHaveURL(/\/terreno$/);

  expect(registro.cierres[0]).toMatchObject({
    equipos_retirados: [{
      numero_serie: 'ALTXRETIRADA01',
      accion: 'RETIRADO_PARA_DIAGNOSTICO',
      diagnostico: 'Sin señal óptica',
    }],
    equipos_instalados: [{ numero_serie: 'ONT-NUEVA-02', accion: 'INSTALADO_EN_CLIENTE' }],
  });
});

test('el tecnico deja un comentario al cerrar y viaja recortado', async ({ page }) => {
  // Opcional y en cualquier tipo de OT: la OT de prueba es una instalacion.
  const registro = await preparar(page); await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.locator('input[type=number]').fill('-21');
  await page.getByLabel('Comentarios del cierre (opcional)').fill('  El cliente pidio el router en el living  ');
  await page.getByRole('button', { name: 'Cerrar OT', exact: true }).click();
  await expect(page).toHaveURL(/\/terreno$/);
  expect(registro.cierres[0]).toMatchObject({ comentario_tecnico: 'El cliente pidio el router en el living' });
});

test('SC-260: el comentario del cierre avisa que lo leeran los tecnicos que vuelvan donde el cliente', async ({ page }) => {
  await preparar(page); await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();

  await expect(page.getByLabel('Comentarios del cierre (opcional)')).toHaveAccessibleDescription(
    'Lo leerán el jefe técnico y los técnicos que visiten después a este cliente.',
  );
});

test('sin comentario, el cierre no manda el campo', async ({ page }) => {
  const registro = await preparar(page); await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.locator('input[type=number]').fill('-21');
  await page.getByRole('button', { name: 'Cerrar OT', exact: true }).click();
  await expect(page).toHaveURL(/\/terreno$/);
  expect(registro.cierres[0]).not.toHaveProperty('comentario_tecnico');
});

test('el detalle de la OT muestra lo que el tecnico escribio al cerrar', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/ordenes/1', route => route.fulfill({ json: {
    ...ot, tipo_ot: 'REPARACION', estado: 'COMPLETADA',
    cierre_equipos: {
      comentario: 'Volver a revisar en una semana',
      reparacion: { falla_reportada: 'Conector sucio en la roseta', solucion_aplicada: 'Se limpio y se volvio a medir', resultado: 'PARCIAL' },
      retirados: [{ numero_serie: 'ONT-9', accion: 'RETIRADO_PARA_DIAGNOSTICO', diagnostico: 'Sin señal óptica', observacion_estado_fisico: 'Tapa quebrada' }],
    },
  } }));
  await login(page, 'admin'); await page.goto('/admin/ot/1');

  const tarjeta = page.locator('section', { has: page.getByRole('heading', { name: 'Cierre del técnico' }) });
  await expect(tarjeta.getByText('Volver a revisar en una semana')).toBeVisible();
  await expect(tarjeta.getByText('Conector sucio en la roseta')).toBeVisible();
  await expect(tarjeta.getByText('Se limpio y se volvio a medir')).toBeVisible();
  await expect(tarjeta.getByText('Parcial')).toBeVisible();
  await expect(tarjeta.getByText('ONT-9')).toBeVisible();
  await expect(tarjeta.getByText('Tapa quebrada')).toBeVisible();
});

test('sin nada escrito al cerrar, el detalle no muestra la tarjeta', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/ordenes/1', route => route.fulfill({ json: { ...ot, estado: 'COMPLETADA', cierre_equipos: null } }));
  await login(page, 'admin'); await page.goto('/admin/ot/1');
  await expect(page.getByRole('heading', { name: /Orden de Trabajo/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cierre del técnico' })).toHaveCount(0);
});

test('un retiro sin diagnostico no deja cerrar, y el boton dice que falta', async ({ page }) => {
  // El contrato con G1 acepta el retiro sin diagnostico --asume "Causa
  // desconocida"-- pero el formulario lo exige: el tecnico es el unico que
  // tiene el equipo en la mano. Y el boton no puede quedar gris y mudo.
  await preparar(page); await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.locator('input[type=number]').fill('-21');

  await page.getByRole('button', { name: '+ Agregar' }).click();
  await page.locator('#serie-0').fill('ALTX-SIN-DIAG');
  await page.locator('#accion-0').selectOption('BAJA_EN_TERRENO');

  await expect(page.getByRole('button', { name: 'Cerrar OT', exact: true })).toBeDisabled();
  await expect(page.getByText(/Para cerrar falta.*diagnostico del equipo 1/)).toBeVisible();

  await page.locator('#diag-0').selectOption('Daño físico visible');
  await expect(page.getByRole('button', { name: 'Cerrar OT', exact: true })).toBeEnabled();
});

test('si no se pueden leer las opciones de equipo, el cierre sigue disponible', async ({ page }) => {
  // Declarar equipos es secundario frente a cerrar la OT. Antes esta llamada
  // estaba dentro del Promise.all de carga y su fallo tumbaba la pantalla
  // entera: el tecnico quedaba sin poder cerrar nada, parado en el domicilio.
  const registro = await preparar(page); registro.equiposCaidos = true;
  await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();

  await expect(page.getByText(/No se pudieron cargar las opciones de equipos/)).toBeVisible();
  await page.locator('input[type=number]').fill('-21');
  await page.getByRole('button', { name: 'Cerrar OT', exact: true }).click();
  await expect(page).toHaveURL(/\/terreno$/);
  expect(registro.cierres).toHaveLength(1);
});

test('navegar entre dos cierres desmonta el anterior aunque comparta la ruta', async ({ page }) => {
  const registro = await preparar(page); registro.modo = 'pendiente'; await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await expect.poll(() => registro.pendientes.length).toBe(1);
  // Enlace de prueba para ejercer navegación SPA entre dos IDs de la misma ruta.
  await page.evaluate(() => { const a = document.createElement('a'); a.href='/terreno/cerrar/2'; a.textContent='Otra OT de prueba'; document.body.append(a); });
  await page.getByRole('link', { name: 'Otra OT de prueba' }).click();
  await expect(page.getByText('Cerrar OT #2', { exact: true })).toBeVisible();
  await expect(page.locator('img[src^="blob:"]')).toHaveCount(0);
  const estado = await urls(page); expect(estado.creadas).toHaveLength(1); expect(estado.liberadas).toContain(estado.creadas[0]);
  await registro.pendientes[0].fulfill({ json: { url_cloudinary: remota, formato: 'png', tamano_kb: 1 } }).catch(() => undefined);
});

test('un token vencido devuelve al login en vez de dejar la pantalla con un error', async ({ page }) => {
  // El token dura ocho horas: vencerse en media jornada no es raro. Antes cada
  // cliente de API trataba el 401 como un error cualquiera, la pantalla mostraba
  // "Error en la solicitud" y el usuario quedaba mirando una vista vacia sin
  // entender por que. `authStore.checkAuth()` no ayudaba: corre al montar la
  // aplicacion, no despues.
  const registro = await preparar(page);
  await login(page, 'admin');
  await page.goto('/admin/clientes');
  await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible();

  // A partir de aca el Controlador responde 401, como si el token hubiera vencido.
  registro.tokenVencido = true;
  await page.goto('/admin/clientes');

  await expect(page).toHaveURL(/\/login$/);
});

test('sin sesión no se montan las vistas de Clientes antes de redirigir', async ({ page }) => {
  const registro = await preparar(page);
  for (const ruta of ['/admin/clientes', '/admin/clientes/12345678-5']) {
    await page.goto(ruta);
    await expect(page).toHaveURL(/\/login$/);
  }
  expect(registro.clientes).toBe(0);
});

for (const respuestaRecibida of [false, true]) {
  test(`cancelar la segunda foto continúa el lote (${respuestaRecibida ? 'respuesta ya recibida' : 'petición pendiente'})`, async ({ page }) => {
    const registro = await preparar(page);
    await login(page);
    await page.goto('/terreno/cerrar/1');
    if (respuestaRecibida) {
      await page.evaluate(() => {
        const original = window.fetch;
        let subidas = 0;
        window.fetch = async (...args) => {
          const res = await original(...args);
          if (!String(args[0]).endsWith('/foto') || ++subidas !== 2) return res;
          const leerJson = res.json.bind(res);
          res.json = async () => {
            const datos = await leerJson();
            // Retiene el JSON ya leído: abortar ahora no rechaza fetch,
            // aunque la foto todavía aparece en subida en la interfaz.
            await new Promise<void>(resolve => {
              Object.assign(window, { entregarFotoDePrueba: resolve });
            });
            return datos;
          };
          return res;
        };
      });
    } else {
      await page.route('**/api/ordenes/1/foto', async route => {
        if (registro.fotos === 1) registro.modo = 'pendiente';
        await route.fallback();
      });
    }
    await page.locator('input[type=file]').setInputFiles([
      archivo,
      { ...archivo, name: 'segunda.png' },
      { ...archivo, name: 'tercera.png' },
      { ...archivo, name: 'cuarta.png' },
    ]);
    await expect(page.locator('img[src^="blob:"]')).toHaveCount(2);
    if (respuestaRecibida) {
      await expect.poll(() => page.evaluate(() => typeof (window as unknown as { entregarFotoDePrueba?: () => void }).entregarFotoDePrueba)).toBe('function');
    } else {
      await expect.poll(() => registro.pendientes.length).toBe(1);
      registro.modo = 'ok';
    }
    await page.getByRole('button', { name: 'Eliminar evidencia 2' }).click();
    if (respuestaRecibida) {
      await page.evaluate(() => (window as unknown as { entregarFotoDePrueba: () => void }).entregarFotoDePrueba());
    }
    await expect.poll(() => registro.fotos).toBe(4);
    await expect(page.locator('img[src^="blob:"]')).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Siguiente', exact: true })).toBeEnabled();
    await expect(page.getByRole('alert')).toHaveCount(0);
    const estado = await urls(page);
    expect(estado.creadas).toHaveLength(4);
    expect(estado.liberadas).toContain(estado.creadas[1]);
    const visibles = await page.locator('img[src^="blob:"]').evaluateAll(imgs => imgs.map(img => img.getAttribute('src')));
    expect(visibles).toEqual([estado.creadas[0], estado.creadas[2], estado.creadas[3]]);
    await page.getByRole('button', { name: 'Volver a terreno' }).click();
    await expect(page).toHaveURL(/\/terreno$/);
    expect((await urls(page)).liberadas).toEqual(expect.arrayContaining(estado.creadas));
    if (!respuestaRecibida) await registro.pendientes[0].abort().catch(() => undefined);
  });
}

test('cliente ausente pide la observacion en la vista y no en un dialogo del navegador', async ({ page }) => {
  // Antes esto era un window.prompt: el dialogo nativo no dice cuanto texto
  // exige el Controlador, asi que el tecnico escribia de menos, perdia lo
  // escrito y solo veia un error en rojo. Si alguien vuelve a poner un
  // prompt, el manejador de abajo lo delata haciendo fallar la prueba.
  const registro = await preparar(page);
  let hubieraSidoUnDialogoNativo = false;
  page.on('dialog', async (d) => { hubieraSidoUnDialogoNativo = true; await d.dismiss(); });

  await login(page);
  await page.getByRole('button', { name: 'Cliente ausente' }).click();

  const registrar = page.getByRole('button', { name: 'Registrar cliente ausente' });
  await expect(registrar).toBeDisabled();
  await expect(page.getByText('Faltan 10 caracteres')).toBeVisible();

  // Con menos del minimo sigue bloqueado, y dice exactamente cuanto falta.
  await page.locator('#obs-ausente').fill('no estaba');
  await expect(page.getByText('Falta 1 carácter')).toBeVisible();
  await expect(registrar).toBeDisabled();

  await page.locator('#obs-ausente').fill('Se toco el timbre tres veces y no hubo respuesta');
  await expect(registrar).toBeEnabled();
  await registrar.click();

  await expect(page.getByRole('dialog')).toBeHidden();
  expect(registro.estados[0]).toMatchObject({
    estado: 'PENDIENTE_CLIENTE_AUSENTE',
    obs_cliente_ausente: 'Se toco el timbre tres veces y no hubo respuesta',
  });
  expect(hubieraSidoUnDialogoNativo).toBe(false);
});

test('si falla el envio de cliente ausente, la observacion escrita no se pierde', async ({ page }) => {
  // El caso real: el tecnico esta en terreno, con mala senal. Volver a
  // escribir la observacion de cero es justo lo que no puede pasar.
  const registro = await preparar(page);
  registro.estadoFalla = true;
  await login(page);

  await page.getByRole('button', { name: 'Cliente ausente' }).click();
  await page.locator('#obs-ausente').fill('Porton cerrado, nadie responde el citofono');
  await page.getByRole('button', { name: 'Registrar cliente ausente' }).click();

  await expect(page.getByText('Sin conexión con el servidor')).toBeVisible();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('#obs-ausente')).toHaveValue('Porton cerrado, nadie responde el citofono');
});

async function controlesChicos(page: Page) {
  return page.evaluate(() => {
    const fuera: string[] = [];
    for (const e of document.querySelectorAll('button')) {
      const r = e.getBoundingClientRect();
      if (r.width === 0) continue;
      // El area de toque puede venir de un pseudo-elemento que agranda el
      // control sin deformarlo, asi que se mide tambien esa caja.
      const despues = getComputedStyle(e, '::after');
      const extra = despues.content !== 'none' ? Math.abs(parseFloat(despues.top || '0')) * 2 : 0;
      if (r.height + extra < 44) fuera.push((e.textContent || e.getAttribute('aria-label') || '?').trim().slice(0, 24) + ' -> ' + Math.round(r.height + extra) + 'px');
    }
    return fuera;
  });
}

test('los controles de terreno alcanzan el tamano minimo para tocarlos', async ({ page }) => {
  // 44px es el minimo recomendado para un objetivo tactil. Estas pantallas
  // se usan de pie, en la calle y a veces con guantes.
  await preparar(page); await login(page);
  await page.setViewportSize({ width: 390, height: 780 });
  expect(await controlesChicos(page), 'lista del dia').toEqual([]);

  // La hoja de cliente ausente trae sus propios controles.
  await page.getByRole('button', { name: 'Cliente ausente' }).click();
  expect(await controlesChicos(page), 'hoja de cliente ausente').toEqual([]);
  await page.keyboard.press('Escape');

  // Cierre de OT: los contadores de material y el borrar foto eran los mas
  // chicos de todos, con 32 y 24 px.
  await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  expect(await controlesChicos(page), 'cierre paso 1, con evidencia').toEqual([]);
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  expect(await controlesChicos(page), 'cierre paso 2').toEqual([]);
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  expect(await controlesChicos(page), 'cierre paso 3').toEqual([]);
});

test('RF-09: el listado avisa de las OT con mas de 30 dias sin reagendar', async ({ page }) => {
  // Antes la antiguedad se mostraba y nada mas: una OT de 40 dias se veia
  // igual que una de 3, solo con otro numero. El RF pide alertar.
  //
  // El umbral lo decide el Controlador y viaja en `alerta_sin_reagendar`; la
  // Vista no lo recalcula, para que el listado y el dashboard no discrepen.
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/ordenes?*', async (route) =>
    route.fulfill({
      json: {
        data: [
          { ...ot, id_ot: 41, estado: 'PENDIENTE_CLIENTE_AUSENTE', dias_sin_reagendar: 40, alerta_sin_reagendar: true },
          { ...ot, id_ot: 42, estado: 'PENDIENTE_CLIENTE_AUSENTE', dias_sin_reagendar: 3, alerta_sin_reagendar: false },
        ],
        page: 1, limit: 20, total: 2,
      },
    }),
  );

  await login(page, 'admin');
  await page.goto('/admin/ot');

  await expect(page.getByText('mas de 30 dias sin reagendarse')).toBeVisible();
  await expect(page.getByText('40 dias sin reagendar')).toBeVisible();
  // La que no llega al umbral se sigue viendo, pero sin alarma.
  await expect(page.getByText('3 dias sin reagendar')).toBeVisible();

  const avisos = page.locator('span.border-red-200', { hasText: 'sin reagendar' });
  await expect(avisos).toHaveCount(1);
});

test('RF-45: el panel deja reasignar, marcar CRITICA y descartar la alerta', async ({ page }) => {
  // Antes la pantalla solo ofrecia "Abrir". Las dos acciones que el RF nombra
  // no existian, y una alerta ya vista seguia apareciendo igual en cada carga.
  const registro = await preparar(page);
  registro.tecnicos = [
    { id_usuario: 8, nombre_completo: 'Ana Soto' },
    { id_usuario: 9, nombre_completo: 'Luis Vera' },
  ];
  registro.detenidas = [
    { id_ot: 31, tipo_ot: 'REPARACION', estado: 'ASIGNADA', prioridad: 'MEDIA', cliente: 'Cliente A', tecnico: 'Ana Soto', sin_movimiento_desde: new Date().toISOString(), horas_detenida: 30, sin_tecnico: false },
    { id_ot: 32, tipo_ot: 'INSTALACION', estado: 'EN_CURSO', prioridad: 'ALTA', cliente: 'Cliente B', tecnico: null, sin_movimiento_desde: new Date().toISOString(), horas_detenida: 80, sin_tecnico: true },
  ];

  await login(page, 'admin');
  await page.goto('/admin/notificaciones');
  await page.getByRole('tab', { name: /OT detenidas/ }).click();

  // Marcar CRITICA: la accion mas directa del RF.
  await page.getByRole('row', { name: /#31/ }).getByRole('button', { name: 'Marcar CRÍTICA' }).click();
  await expect.poll(() => registro.prioridades).toEqual([{ id_ot: 31, prioridad: 'CRITICA' }]);
  // Ya marcada, el boton no se vuelve a ofrecer para esa fila.
  await expect(page.getByRole('row', { name: /#31/ }).getByRole('button', { name: 'Marcar CRÍTICA' })).toHaveCount(0);

  // Descartar: la fila se va de la lista.
  await page.getByRole('row', { name: /#32/ }).getByRole('button', { name: 'Descartar' }).click();
  await expect.poll(() => registro.descartadas).toEqual([32]);
  await expect(page.getByText('vuelve en 48 horas')).toBeVisible();

  // Reasignar: se pregunta a quien antes de hacerlo.
  await page.getByRole('row', { name: /#31/ }).getByRole('button', { name: 'Reasignar' }).click();
  const dialogo = page.getByRole('dialog');
  await expect(dialogo).toBeVisible();
  await expect(dialogo.getByRole('button', { name: 'Reasignar' })).toBeDisabled();
  await dialogo.getByLabel('Nuevo técnico').selectOption('9');
  await dialogo.getByRole('button', { name: 'Reasignar' }).click();

  await expect.poll(() => registro.reasignaciones).toEqual([{ id_ot: 31, id_tecnico: 9 }]);
});

test('RF-45: sin lista de tecnicos el panel sigue sirviendo, solo sin reasignar', async ({ page }) => {
  // Degradar en vez de romper: las otras dos acciones no dependen de esa lista.
  const registro = await preparar(page);
  registro.tecnicos = [];
  registro.detenidas = [
    { id_ot: 40, tipo_ot: 'REPARACION', estado: 'ASIGNADA', prioridad: 'MEDIA', cliente: 'Cliente C', tecnico: 'Ana Soto', sin_movimiento_desde: new Date().toISOString(), horas_detenida: 26, sin_tecnico: false },
  ];

  await login(page, 'admin');
  await page.goto('/admin/notificaciones');
  await page.getByRole('tab', { name: /OT detenidas/ }).click();

  await expect(page.getByRole('button', { name: 'Reasignar' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Marcar CRÍTICA' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Descartar' })).toBeVisible();
});

test('RF-42: el aviso muestra a quienes alcanza antes de dejar enviarlo', async ({ page }) => {
  // El Controlador estaba completo y faltaba el boton. Y no alcanza con un
  // boton: avisarle a decenas de personas de una vez no se deshace, asi que la
  // lista de destinatarios se mira ANTES, que es para lo que existe ese GET.
  const registro = await preparar(page);
  registro.alertas = [
    { id_alerta: 77, tipo: 'FALLA_CAJA_NAP', clave_caja: 'OLT1|CTO-15', zona: 'ZONA 3',
      creada_en: new Date().toISOString(), resuelta: false, afectados: 3, ot_generada: null },
  ];
  registro.destinatarios = {
    alerta: { id_alerta: 77, tipo: 'FALLA_CAJA_NAP', clave_caja: 'OLT1|CTO-15' },
    es_agregada: true,
    destinatarios: [
      { numero_serie: 'A1', zona: 'ZONA 3', caja: 'CTO-15', id_cliente: 1, nombre: 'Ana Rojas', telefono: '911111111', email: null, contactable: true, ya_avisado: false },
      { numero_serie: 'A2', zona: 'ZONA 3', caja: 'CTO-15', id_cliente: 2, nombre: 'Beto Diaz', telefono: null, email: null, contactable: false, ya_avisado: false },
      { numero_serie: 'A3', zona: 'ZONA 3', caja: 'CTO-15', id_cliente: 3, nombre: 'Cami Luna', telefono: '933333333', email: null, contactable: true, ya_avisado: true },
    ],
  };

  await login(page, 'admin');
  await page.goto('/admin/alertas');
  await page.getByRole('button', { name: 'Avisar a clientes' }).first().click();

  const dialogo = page.getByRole('dialog');
  await expect(dialogo).toBeVisible();

  // Los tres estados se distinguen: a quien se le avisa, quien no tiene
  // contacto y a quien ya se le aviso antes.
  await expect(dialogo.getByText('Ana Rojas')).toBeVisible();
  await expect(dialogo.getByRole('cell', { name: 'sin contacto' })).toBeVisible();
  await expect(dialogo.getByRole('cell', { name: 'ya avisado' })).toBeVisible();

  // Mientras no haya plantilla elegida no se puede mandar nada.
  const enviar = dialogo.getByRole('button', { name: /Avisar a 1 cliente/ });
  await expect(enviar).toBeDisabled();
  expect(registro.avisos).toEqual([]);

  // Se advierte que el envio es simulado.
  await expect(dialogo.getByText(/no le llega nada/)).toBeVisible();

  await dialogo.getByLabel('Plantilla').selectOption('5');
  await dialogo.getByLabel(/Demora estimada/).fill('2 a 4 horas');
  await expect(enviar).toBeEnabled();
  await enviar.click();

  // El tiempo de ESTE incidente viaja y manda sobre el de la plantilla.
  await expect.poll(() => registro.avisos).toEqual([
    { id_alerta: 77, id_plantilla: 5, tiempo_estimado: '2 a 4 horas' },
  ]);

  // Y se dice que paso, no solo "listo".
  await expect(dialogo.getByText('1 aviso registrado')).toBeVisible();
  await expect(dialogo.getByText(/Ya avisados antes/)).toBeVisible();
  await expect(dialogo.getByText(/Sin teléfono ni correo/)).toBeVisible();
});

test('RF-42: sin nadie a quien avisar, el boton lo dice en vez de quedar mudo', async ({ page }) => {
  // Todos los alcanzados ya fueron avisados o no tienen contacto.
  const registro = await preparar(page);
  registro.alertas = [
    { id_alerta: 78, tipo: 'FALLA_CAJA_NAP', clave_caja: 'OLT1|CTO-20', zona: 'ZONA 1',
      creada_en: new Date().toISOString(), resuelta: false, afectados: 1, ot_generada: null },
  ];
  registro.destinatarios = {
    alerta: { id_alerta: 78, tipo: 'FALLA_CAJA_NAP', clave_caja: 'OLT1|CTO-20' },
    es_agregada: true,
    destinatarios: [
      { numero_serie: 'B1', zona: 'ZONA 1', caja: 'CTO-20', id_cliente: 4, nombre: 'Dani Paz', telefono: null, email: null, contactable: false, ya_avisado: false },
    ],
  };

  await login(page, 'admin');
  await page.goto('/admin/alertas');
  await page.getByRole('button', { name: 'Avisar a clientes' }).first().click();

  const dialogo = page.getByRole('dialog');
  await expect(dialogo.getByRole('button', { name: 'No hay a quién avisar' })).toBeDisabled();
  expect(registro.avisos).toEqual([]);
});

test('RF-42: se advierte cuando la alerta no es una falla de caja', async ({ page }) => {
  // POTENCIA_DEGRADANDOSE se agrupa en el panel, asi que el boton aparece,
  // pero son clientes que TODAVIA tienen servicio: el Controlador no la marca
  // como agregada y la Vista lo dice antes de dejar avisar. Avisarle a alguien
  // de una falla que no esta sufriendo es el aviso que no hay como desdecir.
  const registro = await preparar(page);
  registro.alertas = [
    { id_alerta: 79, tipo: 'POTENCIA_DEGRADANDOSE', clave_caja: 'OLT1|CTO-30', zona: 'ZONA 2',
      creada_en: new Date().toISOString(), resuelta: false, afectados: 2, ot_generada: null },
  ];
  registro.destinatarios = {
    alerta: { id_alerta: 79, tipo: 'POTENCIA_DEGRADANDOSE', clave_caja: 'OLT1|CTO-30' },
    es_agregada: false,
    destinatarios: [
      { numero_serie: 'C1', zona: 'ZONA 2', caja: 'CTO-30', id_cliente: 5, nombre: 'Eva Mora', telefono: '955555555', email: null, contactable: true, ya_avisado: false },
    ],
  };

  await login(page, 'admin');
  await page.goto('/admin/alertas');
  await page.getByRole('button', { name: 'Avisar a clientes' }).first().click();

  const dialogo = page.getByRole('dialog');
  await expect(dialogo.getByText(/todavía tengan servicio/)).toBeVisible();

  // Se advierte, pero no se bloquea: la decision sigue siendo del jefe tecnico.
  await dialogo.getByLabel('Plantilla').selectOption('5');
  await dialogo.getByRole('button', { name: /Avisar a 1 cliente/ }).click();

  await expect.poll(() => registro.avisos.map((a) => a.id_alerta)).toEqual([79]);
});

test('RF-46: el administrador puede configurar el umbral, dentro del rango del RF', async ({ page }) => {
  // El motor ya leia este valor y caia al default si estaba en null, pero no
  // habia forma de escribirlo: sin endpoint ni pantalla, el unico camino era
  // SQL directo. O sea que el RF no estaba cumplido.
  const registro = await preparar(page);

  await login(page, 'admin');
  await page.goto('/admin/configuracion');

  // Con null se dice cual rige de verdad, no se deja el campo mudo.
  await expect(page.getByText(/Vacío usa el valor del sistema: 30 minutos/)).toBeVisible();

  const guardar = page.getByRole('button', { name: 'Guardar' });
  // Sin cambios no hay nada que guardar.
  await expect(guardar).toBeDisabled();

  // Fuera del rango que fija el RF: se dice cual es y no se deja guardar.
  await page.getByLabel('Minutos sin señal').fill('9');
  await expect(page.getByText(/entre 10 y 120 minutos/)).toBeVisible();
  await expect(guardar).toBeDisabled();

  await page.getByLabel('Minutos sin señal').fill('121');
  await expect(guardar).toBeDisabled();
  expect(registro.configuracion.guardados).toEqual([]);

  await page.getByLabel('Minutos sin señal').fill('45');
  await expect(guardar).toBeEnabled();
  await guardar.click();

  await expect.poll(() => registro.configuracion.guardados).toEqual([45]);
  await expect(page.getByText(/se levantan a los 45 minutos/)).toBeVisible();
});

test('RF-46: se puede volver al valor del sistema', async ({ page }) => {
  // Vacio significa "usar el del sistema", no cero. Sin ese camino de vuelta,
  // una empresa que configuro un valor no podria deshacerlo desde la pantalla.
  const registro = await preparar(page);
  registro.configuracion.umbral = 45;

  await login(page, 'admin');
  await page.goto('/admin/configuracion');

  await expect(page.getByText(/Hoy se aplican 45 minutos/)).toBeVisible();
  await page.getByRole('button', { name: 'Volver al del sistema' }).click();
  await page.getByRole('button', { name: 'Guardar' }).click();

  await expect.poll(() => registro.configuracion.guardados).toEqual([null]);
});

test('RF-46: la pantalla es solo de ADMIN', async ({ page }) => {
  // Escribir el umbral es de ADMIN, que es lo que dice el RF. Un TECNICO que
  // llega por la URL directa no debe ver el formulario.
  await preparar(page);
  await login(page, 'tecnico');
  await page.goto('/admin/configuracion');

  await expect(page).toHaveURL(/\/(terreno|dashboard)/);
  await expect(page.getByLabel('Minutos sin señal')).toHaveCount(0);
});

test('ninguna navegacion interna apunta fuera de su area', async () => {
  // MOD RF-34 movio las pantallas a /admin y /terreno. Cinco navegaciones se
  // quedaron con la ruta vieja: "Ver ficha", "Ver" de una OT, las que van
  // despues de crear un cliente o una OT, y el rebote por rol de /admin/clientes.
  // Todas llevaban a un 404.
  //
  // Es un fallo silencioso: no hay error en consola ni prueba que lo note,
  // solo un 404 cuando alguien hace clic. Por eso se revisa el codigo entero.
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');

  const archivos: string[] = [];
  const recorrer = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) recorrer(p);
      else if (e.endsWith('.svelte')) archivos.push(p);
    }
  };
  recorrer('src/routes');

  // Las rutas de primer nivel que existen de verdad.
  const areas = ['/admin', '/terreno', '/login', '/cambiar-password'];
  const malas: string[] = [];

  for (const archivo of archivos) {
    const texto = readFileSync(archivo, 'utf-8');
    // Se toma el argumento completo de goto(...) y se revisan TODAS las rutas
    // literales que aparezcan adentro. Mirar solo la que va pegada al parentesis
    // dejaba pasar los ternarios --goto(rol === 'TECNICO' ? '/terreno' : '/dashboard')--,
    // que es como se escribe el rebote por rol en cinco pantallas.
    for (const llamada of texto.matchAll(/goto\(([^)]*)\)/g)) {
      for (const m of llamada[1].matchAll(/[`'"](\/[^`'"$]*)/g)) {
        const destino = m[1];
        if (!areas.some((a) => destino === a || destino.startsWith(a + '/'))) {
          malas.push(`${archivo.replace(/\\/g, '/')} -> goto('${destino}…')`);
        }
      }
    }
    for (const m of texto.matchAll(/href="(\/[^"{}#]*)"/g)) {
      const destino = m[1];
      if (destino.includes('.')) continue;           // /logo_finet.png y similares
      if (!areas.some((a) => destino === a || destino.startsWith(a + '/'))) {
        malas.push(`${archivo.replace(/\\/g, '/')} -> href="${destino}"`);
      }
    }
  }

  expect(malas, 'navegaciones que no caen en un area valida').toEqual([]);
});

// P0-d del acuerdo con G8: la OT de instalacion que pide G8 no tiene cliente.
// La persona a visitar viene en el snapshot de la solicitud, y sin su nombre y
// su telefono el tecnico no sabe a quien visita ni puede llamarlo antes de
// marcar cliente ausente (caso 7 de las pruebas de aceptacion).
const otDeG8 = {
  ...ot, id_ot: 781, id_cliente: null, cliente: null, estado: 'ASIGNADA',
  direccion: { direccion_completa: 'Av. Ejemplo 1234', comuna: 'La Pintana' },
  solicitud_integracion: { nombre_completo: 'Juan Pérez Soto', telefono: '+56912345678' },
};

test('P0-d: en terreno la OT de G8 muestra a quien se visita y deja llamarlo', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/ordenes?*', route =>
    route.fulfill({ json: { data: [otDeG8], page: 1, limit: 20, total: 1 } }));
  await login(page);

  await expect(page.getByText('Juan Pérez Soto')).toBeVisible();
  await expect(page.getByRole('link', { name: /Llamar/ })).toHaveAttribute('href', 'tel:+56912345678');
});

test('P0-d: el detalle de la OT de G8 muestra nombre y telefono de la persona', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/ordenes/781', route => route.fulfill({ json: otDeG8 }));
  await login(page, 'admin'); await page.goto('/admin/ot/781');

  await expect(page.getByText('Juan Pérez Soto')).toBeVisible();
  await expect(page.getByText('Solicitud de instalación (CRM)')).toBeVisible();
  await expect(page.getByRole('link', { name: '+56912345678' })).toHaveAttribute('href', 'tel:+56912345678');
});

test('P0-d: el listado de OT muestra a la persona de la solicitud de G8', async ({ page }) => {
  // Antes la columna Cliente decia "—": la OT no tiene cliente todavia y el
  // listado no miraba la solicitud, aunque el detalle si (OT #5, 09-11-2026).
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/ordenes?*', route =>
    route.fulfill({ json: { data: [otDeG8], page: 1, limit: 20, total: 1 } }));
  await login(page, 'admin'); await page.goto('/admin/ot');

  const fila = page.getByRole('row', { name: /#781/ });
  await expect(fila.getByText('Juan Pérez Soto')).toBeVisible();
  await expect(fila.getByText('Solicitud CRM')).toBeVisible();
});

// CU-33: el ADMIN elige con que empresa trabaja y TODA pantalla lo respeta. La
// empresa viaja en un header que resuelve el backend en un solo lugar, asi que
// basta con que la Vista lo mande en cada peticion.
const empresas = [
  { id_empresa: 1, nombre: 'FiNet', rut_empresa: null },
  { id_empresa: 2, nombre: 'Cable Mágico', rut_empresa: null },
];

test('CU-33: el ADMIN cambia la empresa activa y las pantallas la usan', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/dashboard/empresas', route => route.fulfill({ json: empresas }));
  const cabeceras: (string | undefined)[] = [];
  await page.route('http://127.0.0.1:3000/api/ordenes?*', route => {
    cabeceras.push(route.request().headers()['x-empresa-activa']);
    return route.fulfill({ json: { data: [], page: 1, limit: 20, total: 0 } });
  });
  await login(page, 'admin');

  const selector = page.getByLabel('Empresa activa');
  await expect(selector).toHaveValue('1');
  await selector.selectOption({ label: 'Cable Mágico' });
  await expect(page.getByLabel('Empresa activa')).toHaveValue('2');

  await page.goto('/admin/ot');
  await expect.poll(() => cabeceras.length).toBeGreaterThan(0);
  expect(cabeceras.at(-1)).toBe('2');

  // Volver a la propia empresa deja de mandar el header.
  await page.getByLabel('Empresa activa').selectOption({ label: 'FiNet' });
  await page.goto('/admin/ot');
  await expect.poll(() => cabeceras.length).toBeGreaterThan(1);
  expect(cabeceras.at(-1)).toBeUndefined();
});

test('CU-33: el JEFE_TECNICO no tiene selector de empresa', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/auth/login', route => {
    const payload = { rol: 'JEFE_TECNICO', id_empresa: 1, userId: 3, nombre_usuario: 'jefe.prueba', exp: Math.floor(Date.now() / 1000) + 3600 };
    const token = ['e30', Buffer.from(JSON.stringify(payload)).toString('base64'), 'prueba'].join('.');
    return route.fulfill({ json: { token, rol: 'JEFE_TECNICO', id_empresa: 1, cambiar_password: false } });
  });
  await login(page, 'jefe');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByLabel('Empresa activa')).toHaveCount(0);
});

// MOD RF-04: el cierre del tecnico espera la aprobacion del jefe tecnico.
test('MOD RF-04: el jefe tecnico aprueba un cierre desde el detalle', async ({ page }) => {
  await preparar(page);
  const pedidos: { ruta: string; cuerpo: unknown }[] = [];
  await page.route('http://127.0.0.1:3000/api/ordenes/1', route => route.fulfill({ json: { ...ot, estado: 'PENDIENTE_APROBACION' } }));
  await page.route(/\/api\/ordenes\/1\/(aprobar|rechazar)-cierre$/, route => {
    pedidos.push({ ruta: new URL(route.request().url()).pathname, cuerpo: route.request().postDataJSON() });
    return route.fulfill({ json: { ...ot, estado: 'COMPLETADA' } });
  });
  await login(page, 'admin'); await page.goto('/admin/ot/1');

  await expect(page.getByText('El técnico cerró esta OT y espera tu aprobación')).toBeVisible();
  await page.getByLabel('Observación de la aprobación (opcional)').fill('Fotos y potencia correctas');
  await page.getByRole('button', { name: 'Aprobar cierre' }).click();

  await expect.poll(() => pedidos.length).toBe(1);
  expect(pedidos[0]).toEqual({ ruta: '/api/ordenes/1/aprobar-cierre', cuerpo: { observaciones: 'Fotos y potencia correctas' } });
  await expect(page.getByText('estado final')).toBeVisible();
});

test('MOD RF-04: rechazar un cierre pide el motivo antes de enviarlo', async ({ page }) => {
  await preparar(page);
  const pedidos: { ruta: string; cuerpo: unknown }[] = [];
  await page.route('http://127.0.0.1:3000/api/ordenes/1', route => route.fulfill({ json: { ...ot, estado: 'PENDIENTE_APROBACION' } }));
  await page.route(/\/api\/ordenes\/1\/(aprobar|rechazar)-cierre$/, route => {
    pedidos.push({ ruta: new URL(route.request().url()).pathname, cuerpo: route.request().postDataJSON() });
    return route.fulfill({ json: { ...ot, estado: 'EN_CURSO' } });
  });
  await login(page, 'admin'); await page.goto('/admin/ot/1');

  await page.getByRole('button', { name: 'Rechazar cierre' }).click();
  const dialogo = page.getByRole('dialog');
  await dialogo.getByLabel('Motivo del rechazo').fill('corto');
  await dialogo.getByRole('button', { name: 'Rechazar y devolver al técnico' }).click();
  await expect(dialogo.getByText('al menos 10 caracteres')).toBeVisible();
  expect(pedidos).toEqual([]);

  await dialogo.getByLabel('Motivo del rechazo').fill('Falta la foto de la roseta instalada');
  await dialogo.getByRole('button', { name: 'Rechazar y devolver al técnico' }).click();
  await expect.poll(() => pedidos.length).toBe(1);
  expect(pedidos[0]).toEqual({ ruta: '/api/ordenes/1/rechazar-cierre', cuerpo: { motivo: 'Falta la foto de la roseta instalada' } });
  await expect(dialogo).toHaveCount(0);
});

test('MOD RF-04: el tecnico ve su cierre esperando aprobacion y cuenta como hecho', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/ordenes?*', route =>
    route.fulfill({ json: { data: [{ ...ot, estado: 'PENDIENTE_APROBACION' }], page: 1, limit: 20, total: 1 } }));
  await login(page);

  await expect(page.getByText('Cerrada · espera aprobación')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cerrar OT' })).toHaveCount(0);
});

test('MOD RF-04: el listado de OT filtra por cierres por aprobar desde la URL', async ({ page }) => {
  await preparar(page);
  const estados: (string | null)[] = [];
  await page.route('http://127.0.0.1:3000/api/ordenes?*', route => {
    estados.push(new URL(route.request().url()).searchParams.get('estado'));
    return route.fulfill({ json: { data: [], page: 1, limit: 20, total: 0 } });
  });
  await login(page, 'admin'); await page.goto('/admin/ot?estado=PENDIENTE_APROBACION');

  await expect.poll(() => estados.length).toBeGreaterThan(0);
  expect(estados.at(-1)).toBe('PENDIENTE_APROBACION');
  await expect(page.getByLabel('Estado')).toHaveValue('PENDIENTE_APROBACION');
});

// CU-43: desactivar una cuenta corta el acceso en el acto, asi que se pide
// confirmacion en la vista (no en un dialogo del navegador) y se avisa si el
// tecnico deja OT activas sin hacer.
test('CU-43: el ADMIN desactiva una cuenta, ve sus OT pendientes y la reactiva', async ({ page }) => {
  await preparar(page);
  const usuarios = [
    { id_usuario: 7, id_empresa: 1, nombre_completo: 'Admin de prueba', nombre_usuario: 'admin.prueba', email: null, fecha_creacion: '2026-01-01T12:00:00Z', rol: 'ADMIN', activo: true },
    { id_usuario: 14, id_empresa: 1, nombre_completo: 'Pedro Rojas', nombre_usuario: 'pedro.rojas', email: null, fecha_creacion: '2026-01-01T12:00:00Z', rol: 'TECNICO', activo: true },
  ];
  const cambios: unknown[] = [];
  await page.route('http://127.0.0.1:3000/api/auth/usuarios', route => route.fulfill({ json: usuarios }));
  await page.route(/\/api\/auth\/usuarios\/14\/activo$/, route => {
    const { activo } = route.request().postDataJSON();
    cambios.push(activo);
    usuarios[1].activo = activo;
    return route.fulfill({ json: { id_usuario: 14, activo, ot_activas: activo ? 0 : 2 } });
  });
  await login(page, 'admin'); await page.goto('/admin/usuarios');

  const fila = page.getByRole('row', { name: /Pedro Rojas/ });
  // Nadie se desactiva a si mismo desde aca.
  await expect(page.getByRole('row', { name: /Admin de prueba/ }).getByRole('button', { name: 'Desactivar' })).toHaveCount(0);

  await fila.getByRole('button', { name: 'Desactivar' }).click();
  const dialogo = page.getByRole('dialog');
  await expect(dialogo).toContainText('Pedro Rojas');
  await dialogo.getByRole('button', { name: 'Desactivar cuenta' }).click();

  await expect(page.getByText('Pedro Rojas tiene 2 OT activas')).toBeVisible();
  await expect(fila.getByText('Desactivada', { exact: true })).toBeVisible();
  await fila.getByRole('button', { name: 'Reactivar' }).click();
  await expect(fila.getByText('Activa', { exact: true })).toBeVisible();
  expect(cambios).toEqual([false, true]);
});

// La tabla `usuario` de la base global tiene RUT y email; los otros grupos
// buscan al tecnico por RUT. La zona del formulario nunca se guardaba.
test('crear usuario: acepta tecnico.prueba1 y manda RUT y email, sin zona', async ({ page }) => {
  await preparar(page);
  const creados: Record<string, unknown>[] = [];
  await page.route('http://127.0.0.1:3000/api/auth/usuarios', route => {
    if (route.request().method() === 'POST') {
      creados.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { id_usuario: 20 } });
    }
    return route.fulfill({ json: [] });
  });
  await login(page, 'admin'); await page.goto('/admin/usuarios');

  await page.getByRole('button', { name: 'Nuevo Usuario' }).click();
  // InputField no asocia su label al input: se ubican por name.
  const campo = (name: string) => page.getByRole('dialog').locator(`input[name="${name}"]`);
  await campo('nombre_completo').fill('Tecnico de Prueba Uno');
  await campo('nombre_usuario').fill('tecnico.prueba1');
  await expect(page.getByText('Formato válido')).toBeVisible();
  await campo('password_temporal').fill('Temporal.2026');
  await campo('rut').fill('12.345.678-5');
  await campo('email').fill('tecnico.prueba1@finet.cl');
  await expect(campo('zona')).toHaveCount(0);
  await page.getByRole('button', { name: 'Crear usuario' }).click();

  await expect(page.getByText('Usuario creado correctamente')).toBeVisible();
  expect(creados).toEqual([{
    nombre_completo: 'Tecnico de Prueba Uno', nombre_usuario: 'tecnico.prueba1', password_temporal: 'Temporal.2026',
    rol: 'TECNICO', id_empresa: 1, rut: '12.345.678-5', email: 'tecnico.prueba1@finet.cl',
  }]);
});

// CU-14: historial de microdesconexiones de una ONT.
const historialOnt = (interrupciones: unknown[]) => ({
  numero_serie: 'ZTEG1234', nombre_cliente_ext: 'Ana Soto',
  periodo: { desde: '2026-08-30T15:00:00.000Z', hasta: '2026-09-29T15:00:00.000Z' },
  eventos: [],
  interrupciones,
  indicadores: {
    total: interrupciones.length, cortas: interrupciones.length, largas: 0, minutos_totales: 5 * interrupciones.length,
    dias_con_varias_cortas: interrupciones.length ? [{ dia: '2026-09-20', cortas: 3 }] : [],
    horario_recurrente: interrupciones.length ? [{ hora: 3, dias: 4 }] : [],
  },
});

test('Monitoreo: las posibles bajas no cuentan como fuera de linea y se ocultan del listado por defecto', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/monitoreo/resumen', route => route.fulfill({ json: {
    total_ont: 3, por_estado: { ONLINE: 1, OFFLINE: 1 }, posibles_bajas: 1, potencia_fuera_de_rango: 0, fecha_actualizacion: '2026-11-13T15:00:00Z',
  } }));
  const lectura = (sn: string, estado: string, posible_baja: boolean) => ({
    numero_serie: sn, id_unidad: null, id_cliente: null, zona: 'ZONA 3', olt_externo: '2', nombre_cliente_ext: null,
    estado_conexion: estado, potencia_actual_dbm: estado === 'ONLINE' ? -21 : null, potencia_fuera_de_rango: false,
    medido_en: '2026-11-13T15:00:00Z', posible_baja,
  });
  await page.route('http://127.0.0.1:3000/api/monitoreo/ont?*', route => route.fulfill({ json: [
    lectura('ACTIVA1', 'ONLINE', false), lectura('CAIDA1', 'OFFLINE', false), lectura('BAJA2021', 'OFFLINE', true),
  ] }));
  await page.route('http://127.0.0.1:3000/api/monitoreo/criticos-por-caja*', route => route.fulfill({ json: { cajas: [], totales: { cajas_afectadas: 0, clientes_criticos: 0, criticos_sin_caja: 0 } } }));
  await login(page, 'admin'); await page.goto('/admin/monitoreo');

  await expect(page.getByText('No incluye 1 posibles bajas (caídas hace más de 7 días)')).toBeVisible();

  await page.getByRole('tab', { name: 'Todas las ONT' }).click();
  await expect(page.getByRole('link', { name: 'CAIDA1' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'BAJA2021' })).toHaveCount(0);

  await page.getByLabel('Mostrar posibles bajas y suspendidos (1)').check();
  await expect(page.getByRole('link', { name: 'BAJA2021' })).toBeVisible();
  await expect(page.getByRole('row', { name: /BAJA2021/ })).toContainText('Posible baja');
});

test('CU-15: cada caja dice cuantas ONT conocemos y de cuantos puertos es', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/monitoreo/resumen', route => route.fulfill({ json: {
    total_ont: 2, por_estado: { ONLINE: 2 }, posibles_bajas: 0, potencia_fuera_de_rango: 2, fecha_actualizacion: '2026-11-13T15:00:00Z',
  } }));
  await page.route('http://127.0.0.1:3000/api/monitoreo/ont?*', route => route.fulfill({ json: [] }));
  const caja = (clave: string, nombre: string, extra: Record<string, unknown>) => ({
    clave, nombre, olt_externo: '2', board: 2, puerto_pon: 5, zona: 'ZONA 6', criticos: 2, sin_senal: 0,
    potencia_fuera_de_rango: 2, pct_afectado: 100, onts_criticas: [], ...extra,
  });
  await page.route('http://127.0.0.1:3000/api/monitoreo/criticos-por-caja*', route => route.fulfill({ json: {
    cajas: [
      caja('2/2/5|86', '86', { clientes_en_la_caja: 2, padron_chico: true, capacidad: 16, capacidad_estimada: false }),
      caja('2/1/7|NAP 9', 'NAP 9', { clientes_en_la_caja: 2, padron_chico: true, capacidad: 8, capacidad_estimada: true }),
    ],
    totales: { cajas_afectadas: 2, clientes_criticos: 4, criticos_sin_caja: 0 },
  } }));
  await login(page, 'admin'); await page.goto('/admin/monitoreo');

  await expect(page.getByText('2 de 2 ONT conocidas · caja de 16 puertos')).toBeVisible();
  // Sin entrada en el catalogo de SmartOLT, la capacidad es estimada y lo dice.
  await expect(page.getByText('2 de 2 ONT conocidas · caja de ~8 puertos')).toBeVisible();
  await expect(page.getByText('padrón parcial')).toHaveCount(0);
});

test('Monitoreo: un cliente suspendido por deuda se muestra con su etiqueta y no cuenta como fuera de linea', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/monitoreo/resumen', (route) => route.fulfill({ json: {
    total_ont: 2, por_estado: { ONLINE: 1 }, posibles_bajas: 0, suspendidos: 1, potencia_fuera_de_rango: 0, fecha_actualizacion: '2026-11-13T15:00:00Z',
  } }));
  await page.route('http://127.0.0.1:3000/api/monitoreo/ont?*', (route) => route.fulfill({ json: [
    { numero_serie: 'ACTIVA1', id_unidad: null, id_cliente: 1, zona: 'Z', olt_externo: '2', nombre_cliente_ext: null, estado_conexion: 'ONLINE', potencia_actual_dbm: -21, potencia_fuera_de_rango: false, medido_en: null, posible_baja: false, suspendido: false },
    { numero_serie: 'MOROSO1', id_unidad: null, id_cliente: 9, zona: 'Z', olt_externo: '2', nombre_cliente_ext: null, estado_conexion: 'OFFLINE', potencia_actual_dbm: null, potencia_fuera_de_rango: false, medido_en: null, posible_baja: false, suspendido: true },
  ] }));
  await page.route('http://127.0.0.1:3000/api/monitoreo/criticos-por-caja*', (route) => route.fulfill({ json: { cajas: [], totales: { cajas_afectadas: 0, clientes_criticos: 0, criticos_sin_caja: 0 } } }));
  await login(page, 'admin'); await page.goto('/admin/monitoreo');

  await expect(page.getByText('ni 1 clientes suspendidos por deuda')).toBeVisible();
  await page.getByRole('tab', { name: 'Todas las ONT' }).click();
  // Oculto por defecto, y la casilla dice que tambien muestra a los suspendidos.
  await expect(page.getByRole('link', { name: 'MOROSO1' })).toHaveCount(0);
  await page.getByLabel('Mostrar posibles bajas y suspendidos (1)').check();
  await expect(page.getByRole('row', { name: /MOROSO1/ })).toContainText('Suspendido por deuda');
});

test('CU-14: desde el monitoreo se abre el historial de interrupciones de una ONT', async ({ page }) => {
  await preparar(page);
  const periodos: (string | null)[] = [];
  await page.route('http://127.0.0.1:3000/api/monitoreo/resumen', route => route.fulfill({ json: { total_ont: 1, por_estado: { ONLINE: 1 }, potencia_fuera_de_rango: 0, fecha_actualizacion: '2026-09-29T15:00:00Z' } }));
  await page.route('http://127.0.0.1:3000/api/monitoreo/ont?*', route => route.fulfill({ json: [
    { numero_serie: 'ZTEG1234', id_unidad: null, id_cliente: null, zona: 'Norte', olt_externo: 'OLT-1', nombre_cliente_ext: 'Ana Soto', estado_conexion: 'LOS', potencia_actual_dbm: null, potencia_fuera_de_rango: false, medido_en: '2026-09-29T15:00:00Z' },
  ] }));
  await page.route('http://127.0.0.1:3000/api/monitoreo/criticos-por-caja*', route => route.fulfill({ json: { cajas: [], totales: { cajas_afectadas: 0, clientes_criticos: 0, criticos_sin_caja: 0 } } }));
  await page.route(/\/api\/monitoreo\/ont\/ZTEG1234\/interrupciones/, route => {
    periodos.push(new URL(route.request().url()).searchParams.get('desde'));
    return route.fulfill({ json: historialOnt([
      { desde: '2026-09-20T13:00:00.000Z', hasta: '2026-09-20T13:05:00.000Z', estado: 'LOS', minutos: 5, en_curso: false, empezo_antes: false, indicio: 'Pérdida de señal óptica: conector, cable de acometida o fibra' },
    ]) });
  });
  await login(page, 'admin'); await page.goto('/admin/monitoreo');

  await page.getByRole('tab', { name: 'Todas las ONT' }).click();
  await page.getByRole('link', { name: 'ZTEG1234' }).click();
  await expect(page).toHaveURL(/\/admin\/monitoreo\/ont\/ZTEG1234$/);
  await expect(page.getByRole('heading', { name: /ZTEG1234/ })).toBeVisible();
  await expect(page.getByText('Pérdida de señal óptica')).toBeVisible();
  await expect(page.getByText('Cortes diarios cerca de las 03:00 (4 días)')).toBeVisible();

  await page.getByRole('button', { name: 'Última semana' }).click();
  await expect.poll(() => periodos.length).toBeGreaterThan(1);
  expect(periodos.at(-1)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test('CU-14: sin interrupciones lo dice con el texto del CU', async ({ page }) => {
  await preparar(page);
  await page.route(/\/api\/monitoreo\/ont\/ZTEG1234\/interrupciones/, route => route.fulfill({ json: historialOnt([]) }));
  await login(page, 'admin'); await page.goto('/admin/monitoreo/ont/ZTEG1234');
  await expect(page.getByText('Sin interrupciones registradas en este período.')).toBeVisible();
});

// CU-23: resumen diario de materiales.
test('CU-23: el resumen diario muestra los materiales por tecnico y avisa lo que espera aprobacion', async ({ page }) => {
  await preparar(page);
  const fechas: (string | null)[] = [];
  await page.route('http://127.0.0.1:3000/api/reportes/materiales*', route => {
    fechas.push(new URL(route.request().url()).searchParams.get('fecha'));
    return route.fulfill({ json: {
      fecha: '2026-09-29', total_ot: 2, pendientes_aprobacion: 1,
      materiales: [{ material: 'Conector SC/APC', cantidad: 5, por_tecnico: [{ tecnico: 'Ana Díaz', cantidad: 3 }, { tecnico: 'Pedro Rojas', cantidad: 2 }] }],
    } });
  });
  await login(page, 'admin'); await page.goto('/admin/reportes/materiales');

  await expect(page.getByRole('cell', { name: 'Conector SC/APC' })).toBeVisible();
  await expect(page.getByText('Ana Díaz: 3')).toBeVisible();
  await expect(page.getByText('Incluye 1 cierre que espera aprobación')).toBeVisible();

  await page.getByLabel('Día').fill('2026-09-28');
  await expect.poll(() => fechas.at(-1)).toBe('2026-09-28');
});

// SC-240: consumo mensual de materiales, para planificar la compra.
test('SC-240: el consumo mensual muestra total, promedio por instalacion y promedio de meses anteriores', async ({ page }) => {
  await preparar(page);
  const meses: (string | null)[] = [];
  await page.route('http://127.0.0.1:3000/api/reportes/materiales/mensual*', route => {
    meses.push(new URL(route.request().url()).searchParams.get('mes'));
    return route.fulfill({ json: {
      mes: '2026-12', en_curso: true, total_ot: 3, instalaciones: 2, pendientes_aprobacion: 1, meses_promedio: 1,
      materiales: [{ nombre: 'Cable drop', total_mes: 200, promedio_por_instalacion: 90, promedio_mensual: 60 }],
      equipos: [{ nombre: 'ONT ZTE', total_mes: 3, promedio_por_instalacion: 1, promedio_mensual: null }],
    } });
  });
  await login(page, 'admin'); await page.goto('/admin/reportes');
  await page.getByRole('link', { name: 'Consumo mensual de materiales →' }).click();

  await expect(page.getByRole('row', { name: /Cable drop/ })).toHaveText(/Cable drop\s*200\s*90\s*60/);
  await expect(page.getByRole('row', { name: /ONT ZTE/ })).toHaveText(/ONT ZTE\s*3\s*1\s*—/);
  await expect(page.getByText('Promedio mensual de 1 mes anterior con datos.').first()).toBeVisible();
  await expect(page.getByText('Incluye 1 cierre que espera aprobación')).toBeVisible();
  // El total de un mes a medias no se compara de igual a igual con el promedio.
  await expect(page.getByText('Mes en curso: el total llega hasta hoy.')).toBeVisible();

  await page.getByLabel('Mes').fill('2026-11');
  await expect.poll(() => meses.at(-1)).toBe('2026-11');
});

// CU-34: datos consolidados de las empresas.
test('CU-34: el ADMIN compara las empresas en una sola pantalla', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/dashboard/consolidado', route => route.fulfill({ json: {
    empresas: [
      { id_empresa: 1, nombre: 'FiNet', clientes_activos: 120, ot_activas: 9, ot_por_aprobar: 3, ot_completadas_30_dias: 50 },
      { id_empresa: 2, nombre: 'Cable Mágico', clientes_activos: 40, ot_activas: 4, ot_por_aprobar: 0, ot_completadas_30_dias: 12 },
    ],
    totales: { clientes_activos: 160, ot_activas: 13, ot_por_aprobar: 3, ot_completadas_30_dias: 62 },
  } }));
  await login(page, 'admin');
  await page.getByRole('link', { name: 'Empresas' }).click();

  await expect(page.getByRole('row', { name: /FiNet/ })).toContainText('120');
  await expect(page.getByRole('row', { name: /Cable Mágico/ })).toContainText('40');
  await expect(page.getByRole('row', { name: /Total/ })).toContainText('160');
});

// CU-29, CU-30 y CU-32: panel de tickets del jefe tecnico.
const categoriasTicket = [
  { id_categoria: 1, nombre: 'Sin internet', sla_horas: 4 },
  { id_categoria: 2, nombre: 'Internet lento', sla_horas: 24 },
];
const ticketBase = {
  id_ticket: 7, id_empresa: 1, id_cliente: 10, id_categoria: 1, codigo_seguimiento: 'TK-ABCDEFG', prioridad: 'CRITICA',
  estado: 'ABIERTO', descripcion: 'Sin internet desde ayer', fecha_creacion: '2026-09-29T12:00:00.000Z', fecha_cierre: null,
  origen: 'TELEFONO', resuelto_remotamente: false, id_usuario_asignado: null,
  categoria: categoriasTicket[0], cliente: { id_cliente: 10, rut: '12345678-5', nombre_completo: 'Ana Soto', telefono: '+56911111111' },
  usuario_asignado: null, orden_trabajo: null, sla_horas: 4, vence_en: '2026-09-29T16:00:00.000Z', sla_vencido: false,
  horas_transcurridas: 1, historial: [],
};

async function prepararTickets(page: Page) {
  const registro = { creados: [] as unknown[], acciones: [] as { ruta: string; cuerpo: unknown }[], ticket: { ...ticketBase } as any };
  await page.route('http://127.0.0.1:3000/api/ordenes/categorias-falla', route => route.fulfill({ json: categoriasTicket }));
  await page.route(/\/api\/tickets(\?.*)?$/, route => {
    if (route.request().method() === 'POST') {
      registro.creados.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { ...ticketBase, codigo_seguimiento: 'TK-NUEVO23' } });
    }
    return route.fulfill({ json: { data: [ticketBase, { ...ticketBase, id_ticket: 8, codigo_seguimiento: 'TK-VENCIDO', sla_vencido: true }], total: 2, page: 1, limit: 20 } });
  });
  await page.route(/\/api\/tickets\/7(\/\w+)?$/, route => {
    const ruta = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') {
      const cuerpo = route.request().postData() ? route.request().postDataJSON() : null;
      registro.acciones.push({ ruta, cuerpo });
      // Tomar lo deja a cargo de quien lo toma: el usuario 7 del login de prueba.
      if (ruta.endsWith('/tomar')) Object.assign(registro.ticket, { estado: 'EN_PROGRESO', id_usuario_asignado: 7, usuario_asignado: { id_usuario: 7, nombre_completo: 'Usuario Prueba' } });
      if (ruta.endsWith('/resolver')) registro.ticket.estado = 'RESUELTO';
      if (ruta.endsWith('/reclasificar')) Object.assign(registro.ticket, { id_categoria: 2, categoria: categoriasTicket[1], prioridad: 'MEDIA', sla_horas: 24 });
      if (ruta.endsWith('/escalar')) Object.assign(registro.ticket, { estado: 'DERIVADO_OT', orden_trabajo: { id_ot: 500, estado: 'PENDIENTE' } });
    }
    return route.fulfill({ json: registro.ticket });
  });
  return registro;
}

test('CU-29/30: el panel lista los tickets, marca el SLA vencido y registra uno nuevo', async ({ page }) => {
  await preparar(page);
  const registro = await prepararTickets(page);
  await login(page, 'admin');
  await page.getByRole('link', { name: 'Tickets' }).click();

  await expect(page.getByRole('row', { name: /TK-VENCIDO/ })).toContainText('SLA vencido');
  await expect(page.getByRole('row', { name: /TK-ABCDEFG/ })).not.toContainText('SLA vencido');

  await page.getByRole('button', { name: 'Nuevo ticket' }).click();
  const dialogo = page.getByRole('dialog');
  await dialogo.getByLabel('RUT del cliente').fill('12345678-5');
  await dialogo.getByLabel('Problema').selectOption({ label: 'Sin internet (SLA 4 h)' });
  await dialogo.getByLabel('Canal').selectOption('TELEFONO');
  await dialogo.getByLabel('Descripción').fill('Sin internet desde ayer');
  await dialogo.getByRole('button', { name: 'Crear ticket' }).click();

  await expect(page.getByText('Ticket TK-NUEVO23 creado')).toBeVisible();
  expect(registro.creados).toEqual([{ rut_cliente: '12345678-5', id_categoria: 1, origen: 'TELEFONO', descripcion: 'Sin internet desde ayer' }]);
});

test('CU-29: el ticket nuevo se abre buscando al cliente por nombre', async ({ page }) => {
  await preparar(page);
  const registro = await prepararTickets(page);
  const buscados: (string | null)[] = [];
  await page.route(/\/api\/clientes\?/, route => {
    buscados.push(new URL(route.request().url()).searchParams.get('nombre'));
    return route.fulfill({ json: { total: 3, page: 1, limit: 10, data: [
      { ...cliente, direccion_principal: undefined, direcciones: [{ direccion_completa: 'Calle de prueba 100', comuna: 'El Quisco' }] },
      { ...cliente, id_cliente: 2, rut: null, nombre_completo: 'Cliente sin documento', direccion_principal: undefined, direcciones: [] },
      { ...cliente, id_cliente: 3, rut: '11111111-1', estado: 'SUSPENDIDO', nombre_completo: 'Cliente suspendido', direccion_principal: undefined, direcciones: [] },
    ] } });
  });
  await login(page, 'admin'); await page.goto('/admin/tickets');

  await page.getByRole('button', { name: 'Nuevo ticket' }).click();
  const dialogo = page.getByRole('dialog');
  await dialogo.getByRole('tab', { name: 'Por nombre' }).click();
  await dialogo.getByLabel('Nombre del cliente').fill('prueba');
  // Sin RUT o sin servicio activo no se puede abrir ticket: se listan, pero no se eligen.
  await expect(dialogo.getByRole('button', { name: /Cliente sin documento/ })).toBeDisabled();
  await expect(dialogo.getByRole('button', { name: /Cliente suspendido/ })).toBeDisabled();
  expect(buscados).toEqual(['prueba']);
  await dialogo.getByRole('button', { name: /Cliente de prueba/ }).click();
  await expect(dialogo.getByText('El Quisco')).toBeVisible();

  await dialogo.getByLabel('Problema').selectOption({ label: 'Sin internet (SLA 4 h)' });
  await dialogo.getByRole('button', { name: 'Crear ticket' }).click();

  await expect(page.getByText('Ticket TK-NUEVO23 creado')).toBeVisible();
  expect(registro.creados).toEqual([{ rut_cliente: '12345678-5', id_categoria: 1, origen: 'TELEFONO' }]);
});

// SC-242: tickets abiertos en el dashboard, con enlace al panel filtrado.
const indicadoresDashboard = (tickets_abiertos: { total: number; sla_vencido: number }) => ({
  ot_por_estado: { PENDIENTE: 0, PENDIENTE_CLIENTE_AUSENTE: 0, ASIGNADA: 0, EN_CURSO: 0, PENDIENTE_APROBACION: 0, COMPLETADA: 0, CANCELADA: 0 },
  ot_criticas_activas: 0, ot_rechazadas_hoy: 0, clientes_reparacion_recurrente: 0, tecnicos: [], ultimas_completadas: [],
  total_clientes_activos: 0, resueltas_remotamente_hoy: 0, ot_sin_reagendar_30_dias: 0, ot_completadas_hoy: 0,
  tiempo_promedio_cierre: null, fecha_actualizacion: '2026-12-21T15:00:00Z', tickets_abiertos,
});

test('SC-242: la tarjeta de tickets abiertos dice cuantos tienen el SLA vencido y lleva al panel filtrado', async ({ page }) => {
  await preparar(page);
  await prepararTickets(page);
  const estados: (string | null)[] = [];
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname === '/api/tickets') estados.push(url.searchParams.get('estado'));
  });
  await page.route(/\/api\/dashboard(\?.*)?$/, route => route.fulfill({ json: indicadoresDashboard({ total: 7, sla_vencido: 2 }) }));
  await login(page, 'admin'); await page.goto('/admin/dashboard');

  const tarjeta = page.getByRole('link', { name: /Tickets Abiertos/ });
  await expect(tarjeta).toContainText('7');
  await expect(tarjeta).toContainText('2 con SLA vencido');

  await tarjeta.click();
  await expect(page).toHaveURL(/\/admin\/tickets\?estado=ABIERTO,EN_PROGRESO$/);
  await expect(page.getByLabel('Estado')).toHaveValue('ABIERTO,EN_PROGRESO');
  await expect(page.getByLabel('Estado').locator('option:checked')).toHaveText('Abiertos y en progreso');
  await expect.poll(() => estados.at(-1)).toBe('ABIERTO,EN_PROGRESO');
});

test('SC-242: en un notebook de 1100 px los titulos de la primera fila caben en una linea', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await preparar(page);
  await page.route(/\/api\/dashboard(\?.*)?$/, route => route.fulfill({ json: indicadoresDashboard({ total: 7, sla_vencido: 2 }) }));
  await login(page, 'admin'); await page.goto('/admin/dashboard');

  for (const titulo of ['OT Pendientes', 'Tickets Abiertos']) {
    const caja = await page.getByText(titulo, { exact: true }).boundingBox();
    // text-sm: una linea mide unos 20 px; dos lineas, 40.
    expect(caja!.height, titulo).toBeLessThan(30);
  }
});

test('SC-242: sin tickets vencidos la tarjeta dice que el SLA esta al dia', async ({ page }) => {
  await preparar(page);
  await page.route(/\/api\/dashboard(\?.*)?$/, route => route.fulfill({ json: indicadoresDashboard({ total: 3, sla_vencido: 0 }) }));
  await login(page, 'admin'); await page.goto('/admin/dashboard');

  await expect(page.getByRole('link', { name: /Tickets Abiertos/ })).toContainText('SLA al día');
});

test('SC-242: un estado desconocido en el enlace deja el panel en Todos', async ({ page }) => {
  await preparar(page);
  await prepararTickets(page);
  const estados: (string | null)[] = [];
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname === '/api/tickets') estados.push(url.searchParams.get('estado'));
  });
  await login(page, 'admin'); await page.goto('/admin/tickets?estado=FOO');

  await expect(page.getByRole('cell', { name: 'TK-VENCIDO' })).toBeVisible();
  await expect(page.getByLabel('Estado')).toHaveValue('');
  expect(estados).toEqual([null]);
});

test('CU-30/32: desde el detalle se toma, se reclasifica y se resuelve un ticket', async ({ page }) => {
  await preparar(page);
  const registro = await prepararTickets(page);
  await login(page, 'admin'); await page.goto('/admin/tickets/7');

  await expect(page.getByRole('heading', { name: /TK-ABCDEFG/ })).toBeVisible();
  await page.getByRole('button', { name: 'Tomar para resolver a distancia' }).click();
  await expect(page.getByText('EN_PROGRESO').first()).toBeVisible();

  await page.getByLabel('Nueva categoría').selectOption({ label: 'Internet lento (SLA 24 h)' });
  await page.getByRole('button', { name: 'Reclasificar' }).click();
  await expect(page.getByText('Internet lento').first()).toBeVisible();

  await page.getByLabel('Qué se hizo para resolverlo').fill('Se reinició la ONT a distancia');
  await page.getByRole('button', { name: 'Marcar resuelto' }).click();

  await expect.poll(() => registro.acciones.map((a) => a.ruta)).toEqual([
    '/api/tickets/7/tomar', '/api/tickets/7/reclasificar', '/api/tickets/7/resolver',
  ]);
  expect(registro.acciones[1].cuerpo).toEqual({ id_categoria: 2 });
  expect(registro.acciones[2].cuerpo).toEqual({ observacion: 'Se reinició la ONT a distancia' });
});

test('CU-30: un ticket se deriva a una OT y queda el enlace a la OT', async ({ page }) => {
  await preparar(page);
  const registro = await prepararTickets(page);
  await login(page, 'admin'); await page.goto('/admin/tickets/7');

  await page.getByRole('button', { name: 'Derivar a OT de terreno' }).click();
  const dialogo = page.getByRole('dialog');
  await dialogo.getByLabel('Tipo de OT').selectOption('REPARACION');
  await dialogo.getByLabel('Indicaciones para el técnico').fill('Revisar roseta');
  await dialogo.getByRole('button', { name: 'Crear OT' }).click();

  await expect(page.getByRole('link', { name: 'OT #500' })).toHaveAttribute('href', '/admin/ot/500');
  expect(registro.acciones.at(-1)).toEqual({ ruta: '/api/tickets/7/escalar', cuerpo: { tipo_ot: 'REPARACION', observaciones: 'Revisar roseta' } });
});

// Acuerdo §6.4: la clave WiFi que el cliente pidio en el portal se ve una vez.
test('clave WiFi: el detalle del ticket la muestra una sola vez y despues queda entregada', async ({ page }) => {
  await preparar(page);
  const registro = await prepararTickets(page);
  const entregas: string[] = [];
  let solicitud = { id_solicitud: 3, id_contrato: 5, estado: 'PENDIENTE', fecha_creacion: '2026-11-09T01:27:50.000Z', leida_en: null as string | null };
  await page.route('http://127.0.0.1:3000/api/clave-wifi/ticket/7', route => route.fulfill({ json: [solicitud] }));
  await page.route('http://127.0.0.1:3000/api/clave-wifi/3/entregar', route => {
    entregas.push(route.request().method());
    solicitud = { ...solicitud, estado: 'ENTREGADA', leida_en: '2026-11-09T02:00:00.000Z' };
    registro.ticket.historial = [{ accion: 'ENTREGAR_CLAVE_WIFI', valor_anterior: null, valor_nuevo: { id_solicitud: 3 }, fecha_hora: '2026-11-09T02:00:00.000Z', usuario: { nombre_completo: 'Usuario Prueba' } }];
    return route.fulfill({ json: { id_solicitud: 3, id_ticket: 'TK-ABCDEFG', id_contrato: 5, clave: 'MiClaveNueva2026' } });
  });
  await login(page, 'admin'); await page.goto('/admin/tickets/7');

  // Con el ticket sin tomar no hay boton: primero hay que hacerse cargo.
  await expect(page.getByText('Toma el ticket para poder ver la clave.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ver clave WiFi (una sola vez)' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Tomar para resolver a distancia' }).click();

  await page.getByRole('button', { name: 'Ver clave WiFi (una sola vez)' }).click();
  // Primero pide confirmacion: un clic suelto no debe quemar la unica lectura.
  expect(entregas).toEqual([]);
  await page.getByRole('button', { name: 'Mostrar clave' }).click();

  await expect(page.getByLabel('Clave WiFi')).toHaveText('MiClaveNueva2026');
  expect(entregas).toEqual(['POST']);
  // La entrega queda en el historial con quien la vio, sin la clave.
  await expect(page.getByRole('listitem').filter({ hasText: 'Clave WiFi entregada' })).toContainText('solicitud #3');

  // Al volver a entrar ya no esta la clave, solo la constancia de entrega.
  await page.reload();
  await expect(page.getByText(/No se puede volver a ver \(se entregó el/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ver clave WiFi (una sola vez)' })).toHaveCount(0);
  await expect(page.getByText('MiClaveNueva2026')).toHaveCount(0);
});

test('clave WiFi: si el ticket lo tomo otra persona, no se ofrece la clave', async ({ page }) => {
  await preparar(page);
  const registro = await prepararTickets(page);
  Object.assign(registro.ticket, { estado: 'EN_PROGRESO', id_usuario_asignado: 99, usuario_asignado: { id_usuario: 99, nombre_completo: 'Otra Jefa' } });
  await page.route('http://127.0.0.1:3000/api/clave-wifi/ticket/7', route => route.fulfill({ json: [
    { id_solicitud: 3, id_contrato: 5, estado: 'PENDIENTE', fecha_creacion: '2026-11-09T01:27:50.000Z', leida_en: null },
  ] }));
  await login(page, 'admin'); await page.goto('/admin/tickets/7');

  await expect(page.getByText('Solo la puede ver quien tiene el ticket a cargo: Otra Jefa.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ver clave WiFi (una sola vez)' })).toHaveCount(0);
});

test('clave WiFi: un ticket sin solicitudes no muestra la seccion', async ({ page }) => {
  await preparar(page);
  await prepararTickets(page);
  await page.route('http://127.0.0.1:3000/api/clave-wifi/ticket/7', route => route.fulfill({ json: [] }));
  await login(page, 'admin'); await page.goto('/admin/tickets/7');

  await expect(page.getByRole('heading', { name: /TK-ABCDEFG/ })).toBeVisible();
  await expect(page.getByText('Clave WiFi pedida por el cliente')).toHaveCount(0);
});

// MOD RF-32: semaforo de riesgo del cliente, en la ficha y en terreno.
test('MOD RF-32: la ficha muestra el semaforo, pero es de solo lectura: el cliente lo administra el CRM', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/clientes/rut/12345678-5', route =>
    route.fulfill({ json: { cliente: { ...cliente, nivel_riesgo: 'AMARILLO', obs_conflictivo: 'Discusión fuerte con el técnico', contratos_activos: [] }, historial_ot: [] } }));
  await login(page, 'admin'); await page.goto('/admin/clientes/12345678-5');

  await expect(page.getByText('Riesgo AMARILLO')).toBeVisible();
  await expect(page.getByText('Discusión fuerte con el técnico')).toBeVisible();
  for (const accion of ['Editar ficha', 'Cambiar nivel de riesgo', 'Dar de baja']) {
    await expect(page.getByRole('button', { name: accion })).toHaveCount(0);
  }

  await page.goto('/admin/clientes');
  await expect(page.getByRole('link', { name: 'Buscar por dirección' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Nuevo Cliente/ })).toHaveCount(0);
});

test('MOD RF-32: la tarjeta de terreno muestra el nivel del cliente', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/ordenes?*', route =>
    route.fulfill({ json: { data: [{ ...ot, estado: 'ASIGNADA', cliente: { ...cliente, lista_negra: [{ nivel: 'AMARILLO' }] } }], page: 1, limit: 20, total: 1 } }));
  await login(page);
  await expect(page.getByText('Riesgo AMARILLO')).toBeVisible();
});

// SC-260: el tecnico abre el detalle de las ordenes anteriores del cliente.
const ordenAnterior = (extra: Record<string, unknown> = {}) => ({
  id_ot: 40, tipo_ot: 'REPARACION', estado: 'COMPLETADA', fecha_completada: '2026-11-03T18:30:00.000Z',
  tecnico: 'Ana Díaz', categoria_falla: 'Sin señal', potencia_optica_dbm: -21.4, resuelto_remotamente: false,
  observaciones: 'Cliente reporta cortes',
  reparacion: { falla_reportada: 'Sin internet desde ayer', solucion_aplicada: 'cambio de conector', resultado: 'RESUELTO' },
  equipos_instalados: [], equipos_retirados: [{ numero_serie: 'ZTE-A1B2', accion: 'RETIRADO_PARA_DIAGNOSTICO', con_dano: true, diagnostico: 'Equipo quemado' }],
  materiales: [{ nombre: 'Conector SC/APC', cantidad: 2 }], fotos: [], comentario: 'Quedó con buena señal',
  ...extra,
});

test('SC-260: el tecnico abre el detalle de las ordenes anteriores del cliente', async ({ page }) => {
  await preparar(page);
  const pedidos: string[] = [];
  await page.route(/\/api\/ordenes\/historial-cliente\/\d+$/, route => {
    pedidos.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: [
      ordenAnterior(),
      ordenAnterior({ id_ot: 41, fecha_completada: '2026-09-10T15:00:00.000Z', reparacion: null, comentario: null, materiales: [], equipos_retirados: [] }),
      ordenAnterior({ id_ot: 12, tipo_ot: 'INSTALACION', estado: 'PENDIENTE_APROBACION', fecha_completada: '2026-08-15T15:00:00.000Z', categoria_falla: null, reparacion: null,
        equipos_retirados: [], equipos_instalados: [{ numero_serie: 'ZTE-NUEVA', accion: 'INSTALADO_EN_CLIENTE', con_dano: false, diagnostico: null }] }),
    ] });
  });
  await login(page);

  await page.getByRole('button', { name: 'Ver historial del cliente' }).click();
  const hoja = page.getByRole('dialog', { name: 'Historial del cliente' });
  await expect(hoja).toBeVisible();
  expect(pedidos).toEqual(['/api/ordenes/historial-cliente/1']);
  await expect(hoja.getByText('Falla frecuente: Sin señal')).toBeVisible();
  await expect(hoja.getByText('Espera aprobación')).toBeVisible();

  const reparacion = hoja.getByRole('button', { name: /03-11-2026/ });
  await expect(reparacion).toHaveAttribute('aria-expanded', 'false');
  await reparacion.click();
  await expect(reparacion).toHaveAttribute('aria-expanded', 'true');
  await expect(hoja.getByText('cambio de conector')).toBeVisible();
  await expect(hoja.getByText('Resuelto', { exact: true })).toBeVisible();
  await expect(hoja.getByText(/ZTE-A1B2.*con daño/)).toBeVisible();
  await expect(hoja.getByText('Conector SC/APC × 2')).toBeVisible();
  await expect(hoja.getByText('Quedó con buena señal')).toBeVisible();

  await reparacion.click();
  await expect(hoja.getByText('cambio de conector')).toBeHidden();
});

test('SC-260: una serie repetida en un cierre viejo no deja la hoja sin responder', async ({ page }) => {
  await preparar(page);
  const repetido = { numero_serie: 'ZTE-A1B2', accion: 'RETIRADO_PARA_DIAGNOSTICO', con_dano: false, diagnostico: null };
  await page.route(/\/api\/ordenes\/historial-cliente\/\d+$/, route => route.fulfill({ json: [
    ordenAnterior({ equipos_retirados: [repetido, repetido], equipos_instalados: [repetido, repetido] }),
  ] }));
  await login(page);

  await page.getByRole('button', { name: 'Ver historial del cliente' }).click();
  const hoja = page.getByRole('dialog', { name: 'Historial del cliente' });
  const orden = hoja.getByRole('button', { name: /03-11-2026/ });
  await orden.click();
  await expect(hoja.getByText('ZTE-A1B2')).toHaveCount(4);
  // Sigue respondiendo: se cierra y se vuelve a abrir.
  await orden.click();
  await expect(hoja.getByText('ZTE-A1B2')).toHaveCount(0);
});

test('SC-260: si el servidor niega el historial, el tecnico ve el motivo', async ({ page }) => {
  await preparar(page);
  await page.route(/\/api\/ordenes\/historial-cliente\/\d+$/, route => route.fulfill({ status: 403, json: {
    statusCode: 403, message: 'Solo puede ver el historial de clientes con una OT suya en curso',
  } }));
  await login(page);

  await page.getByRole('button', { name: 'Ver historial del cliente' }).click();
  await expect(page.getByText('Solo puede ver el historial de clientes con una OT suya en curso')).toBeVisible();
});

// CU-35: lista roja al crear la OT.
async function prepararNuevaOt(page: Page, verificacion: unknown) {
  const creadas: any[] = [];
  await page.route(/\/api\/clientes\/rut\//, route =>
    route.fulfill({ json: { cliente: { ...cliente, es_conflictivo: true, nivel_riesgo: 'ROJO', contratos_activos: [] }, historial_ot: [] } }));
  await page.route('http://127.0.0.1:3000/api/clientes/lista-roja/verificar*', route => route.fulfill({ json: verificacion }));
  await page.route('http://127.0.0.1:3000/api/ordenes', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    creadas.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { ...ot, id_ot: 901, advertencia_lista_roja: null } });
  });
  return creadas;
}
const vetado = {
  vetado: { motivo: 'Deuda impaga de tres meses' },
  mensaje: 'CLIENTE VETADO — Motivo: Deuda impaga de tres meses. No es posible crear la instalación hasta regularizar la situación.',
  advertencia: null,
};

test('CU-35: un cliente vetado bloquea la instalacion y solo el ADMIN la anula con justificacion', async ({ page }) => {
  await preparar(page);
  const creadas = await prepararNuevaOt(page, vetado);
  await login(page, 'admin'); await page.goto('/admin/ot/nueva');
  await page.getByLabel('RUT del cliente').fill('12345678-5');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await page.getByRole('button', { name: 'Confirmar y continuar' }).click();

  await expect(page.getByText('CLIENTE VETADO — Motivo: Deuda impaga de tres meses')).toBeVisible();
  await page.getByLabel('Tipo de OT *').selectOption('INSTALACION');
  const crear = page.getByRole('button', { name: 'Crear OT' });
  await expect(crear).toBeDisabled();

  await page.getByLabel('Justificación para anular el bloqueo').fill('Pagó la deuda completa ayer, comprobante 4471');
  await expect(crear).toBeEnabled();
  await crear.click();
  await expect.poll(() => creadas.length).toBe(1);
  expect(creadas[0]).toMatchObject({ tipo_ot: 'INSTALACION', justificacion_lista_roja: 'Pagó la deuda completa ayer, comprobante 4471' });
});

test('CU-35: el jefe tecnico no puede anular el bloqueo y se le dice por que', async ({ page }) => {
  await preparar(page);
  await prepararNuevaOt(page, vetado);
  await page.route('http://127.0.0.1:3000/api/auth/login', route => {
    const payload = { rol: 'JEFE_TECNICO', id_empresa: 1, userId: 3, nombre_usuario: 'jefe.prueba', exp: Math.floor(Date.now() / 1000) + 3600 };
    const token = ['e30', Buffer.from(JSON.stringify(payload)).toString('base64'), 'prueba'].join('.');
    return route.fulfill({ json: { token, rol: 'JEFE_TECNICO', id_empresa: 1, cambiar_password: false } });
  });
  await login(page, 'jefe'); await page.goto('/admin/ot/nueva');
  await page.getByLabel('RUT del cliente').fill('12345678-5');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await page.getByRole('button', { name: 'Confirmar y continuar' }).click();
  await page.getByLabel('Tipo de OT *').selectOption('INSTALACION');

  await expect(page.getByText('Solo el administrador puede anular un bloqueo por lista roja.')).toBeVisible();
  await expect(page.getByLabel('Justificación para anular el bloqueo')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Crear OT' })).toBeDisabled();
});

test('CU-35: una direccion con antecedentes muestra la advertencia sin bloquear', async ({ page }) => {
  await preparar(page);
  await prepararNuevaOt(page, {
    vetado: null, mensaje: null,
    advertencia: 'Esta dirección tiene antecedentes de clientes vetados. Verifique la identidad del solicitante antes de continuar.',
  });
  await page.route(/\/api\/clientes\/rut\//, route =>
    route.fulfill({ json: { cliente: { ...cliente, contratos_activos: [] }, historial_ot: [] } }));
  await login(page, 'admin'); await page.goto('/admin/ot/nueva');
  await page.getByLabel('RUT del cliente').fill('12345678-5');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await page.getByRole('button', { name: 'Confirmar y continuar' }).click();
  await page.getByLabel('Tipo de OT *').selectOption('INSTALACION');

  await expect(page.getByText('Esta dirección tiene antecedentes de clientes vetados')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Crear OT' })).toBeEnabled();
});

test('nueva OT: se busca por nombre, se confirma el cliente y la OT sale con su RUT', async ({ page }) => {
  await preparar(page);
  const creadas = await prepararNuevaOt(page, { vetado: null, mensaje: null, advertencia: null });
  const buscados: (string | null)[] = [];
  await page.route(/\/api\/clientes\?/, route => {
    buscados.push(new URL(route.request().url()).searchParams.get('nombre'));
    return route.fulfill({ json: { total: 2, page: 1, limit: 10, data: [
      { ...cliente, direccion_principal: undefined, direcciones: [{ direccion_completa: 'Calle de prueba 100', comuna: 'El Quisco' }] },
      { ...cliente, id_cliente: 2, rut: null, nombre_completo: 'Cliente sin documento', direccion_principal: undefined, direcciones: [] },
    ] } });
  });
  await page.route(/\/api\/clientes\/rut\//, route =>
    route.fulfill({ json: { cliente: { ...cliente, contratos_activos: [] }, historial_ot: [] } }));
  await login(page, 'admin'); await page.goto('/admin/ot/nueva');

  await page.getByRole('tab', { name: 'Por nombre' }).click();
  await page.getByLabel('Nombre del cliente').fill('prueba');
  // Sin RUT no se puede crear la OT: se lista, pero no se elige.
  await expect(page.getByRole('button', { name: /Cliente sin documento/ })).toBeDisabled();
  expect(buscados).toEqual(['prueba']);
  await page.getByRole('button', { name: /Cliente de prueba/ }).click();

  await expect(page.getByText('Confirme que es el cliente correcto')).toBeVisible();
  await expect(page.getByText('12.345.678-5')).toBeVisible();
  await expect(page.getByText('912345678')).toBeVisible();
  await expect(page.getByLabel('Tipo de OT *')).toHaveCount(0);

  // Volver conserva los resultados: se puede elegir otro sin buscar de nuevo.
  await page.getByRole('button', { name: 'No es este cliente' }).click();
  await page.getByRole('button', { name: /Cliente de prueba/ }).click();
  await page.getByRole('button', { name: 'Confirmar y continuar' }).click();

  await page.getByLabel('Tipo de OT *').selectOption('REPARACION');
  await page.getByRole('button', { name: 'Crear OT' }).click();
  await expect.poll(() => creadas.length).toBe(1);
  expect(creadas[0]).toMatchObject({ rut_cliente: '12345678-5', tipo_ot: 'REPARACION' });
});

test('el listado de clientes muestra la comuna de la direccion principal', async ({ page }) => {
  await preparar(page);
  await page.route(/\/api\/clientes\?/, route => route.fulfill({ json: { total: 1, page: 1, limit: 20, data: [
    { ...cliente, direccion_principal: undefined, direcciones: [{ direccion_completa: 'Calle de prueba 100', comuna: 'El Quisco' }] },
  ] } }));
  await login(page, 'admin'); await page.goto('/admin/clientes');
  await expect(page.getByRole('cell', { name: 'El Quisco' })).toBeVisible();
});

// CU-56: modalidad de resolucion.
test('CU-56: resuelta a distancia, el tecnico cierra sin fotos', async ({ page }) => {
  const registro = await preparar(page); await login(page); await page.goto('/terreno/cerrar/1');
  const siguiente = page.getByRole('button', { name: 'Siguiente', exact: true });
  await expect(siguiente).toBeDisabled();

  await page.getByRole('button', { name: 'A distancia' }).click();
  await expect(siguiente).toBeEnabled();
  await siguiente.click();
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.locator('input[type=number]').fill('-21');
  await page.getByRole('button', { name: 'Cerrar OT', exact: true }).click();

  await expect(page).toHaveURL(/\/terreno$/);
  expect(registro.cierres[0]).toMatchObject({ fotos: [], resuelto_remotamente: true });
});

test('CU-56: a distancia con fotos pide confirmar que no hubo visita', async ({ page }) => {
  await preparar(page); await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await page.getByRole('button', { name: 'A distancia' }).click();

  await expect(page.getByText('Esta OT tiene fotografías adjuntas, lo que sugiere que hubo visita presencial.')).toBeVisible();
  const siguiente = page.getByRole('button', { name: 'Siguiente', exact: true });
  await expect(siguiente).toBeDisabled();
  await page.getByLabel('Confirmo que la resolución fue remota').check();
  await expect(siguiente).toBeEnabled();
});

test('CU-56: el jefe tecnico resuelve una OT a distancia desde el detalle', async ({ page }) => {
  await preparar(page);
  const pedidos: unknown[] = [];
  await page.route('http://127.0.0.1:3000/api/ordenes/1', route => route.fulfill({ json: { ...ot, estado: 'ASIGNADA', fotos: [] } }));
  await page.route(/\/api\/ordenes\/1\/resolver-remoto$/, route => {
    pedidos.push(route.request().postDataJSON());
    return route.fulfill({ json: { ...ot, estado: 'COMPLETADA', resuelto_remotamente: true } });
  });
  await login(page, 'admin'); await page.goto('/admin/ot/1');

  await page.getByRole('button', { name: 'Resolver a distancia' }).click();
  const dialogo = page.getByRole('dialog');
  await dialogo.getByLabel('Qué se hizo').fill('Se reconfiguró la ONT desde SmartOLT');
  await dialogo.getByRole('button', { name: 'Marcar resuelta' }).click();

  await expect.poll(() => pedidos.length).toBe(1);
  expect(pedidos[0]).toEqual({ observaciones: 'Se reconfiguró la ONT desde SmartOLT' });
  await expect(page.getByText('estado final')).toBeVisible();
});

// CU-31: llamada de cortesia post-OT.
async function prepararLlamadas(page: Page) {
  const registro = { pedidos: [] as { id: number; cuerpo: any }[] };
  let pendientes = [
    { id_ot: 40, tipo_ot: 'INSTALACION', fecha_completada: '2026-09-29T10:00:00.000Z', tecnico: 'Pedro Rojas',
      contacto: { nombre: 'Ana Soto', telefono: '+56911111111' }, intentos: 0, proximo_intento: null, toca_llamar: true },
    { id_ot: 41, tipo_ot: 'REPARACION', fecha_completada: '2026-09-29T09:00:00.000Z', tecnico: null,
      contacto: { nombre: 'Juan Pérez', telefono: '+56922222222' }, intentos: 1, proximo_intento: '2026-09-29T16:00:00.000Z', toca_llamar: false },
  ];
  await page.route('http://127.0.0.1:3000/api/ordenes/llamadas-cortesia', route => route.fulfill({ json: pendientes }));
  await page.route(/\/api\/ordenes\/\d+\/llamada-cortesia$/, route => {
    const id = Number(new URL(route.request().url()).pathname.split('/').at(-2));
    const cuerpo = route.request().postDataJSON();
    registro.pedidos.push({ id, cuerpo });
    pendientes = pendientes.filter((p) => p.id_ot !== id);
    return route.fulfill({ status: 201, json: { id_ot: id, resultado: cuerpo.resultado, intento: null, id_ot_reparacion: cuerpo.resultado === 'NO_CONFORME' ? 777 : null } });
  });
  return registro;
}

test('CU-31: el panel lista a quien llamar y registra una llamada conforme', async ({ page }) => {
  await preparar(page);
  const registro = await prepararLlamadas(page);
  await login(page, 'admin');
  await page.getByRole('link', { name: 'Llamadas de cortesía' }).click();

  const fila = page.getByRole('row', { name: /Ana Soto/ });
  await expect(fila.getByRole('link', { name: '+56911111111' })).toHaveAttribute('href', 'tel:+56911111111');
  await expect(page.getByRole('row', { name: /Juan Pérez/ })).toContainText('Próximo intento');

  await fila.getByRole('button', { name: 'Conforme', exact: true }).click();
  await expect(page.getByRole('row', { name: /Ana Soto/ })).toHaveCount(0);
  expect(registro.pedidos).toEqual([{ id: 40, cuerpo: { resultado: 'CONFORME' } }]);
});

test('CU-31: sin respuesta cierra la llamada al primer intento', async ({ page }) => {
  await preparar(page);
  const registro = await prepararLlamadas(page);
  await page.route(/\/api\/ordenes\/40\/llamada-cortesia$/, route =>
    route.fulfill({ status: 201, json: { id_ot: 40, resultado: 'SIN_CONTACTO', intento: 1, id_ot_reparacion: null } }));
  await login(page, 'admin'); await page.goto('/admin/llamadas');

  const fila = page.getByRole('row', { name: /Ana Soto/ });
  await expect(fila).toContainText('Sin llamar');
  await expect(page.getByRole('columnheader', { name: 'Llamada' })).toBeVisible();
  await fila.getByRole('button', { name: 'Sin respuesta' }).click();

  await expect(page.getByText('OT #40: sin respuesta. Conformidad no confirmada por falta de contacto.')).toBeVisible();
  await expect(page.getByText(/de 3|tercer intento/)).toHaveCount(0);
  expect(registro.pedidos).toEqual([]);
});

test('CU-31: no conforme pide el reclamo y enlaza la reparacion creada', async ({ page }) => {
  await preparar(page);
  const registro = await prepararLlamadas(page);
  await login(page, 'admin'); await page.goto('/admin/llamadas');

  await page.getByRole('row', { name: /Ana Soto/ }).getByRole('button', { name: 'No conforme' }).click();
  const dialogo = page.getByRole('dialog');
  await dialogo.getByRole('button', { name: 'Registrar y crear reparación' }).click();
  await expect(dialogo.getByText('Describe el problema')).toBeVisible();
  expect(registro.pedidos).toEqual([]);

  await dialogo.getByLabel('Qué reporta el cliente').fill('Se corta el internet cada tarde');
  await dialogo.getByRole('button', { name: 'Registrar y crear reparación' }).click();
  await expect(page.getByRole('link', { name: 'OT #777' })).toHaveAttribute('href', '/admin/ot/777');
  expect(registro.pedidos).toEqual([{ id: 40, cuerpo: { resultado: 'NO_CONFORME', observaciones: 'Se corta el internet cada tarde' } }]);
});

test('CU-31: el tecnico puede cerrar sin registrar la llamada, que la hace despues el jefe tecnico', async ({ page }) => {
  const registro = await preparar(page); await login(page); await page.goto('/terreno/cerrar/1');
  await page.locator('input[type=file]').setInputFiles(archivo);
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await page.locator('input[type=number]').fill('-21');
  await page.getByRole('button', { name: 'Cerrar OT', exact: true }).click();

  await expect(page).toHaveURL(/\/terreno$/);
  expect(registro.cierres[0]).not.toHaveProperty('resultado_llamada');
});

// CU-41: consulta del log de auditoria.
test('CU-41: el ADMIN filtra el log de auditoria y lo exporta', async ({ page }) => {
  await preparar(page);
  const consultas: string[] = [];
  await page.route('http://127.0.0.1:3000/api/auditoria/acciones', route => route.fulfill({ json: ['CREAR_OT', 'RECLASIFICAR_TICKET'] }));
  await page.route(/\/api\/auditoria(\?.*)?$/, route => {
    const url = new URL(route.request().url());
    consultas.push(url.search);
    const vacio = url.searchParams.get('entidad') === 'usuario';
    return route.fulfill({ json: {
      data: vacio ? [] : [{ id_log: '123456789012345678', id_usuario: 3, usuario: 'Jefe Técnico', accion: 'RECLASIFICAR_TICKET',
        entidad_afectada: 'ticket', id_entidad_afectada: 7, valor_anterior: { id_categoria: 1 }, valor_nuevo: { id_categoria: 2 },
        fecha_hora: '2026-09-29T15:00:00.000Z' }],
      total: vacio ? 0 : 1, page: 1, limit: 50,
    } });
  });
  let exportada = '';
  await page.route(/\/api\/auditoria\/exportar/, route => {
    exportada = new URL(route.request().url()).search;
    return route.fulfill({ body: 'xlsx', headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': 'attachment; filename="Auditoria_FSM_2026-09-29.xlsx"',
      // Lo mismo que expone el backend por CORS (main.ts).
      'access-control-expose-headers': 'Content-Disposition',
    } });
  });
  await login(page, 'admin');
  await page.getByRole('link', { name: 'Auditoría' }).click();

  const fila = page.getByRole('row', { name: /RECLASIFICAR_TICKET/ });
  await expect(fila).toContainText('Jefe Técnico');
  await expect(fila).toContainText('"id_categoria":2');

  await page.getByLabel('Entidad').selectOption('ticket');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect.poll(() => consultas.at(-1)).toContain('entidad=ticket');

  const descarga = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar a Excel' }).click();
  expect((await descarga).suggestedFilename()).toBe('Auditoria_FSM_2026-09-29.xlsx');
  expect(exportada).toContain('entidad=ticket');

  await page.getByLabel('Entidad').selectOption('usuario');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByText('No se encontraron eventos con los filtros seleccionados.')).toBeVisible();
});

// CU-07: historial de cliente por direccion.
test('CU-07: busca los clientes de una direccion y abre la ficha del elegido', async ({ page }) => {
  await preparar(page);
  const consultas: string[] = [];
  await page.route(/\/api\/clientes\/por-direccion/, route => {
    const url = new URL(route.request().url());
    consultas.push(url.search);
    if (url.searchParams.get('numero') === '1') return route.fulfill({ json: [] });
    return route.fulfill({ json: [
      { id_cliente: 1, rut: '12345678-5', nombre_completo: 'Cliente de prueba', estado: 'ACTIVO', direccion: 'Av. Ejemplo 1234, La Pintana', actual: true },
      { id_cliente: 11, rut: '11111111-1', nombre_completo: 'Luis Paz', estado: 'BAJA', direccion: 'Av. Ejemplo 1234, La Pintana', actual: false },
    ] });
  });
  await login(page, 'admin'); await page.goto('/admin/clientes');
  await page.getByRole('link', { name: 'Buscar por dirección' }).click();

  const buscar = page.getByRole('button', { name: 'Buscar' });
  await expect(buscar).toBeDisabled();
  await page.getByLabel('Calle').fill('Ejemplo');
  await page.getByLabel('Número').fill('1234');
  await page.getByLabel('Comuna').fill('La Pintana');
  await buscar.click();

  await expect(page.getByRole('row', { name: /Luis Paz/ })).toContainText('Anterior');
  expect(consultas.at(-1)).toBe('?calle=Ejemplo&numero=1234&comuna=La+Pintana');
  await page.getByRole('link', { name: 'Cliente de prueba' }).click();
  await expect(page).toHaveURL(/\/admin\/clientes\/12345678-5$/);

  await page.goBack();
  await page.getByLabel('Calle').fill('Ejemplo');
  await page.getByLabel('Número').fill('1');
  await page.getByLabel('Comuna').fill('La Pintana');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByText('No se encontraron clientes en esa dirección. Verifique la información ingresada.')).toBeVisible();
});

// CU-20: disponibilidad de puertos NAP.
async function prepararPuertos(page: Page, puertosCaja: any[]) {
  const creadas: any[] = [];
  await page.route(/\/api\/clientes\/rut\//, route =>
    route.fulfill({ json: { cliente: { ...cliente, contratos_activos: [] }, historial_ot: [] } }));
  await page.route('http://127.0.0.1:3000/api/clientes/lista-roja/verificar*', route => route.fulfill({ json: { vetado: null, mensaje: null, advertencia: null } }));
  await page.route('http://127.0.0.1:3000/api/planta-externa/cajas-disponibles*', route => route.fulfill({ json: [
    { id_caja_nap: 5, identificador_unico: 'NAP-B', zona: 'Norte', numero_poste: null, latitud: null, longitud: null, capacidad_puertos: 4, libres: 2 },
  ] }));
  await page.route('http://127.0.0.1:3000/api/planta-externa/cajas/5/puertos', route => route.fulfill({ json: {
    id_caja_nap: 5, identificador_unico: 'NAP-B', zona: 'Norte', capacidad_puertos: 4, sin_registro: 2, reservados: 0, ocupados: 1, en_mantencion: 1,
    puertos: puertosCaja,
  } }));
  await page.route('http://127.0.0.1:3000/api/planta-externa/cajas/5/cercanas', route => route.fulfill({ json: [
    { id_caja_nap: 2, identificador_unico: 'NAP-CERCA', zona: 'Norte', libres: 3, distancia_m: 110 },
  ] }));
  await page.route('http://127.0.0.1:3000/api/ordenes', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    creadas.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { ...ot, id_ot: 901, advertencia_lista_roja: null } });
  });
  await login(page, 'admin'); await page.goto('/admin/ot/nueva');
  await page.getByLabel('RUT del cliente').fill('12345678-5');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await page.getByRole('button', { name: 'Confirmar y continuar' }).click();
  await page.getByLabel('Tipo de OT *').selectOption('INSTALACION');
  await page.getByLabel('Caja NAP').selectOption({ label: 'NAP-B · Norte (2 sin registro)' });
  return creadas;
}

test('CU-20: la instalacion reserva el puerto LIBRE elegido en el mapa de la caja', async ({ page }) => {
  await preparar(page);
  const creadas = await prepararPuertos(page, [
    { id_puerto: 21, numero_puerto: 1, estado: 'OCUPADO', id_cliente_asociado: 20 },
    { id_puerto: 22, numero_puerto: 2, estado: 'EN_MANTENCION', id_cliente_asociado: null },
    { id_puerto: 23, numero_puerto: 3, estado: 'LIBRE', id_cliente_asociado: null },
  ]);

  await expect(page.getByRole('button', { name: 'Puerto 1 · OCUPADO' })).toBeDisabled();
  await page.getByRole('button', { name: 'Puerto 3 · LIBRE' }).click();
  await expect(page.getByRole('button', { name: 'Puerto 3 · LIBRE' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Crear OT' }).click();

  await expect.poll(() => creadas.length).toBe(1);
  expect(creadas[0]).toMatchObject({ tipo_ot: 'INSTALACION', id_puerto: 23 });
});

test('CU-20: una caja sin puertos libres lo dice y sugiere las mas cercanas', async ({ page }) => {
  await preparar(page);
  await prepararPuertos(page, [
    { id_puerto: 21, numero_puerto: 1, estado: 'OCUPADO', id_cliente_asociado: 20 },
    { id_puerto: 22, numero_puerto: 2, estado: 'EN_MANTENCION', id_cliente_asociado: null },
  ]);
  await expect(page.getByText('Esta caja NAP no tiene puertos disponibles.')).toBeVisible();
  await expect(page.getByText('NAP-CERCA · 110 m · 3 sin registro')).toBeVisible();
});

test('CU-20: el ADMIN ve lo que haria la reconciliacion de puertos antes de aplicarla', async ({ page }) => {
  await preparar(page);
  const llamadas: string[] = [];
  await page.route('http://127.0.0.1:3000/api/planta-externa/salud-cajas', route => route.fulfill({ json: {
    resumen: { cajas: 0, por_estado: { CAIDA: 0, DEGRADADA: 0, OK: 0, SIN_ONT: 0 }, con_alerta_u_ot: 0, sin_ubicacion: 0, clientes_afectados: 0 },
    cajas: [],
  } }));
  await page.route(/\/api\/planta-externa\/puertos\/reconciliar/, route => {
    const url = new URL(route.request().url());
    llamadas.push(url.search);
    return route.fulfill({ status: 201, json: {
      aplicado: url.searchParams.get('aplicar') === 'true', cajas_revisadas: 4, puertos_creados: 8, puertos_ocupados: 3,
      clientes_sin_puerto: [{ id_caja_nap: 3, identificador_unico: 'NAP-C', id_cliente: 31 }], cajas_sin_capacidad: [],
    } });
  });
  await login(page, 'admin'); await page.goto('/admin/topologia');

  await page.getByRole('button', { name: 'Reconciliar puertos' }).click();
  const dialogo = page.getByRole('dialog');
  await expect(dialogo).toContainText('Se crearían 8 puertos y se ocuparían 3');
  await expect(dialogo).toContainText('1 cliente sin puerto libre');
  expect(llamadas).toEqual(['']);

  await dialogo.getByRole('button', { name: 'Aplicar' }).click();
  await expect(dialogo).toContainText('Listo: se crearon 8 puertos y se ocuparon 3');
  expect(llamadas).toEqual(['', '?aplicar=true']);
});

test('Topologia: el mapa de salud muestra las cajas de la mas grave a la mas sana y filtra por indicador', async ({ page }) => {
  await preparar(page);
  const onts = (total: number, en_linea: number, caidas = 0, potencia_fuera = 0) =>
    ({ total, en_linea, caidas, potencia_fuera, afectadas: caidas + potencia_fuera, potencia_promedio: total ? -21 : null });
  const caja = (id: number, nombre: string, estado: string, o: ReturnType<typeof onts>, extra = {}) => ({
    id_caja_nap: id, identificador_unico: nombre, zona: 'ZONA 3', numero_poste: null,
    latitud: -33.5 - id / 1000, longitud: -71.6, estado, onts: o, alertas_abiertas: 0, ots_abiertas: 0, ...extra,
  });
  // Ya vienen ordenadas por gravedad: es el backend el que ordena.
  await page.route('http://127.0.0.1:3000/api/planta-externa/salud-cajas', route => route.fulfill({ json: {
    resumen: { cajas: 4, por_estado: { CAIDA: 1, DEGRADADA: 1, OK: 1, SIN_ONT: 1 }, con_alerta_u_ot: 1, sin_ubicacion: 1, clientes_afectados: 7 },
    cajas: [
      caja(1, 'NAP 1', 'CAIDA', onts(6, 0, 6), { alertas_abiertas: 1 }),
      caja(2, 'NAP 2', 'DEGRADADA', onts(4, 3, 1)),
      caja(3, 'NAP 3', 'OK', onts(5, 5)),
      caja(4, 'NAP 4', 'SIN_ONT', onts(0, 0), { latitud: null, longitud: null }),
    ],
  } }));
  // El mapa pide teselas a OpenStreetMap: en la prueba no hace falta salir a internet.
  await page.route(/tile\.openstreetmap\.org/, route => route.fulfill({ status: 204 }));
  await login(page, 'admin'); await page.goto('/admin/topologia');

  await expect(page.getByRole('button', { name: /Cajas caídas/ })).toContainText('1');
  await expect(page.getByRole('button', { name: /Cajas caídas/ })).toContainText('7 ONT afectadas');
  const enlaces = page.getByRole('listitem').getByRole('link', { name: /^NAP \d$/ });
  await expect(enlaces).toHaveText(['NAP 1', 'NAP 2', 'NAP 3', 'NAP 4']);
  await expect(page.getByText('Sin ubicación: no aparece en el mapa')).toBeVisible();
  await expect(page.getByRole('region', { name: /Mapa de cajas NAP/ })).toBeVisible();

  await page.getByRole('button', { name: /Cajas caídas/ }).click();
  await expect(enlaces).toHaveText(['NAP 1']);
  await page.getByRole('button', { name: /Cajas caídas/ }).click();
  await expect(enlaces).toHaveCount(4);
});

test('Cortes: lista lo que falta cortar en SmartOLT, lo registra y pasa al historial', async ({ page }) => {
  await preparar(page);
  let cortado = false;
  const cuerpos: unknown[] = [];
  const fila = {
    id_contrato: 5, estado_contrato: 'Suspendido', fecha_suspension: '2026-11-13', plan: 'FULL S',
    cliente: { id_cliente: 55, nombre_completo: 'Cliente Moroso', rut: '11111111-1', telefono: '9 1234 5678' },
    direccion: { direccion_completa: 'Calle 1', comuna: 'La Granja' }, onts: [], ultimo_registro: null,
  };
  await page.route('http://127.0.0.1:3000/api/cortes', (route) => route.fulfill({ json: {
    por_cortar: cortado ? [] : [fila],
    por_reactivar: [],
    historial: cortado ? [{ id_log: 1, accion: 'CORTE_SMARTOLT', fecha_hora: '2026-11-13T15:00:00Z', usuario: 'Admin Prueba', id_contrato: 5, cliente: 'Cliente Moroso', observacion: 'listo' }] : [],
  } }));
  await page.route('http://127.0.0.1:3000/api/cortes/5/hecho', (route) => {
    cuerpos.push(route.request().postDataJSON());
    cortado = true;
    return route.fulfill({ status: 201, json: { id_log: 1, accion: 'CORTE_SMARTOLT', fecha_hora: '2026-11-13T15:00:00Z' } });
  });
  await login(page, 'admin'); await page.goto('/admin/cortes');

  await expect(page.getByText('El corte y la reactivación se hacen en SmartOLT')).toBeVisible();
  await expect(page.getByText('Cliente Moroso')).toBeVisible();
  await expect(page.getByText('Buscar en SmartOLT por nombre o RUT')).toBeVisible();

  await page.getByRole('button', { name: 'Hecho en SmartOLT' }).click();
  const dialogo = page.getByRole('dialog');
  await dialogo.getByLabel('Observación (opcional)').fill('listo');
  await dialogo.getByRole('button', { name: 'Registrar corte' }).click();

  expect(cuerpos).toEqual([{ accion: 'CORTE', observacion: 'listo' }]);
  await expect(page.getByText('No hay contratos por cortar.')).toBeVisible();
  await page.getByText('Historial').click();
  await expect(page.getByText('Admin Prueba')).toBeVisible();
});

test('Cortes: mientras se registra no se puede cancelar, y si otro ya lo hizo (409) el panel se refresca', async ({ page }) => {
  await preparar(page);
  let otroLoHizo = false;
  let soltar: () => void = () => {};
  const espera = new Promise<void>((ok) => (soltar = ok));
  const fila = {
    id_contrato: 5, estado_contrato: 'Suspendido', fecha_suspension: '2026-11-13', plan: null,
    cliente: { id_cliente: 55, nombre_completo: 'Cliente Moroso', rut: null, telefono: null },
    direccion: null, onts: [], ultimo_registro: null,
  };
  await page.route('http://127.0.0.1:3000/api/cortes', (route) => route.fulfill({ json: {
    por_cortar: otroLoHizo ? [] : [fila], por_reactivar: [], historial: [],
  } }));
  await page.route('http://127.0.0.1:3000/api/cortes/5/hecho', async (route) => {
    await espera;
    otroLoHizo = true;
    return route.fulfill({ status: 409, json: { codigo: 'NO_PENDIENTE', message: 'Este contrato no está pendiente de corte: ya se registró o G8 lo reactivó.' } });
  });
  await login(page, 'admin'); await page.goto('/admin/cortes');

  await page.getByRole('button', { name: 'Hecho en SmartOLT' }).click();
  const dialogo = page.getByRole('dialog');
  await dialogo.getByRole('button', { name: 'Registrar corte' }).click();
  await expect(dialogo.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
  soltar();

  await expect(dialogo.getByText('ya se registró')).toBeVisible();
  await dialogo.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByText('No hay contratos por cortar.')).toBeVisible();
});

test('Cortes: sin permiso sobre contrato lo dice en vez de romperse', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/cortes', (route) => route.fulfill({ status: 503, json: {
    codigo: 'SIN_PERMISO_CONTRATO',
    message: 'El sistema no tiene permiso para leer los contratos de la base compartida. Hay que pedirle al admin: GRANT SELECT ON contrato TO g3_app.',
  } }));
  await login(page, 'admin'); await page.goto('/admin/cortes');
  await expect(page.getByText('no tiene permiso para leer los contratos')).toBeVisible();
});

// RF-53 y RF-54: zona del cliente.
test('RF-53: la ficha muestra la zona y de donde sale', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/clientes/rut/12345678-5', route =>
    route.fulfill({ json: { cliente: { ...cliente, nivel_riesgo: 'VERDE', zona: { nombre: 'Norte', origen: 'MONITOREO' }, contratos_activos: [] }, historial_ot: [] } }));
  await login(page, 'admin'); await page.goto('/admin/clientes/12345678-5');
  await expect(page.getByText('Norte')).toBeVisible();
  await expect(page.getByText('según el monitoreo')).toBeVisible();
});

test('RF-54: el listado de clientes filtra por zona', async ({ page }) => {
  await preparar(page);
  const consultas: string[] = [];
  await page.route(/\/api\/clientes\?/, route => {
    consultas.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { data: [], total: 0, page: 1, limit: 20 } });
  });
  await login(page, 'admin'); await page.goto('/admin/clientes');
  await page.getByLabel('Zona').fill('Norte');
  await page.getByLabel('Zona').press('Enter');
  await expect.poll(() => consultas.at(-1)).toContain('zona=Norte');
});

// CU-50: aviso anticipado de mantencion.
test('CU-50: desde una OT programada se avisa a los clientes 24 h antes, y con menos se pide confirmar', async ({ page }) => {
  await preparar(page);
  const pedidos: unknown[] = [];
  const futura = new Date(Date.now() + 3 * 86_400_000).toISOString();
  await page.route('http://127.0.0.1:3000/api/ordenes/1', route => route.fulfill({ json: { ...ot, estado: 'ASIGNADA', fecha_programada: futura } }));
  await page.route('http://127.0.0.1:3000/api/notificaciones/plantillas', route => route.fulfill({ json: [
    { id_plantilla: 9, id_empresa: 1, tipo_evento: 'MANTENCION_PROGRAMADA', canal: 'SMS', contenido_texto: 'Hola', tiempo_estimado_reparacion: null, activa: true, es_base: false, editable: true, variables_usadas: [] },
    { id_plantilla: 5, id_empresa: 1, tipo_evento: 'FALLA', canal: 'SMS', contenido_texto: 'Hola', tiempo_estimado_reparacion: null, activa: true, es_base: false, editable: true, variables_usadas: [] },
  ] }));
  let primera = true;
  await page.route(/\/api\/notificaciones\/mantencion\/1$/, route => {
    const cuerpo = route.request().postDataJSON();
    pedidos.push(cuerpo);
    if (primera && !cuerpo.inmediato) {
      primera = false;
      return route.fulfill({ status: 400, json: { message: 'El tiempo disponible es menor a 24 horas. La notificación se enviará de inmediato si confirma.' } });
    }
    return route.fulfill({ status: 201, json: { id_ot: 1, estado: cuerpo.inmediato ? 'SIMULADO' : 'PROGRAMADO', envio_en: futura, destinatarios: 12, sin_contacto: 1 } });
  });
  await login(page, 'admin'); await page.goto('/admin/ot/1');

  await page.getByRole('button', { name: 'Avisar mantención' }).click();
  const dialogo = page.getByRole('dialog');
  await expect(dialogo.getByLabel('Plantilla')).toHaveValue('9');
  await dialogo.getByRole('button', { name: 'Programar aviso' }).click();

  await expect(dialogo.getByText('menor a 24 horas')).toBeVisible();
  await dialogo.getByRole('button', { name: 'Enviar de inmediato' }).click();
  await expect(page.getByText('Aviso enviado a 12 clientes')).toBeVisible();
  expect(pedidos).toEqual([{ id_plantilla: 9 }, { id_plantilla: 9, inmediato: true }]);
});

// Catalogo de planes, solo lectura.
test('el catalogo de planes se consulta y dice que el alta depende de B-01', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/clientes/planes', route => route.fulfill({ json: [
    { id_plan: 1, nombre_comercial: 'Fibra 600', tipo_plan: 'INTERNET', tipo_cliente: 'HOGAR', velocidad_mbps: 600, precio_mensual: 19990, descripcion: 'Simétrico' },
  ] }));
  await login(page, 'admin');
  await page.getByRole('link', { name: 'Planes' }).click();
  const fila = page.getByRole('row', { name: /Fibra 600/ });
  await expect(fila).toContainText('600 Mbps');
  await expect(fila).toContainText('$19.990');
  await expect(page.getByText('solo lectura')).toBeVisible();
  await expect(page.getByRole('button', { name: /Nuevo plan|Editar/ })).toHaveCount(0);
});

test('MOD RF-04: el tecnico ve en su tarjeta por que le rechazaron el cierre', async ({ page }) => {
  await preparar(page);
  await page.route('http://127.0.0.1:3000/api/ordenes?*', route => route.fulfill({ json: { data: [{
    ...ot, estado: 'EN_CURSO',
    historial: [{ observaciones: 'Cierre rechazado: Falta la foto de la roseta', fecha_hora: '2026-09-29T15:00:00.000Z' }],
  }], page: 1, limit: 20, total: 1 } }));
  await login(page);
  await expect(page.getByText('Cierre rechazado: Falta la foto de la roseta')).toBeVisible();
});

test('SC-255: se entra con el correo y se muestra el nombre, aunque no haya nombre de usuario', async ({ page }) => {
  await preparar(page);
  let enviado: unknown;
  await page.route('http://127.0.0.1:3000/api/auth/login', route => {
    enviado = route.request().postDataJSON();
    const payload = { rol: 'TECNICO', id_empresa: 1, userId: 8, nombre_usuario: null, nombre_completo: 'José Muñoz', exp: Math.floor(Date.now()/1000) + 3600 };
    // base64url, como un JWT de verdad.
    const token = ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'prueba'].join('.');
    return route.fulfill({ json: { token, rol: 'TECNICO', id_empresa: 1, cambiar_password: false } });
  });
  await login(page, 'tecnico', ' jose@finet.cl ');
  expect(enviado).toMatchObject({ nombre_usuario: 'jose@finet.cl' });
  await expect(page.getByText('José Muñoz')).toBeVisible();
});

test.describe('SC-228: reagendar la fecha de una OT', () => {
  // El jefe elige la hora en su reloj; el instante que viaja tiene que ser el
  // de Santiago, que es donde opera la empresa.
  test.use({ timezoneId: 'America/Santiago' });
  const otEn = (estado: string, extra: Record<string, unknown> = {}) => ({
    ...ot, estado, fecha_programada: '2026-12-17T13:00:00.000Z', ...extra,
  });
  async function abrir(page: Page, otServida: Record<string, unknown>) {
    const registro = await preparar(page);
    await page.route('http://127.0.0.1:3000/api/ordenes/1', route => route.fulfill({ json: otServida }));
    await login(page, 'admin');
    await page.goto('/admin/ot/1');
    return registro;
  }
  async function llenar(page: Page, { dia = '19', mes = '12', anio = '2026', hora = '15:00', motivo = 'Cliente no estará', comentario = '' } = {}) {
    const dialogo = page.getByRole('dialog');
    if (dia) await dialogo.locator('#reagendar-dia').fill(dia);
    if (mes) await dialogo.locator('#reagendar-mes').fill(mes);
    if (anio) await dialogo.locator('#reagendar-anio').fill(anio);
    if (hora) await dialogo.locator('#reagendar-hora').fill(hora);
    if (motivo) await dialogo.locator('#reagendar-motivo').selectOption({ label: motivo });
    if (comentario) await dialogo.locator('#reagendar-comentario').fill(comentario);
    return dialogo;
  }

  test('el jefe reagenda una OT asignada con fecha, motivo y comentario', async ({ page }) => {
    const registro = await abrir(page, otEn('ASIGNADA'));
    await page.getByRole('button', { name: 'Reagendar', exact: true }).click();
    const dialogo = await llenar(page, { comentario: 'Llamó, no estará el jueves' });
    await expect(dialogo.getByText('Fecha actual: 17-12-2026')).toBeVisible();
    await dialogo.getByRole('button', { name: 'Reagendar', exact: true }).click();

    await expect(page.getByRole('dialog')).toBeHidden();
    expect(registro.reagendamientos).toEqual([
      { fecha_programada: '2026-12-19T18:00:00.000Z', motivo: 'CLIENTE_NO_PUEDE', comentario: 'Llamó, no estará el jueves' },
    ]);
  });

  test('sin fecha completa no se envia y lo dice', async ({ page }) => {
    const registro = await abrir(page, otEn('ASIGNADA'));
    await page.getByRole('button', { name: 'Reagendar', exact: true }).click();
    const dialogo = await llenar(page, { hora: '' });
    await dialogo.getByRole('button', { name: 'Reagendar', exact: true }).click();

    await expect(dialogo.getByText('Indique la nueva fecha y hora')).toBeVisible();
    expect(registro.reagendamientos).toEqual([]);
  });

  test('con motivo Otro pide el comentario antes de enviar', async ({ page }) => {
    const registro = await abrir(page, otEn('ASIGNADA'));
    await page.getByRole('button', { name: 'Reagendar', exact: true }).click();
    const dialogo = await llenar(page, { motivo: 'Otro' });
    await dialogo.getByRole('button', { name: 'Reagendar', exact: true }).click();

    await expect(dialogo.getByText('Indique el motivo en el comentario')).toBeVisible();
    expect(registro.reagendamientos).toEqual([]);
  });

  test('en cliente ausente el jefe ve Reagendar y no Reintentar visita', async ({ page }) => {
    await abrir(page, otEn('PENDIENTE_CLIENTE_AUSENTE', { obs_cliente_ausente: 'No abrió nadie' }));
    await expect(page.getByRole('button', { name: 'Reagendar', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reintentar visita' })).toHaveCount(0);
  });

  test('una OT pendiente sin fecha tambien se puede reagendar', async ({ page }) => {
    await abrir(page, otEn('PENDIENTE', { id_tecnico: null, fecha_programada: null }));
    await page.getByRole('button', { name: 'Reagendar', exact: true }).click();
    await expect(page.getByRole('dialog').getByText('Fecha actual: Sin fecha')).toBeVisible();
  });

  test('si se anulo un aviso de mantencion, lo informa', async ({ page }) => {
    const registro = await abrir(page, otEn('ASIGNADA'));
    registro.avisosAnulados = 1;
    await page.getByRole('button', { name: 'Reagendar', exact: true }).click();
    const dialogo = await llenar(page);
    await dialogo.getByRole('button', { name: 'Reagendar', exact: true }).click();

    await expect(page.getByText('se anuló porque era para la fecha anterior')).toBeVisible();
  });

  test('si el servidor rechaza, el error queda en el modal y lo escrito no se pierde', async ({ page }) => {
    await abrir(page, otEn('ASIGNADA'));
    await page.route('http://127.0.0.1:3000/api/ordenes/1/reagendar', route =>
      route.fulfill({ status: 400, json: { message: 'No se puede reagendar una OT en estado EN_CURSO', statusCode: 400 } }));
    await page.getByRole('button', { name: 'Reagendar', exact: true }).click();
    const dialogo = await llenar(page, { comentario: 'Llamó' });
    await dialogo.getByRole('button', { name: 'Reagendar', exact: true }).click();

    await expect(dialogo.getByText('No se puede reagendar una OT en estado EN_CURSO')).toBeVisible();
    await expect(dialogo.locator('#reagendar-comentario')).toHaveValue('Llamó');
  });
});

test.describe('armarBloqueHorario: la hora elegida no se corre', () => {
  // Chile cambia de hora en abril y septiembre. El desfase tiene que ser el de
  // la fecha elegida, no el de hoy: reagendar en diciembre para abril dejaba
  // la visita una hora antes. Los esperados no dependen del dia en que corre.
  const zonaOriginal = process.env.TZ;
  test.beforeAll(() => { process.env.TZ = 'America/Santiago'; });
  test.afterAll(() => { process.env.TZ = zonaOriginal; });

  test('una fecha en horario de invierno (UTC-4)', () => {
    expect(armarBloqueHorario('10', '4', '2027', '10:00')).toBe('2027-04-10T14:00:00.000Z');
  });
  test('una fecha en horario de verano (UTC-3)', () => {
    expect(armarBloqueHorario('15', '1', '2027', '10:00')).toBe('2027-01-15T13:00:00.000Z');
  });
  test('un dia que no existe no se convierte en otro', () => {
    expect(armarBloqueHorario('31', '2', '2027', '10:00')).toBeUndefined();
    expect(armarBloqueHorario('0', '5', '2027', '10:00')).toBeUndefined();
  });
  test('si falta un campo no hay fecha', () => {
    expect(armarBloqueHorario('10', '4', '2027', '')).toBeUndefined();
  });
});

test('SC-255: el enlace del CRM sobrevive al login y deja reasignar las OT activas del tecnico', async ({ page }) => {
  const registro = await preparar(page);
  registro.tecnicos = [{ id_usuario: 7, nombre_completo: 'Técnico de prueba' }, { id_usuario: 9, nombre_completo: 'Otro técnico' }];
  let activas = [{ ...ot, id_ot: 1 }, { ...ot, id_ot: 2, estado: 'PENDIENTE_CLIENTE_AUSENTE' }];
  const pedidos: { filtros: string; empresa?: string }[] = [];
  await page.route('http://127.0.0.1:3000/api/ordenes?*', route => {
    pedidos.push({ filtros: new URL(route.request().url()).search, empresa: route.request().headers()['x-empresa-activa'] });
    return route.fulfill({ json: { data: activas, page: 1, limit: 20, total: activas.length } });
  });
  await page.route('http://127.0.0.1:3000/api/ordenes/1/reasignar', route => {
    activas = activas.filter(o => o.id_ot !== 1);
    return route.fallback();
  });

  // Sin sesion: pasa por el login y vuelve a la lista pedida, no al dashboard.
  await page.goto('/admin/ot?activas=1&id_tecnico=7&id_empresa=2');
  await expect(page).toHaveURL(/\/login$/);
  await expect(async () => {
    await page.getByRole('button', { name: 'Mostrar contraseña' }).click();
    await expect(page.getByRole('button', { name: 'Ocultar contraseña' })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 10000 });
  await page.locator('#nombre_usuario').fill('admin.prueba');
  await page.getByLabel('Contraseña', { exact: true }).fill('PruebaLocal123!');
  await page.getByRole('button', { name: 'Ingresar al Sistema' }).click();
  await expect(page).toHaveURL(/activas=1&id_tecnico=7/);

  // La empresa del enlace, no la de la cuenta.
  await expect(page.getByText('Órdenes activas de Técnico de prueba')).toBeVisible();
  expect(pedidos.at(-1)).toMatchObject({ filtros: expect.stringMatching(/id_tecnico=7.*activas=true/), empresa: '2' });

  // Cliente ausente no se puede reasignar: el Controlador lo rechaza.
  const boton = page.getByRole('button', { name: 'Reasignar' });
  await expect(boton).toHaveCount(1);
  await expect(boton).toBeDisabled();
  await expect(page.getByLabel('Reasignar a').getByRole('option')).toHaveText(['Elegir técnico…', 'Otro técnico']);
  await page.getByLabel('Reasignar a').selectOption('9');
  await boton.click();
  await expect(page.getByText('OT #1 reasignada.')).toBeVisible();
  expect(registro.reasignaciones).toEqual([{ id_ot: 1, id_tecnico: 9 }]);
  await expect(boton).toHaveCount(0);

  await page.getByRole('button', { name: 'Ver todas' }).click();
  await expect(page).toHaveURL(/\/admin\/ot$/);
  await expect.poll(() => pedidos.at(-1)?.filtros).not.toContain('activas');
});
