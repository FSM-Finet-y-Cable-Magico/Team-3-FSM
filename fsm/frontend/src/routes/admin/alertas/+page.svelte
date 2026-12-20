<script lang="ts">
  import { formatearRut } from '$lib/utils/rut';
  import Alert from '$lib/components/Alert.svelte';
  // Panel de alertas de red para el JEFE_TECNICO.
  // CU-13 (potencia), CU-52/53 (sin señal), CU-17 (caja caída), CU-15 (críticos
  // por NAP), CU-16 (candidatas a preventiva).
  //
  // La vista separa INCIDENTES (una causa que afecta a muchos clientes) de las
  // alertas por cliente, porque la acción es distinta: el incidente se despacha
  // una vez y resuelve a todos; la individual es una visita por cliente.
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { authStore } from '$lib/stores/auth.store';
  import {
    listarAlertas, obtenerResumenAlertas, revisarAlerta, evaluarAlertas, obtenerFacetas,
    detalleAlerta, confirmarCaja, listarCajas, generarOt,
    type Alerta, type ResumenAlertas, type Facetas, type DetalleAlerta,
    type Afectado, type CajaOpcion,
  } from '$lib/api/alertas.api';
  import {
    destinatariosDeAlerta, notificarAlerta, listarPlantillas, obtenerOpciones,
    type Destinatarios, type ResumenEnvio, type Plantilla, type OpcionesNotificacion,
  } from '$lib/api/notificaciones.api';

  let resumen = $state<ResumenAlertas | null>(null);
  let facetas = $state<Facetas | null>(null);
  let alertas = $state<Alerta[]>([]);
  let cargando = $state(true);
  let evaluando = $state(false);
  let error = $state('');
  let filtroTipo = $state('');
  let filtroZona = $state('');
  let filtroCaja = $state('');
  let verResueltas = $state(false);
  let expandida = $state<number | null>(null);
  // Detalle de afectados de una alerta agregada, cargado a demanda.
  let detalleAbierto = $state<number | null>(null);
  let detalle = $state<DetalleAlerta | null>(null);
  let cargandoDetalle = $state(false);

  // Selección para revisar en lote: con 143 alertas de potencia, marcarlas de a
  // una es inviable.
  let seleccion = $state<Set<number>>(new Set());

  // Confirmación de caja en terreno (CU-20).
  let confirmando = $state<Afectado | null>(null);
  let cajasOpciones = $state<CajaOpcion[]>([]);
  let cajaElegida = $state<string>('');
  let buscaCaja = $state('');

  // RF-42: aviso a los clientes afectados. El Controlador estaba completo
  // --destinatarios, plantillas, envio, tiempo estimado-- y faltaba el boton.
  //
  // El aviso se mira antes de mandarlo: alcanzar a decenas de personas de una
  // vez no se deshace, y el endpoint de destinatarios existe justamente para
  // eso. Por eso son dos pasos y no uno.
  let avisando = $state<Alerta | null>(null);
  let aviso = $state<Destinatarios | null>(null);
  let cargandoAviso = $state(false);
  let plantillas = $state<Plantilla[]>([]);
  let opcionesNotif = $state<OpcionesNotificacion | null>(null);
  let plantillaElegida = $state<number | ''>('');
  let tiempoEstimado = $state('');
  let enviandoAviso = $state(false);
  let resumenEnvio = $state<ResumenEnvio | null>(null);
  let errorAviso = $state('');

  const aAvisar = $derived(
    aviso?.destinatarios.filter((d) => d.contactable && !d.ya_avisado) ?? [],
  );
  const sinContacto = $derived(aviso?.destinatarios.filter((d) => !d.contactable) ?? []);
  const yaAvisados = $derived(aviso?.destinatarios.filter((d) => d.ya_avisado) ?? []);

  // Modal de revisión (reemplaza al prompt() del navegador).
  let modalAbierto = $state(false);
  let modalTexto = $state('');
  let modalObjetivo = $state<Alerta[]>([]);
  let inputModal = $state<HTMLTextAreaElement | null>(null);

  const token = () => get(authStore).token ?? '';

  // --- RF-42: aviso a clientes afectados -----------------------------------

  async function abrirAviso(a: Alerta) {
    avisando = a;
    aviso = null;
    resumenEnvio = null;
    errorAviso = '';
    plantillaElegida = '';
    tiempoEstimado = '';
    cargandoAviso = true;
    try {
      const [d, p, o] = await Promise.all([
        destinatariosDeAlerta(token(), a.id_alerta),
        listarPlantillas(token()),
        obtenerOpciones(token()),
      ]);
      aviso = d;
      // Solo las activas: mandar con una desactivada lo rechaza el Controlador.
      plantillas = p.filter((x) => x.activa);
      opcionesNotif = o;
    } catch (e) {
      errorAviso = e instanceof Error ? e.message : 'No se pudo leer a quiénes alcanza el aviso';
    } finally {
      cargandoAviso = false;
    }
  }

  function cerrarAviso() {
    if (enviandoAviso) return;
    avisando = null;
    aviso = null;
    resumenEnvio = null;
    errorAviso = '';
  }

  async function confirmarAviso() {
    if (!avisando || plantillaElegida === '' || aAvisar.length === 0) return;
    enviandoAviso = true;
    errorAviso = '';
    try {
      resumenEnvio = await notificarAlerta(
        token(),
        avisando.id_alerta,
        Number(plantillaElegida),
        // Lo que se informe en ESTE incidente manda sobre el valor por defecto
        // de la plantilla: dos cortes de la misma caja no duran lo mismo.
        { tiempo_estimado: tiempoEstimado.trim() || undefined },
      );
    } catch (e) {
      errorAviso = e instanceof Error ? e.message : 'No se pudo enviar el aviso';
    } finally {
      enviandoAviso = false;
    }
  }


  const TIPOS: Record<string, { etiqueta: string; agregada: boolean }> = {
    FALLA_OLT:             { etiqueta: 'OLT caída',            agregada: true },
    FALLA_PLACA_OLT:       { etiqueta: 'Placa caída',          agregada: true },
    FALLA_CAJA_NAP:        { etiqueta: 'Caja caída',           agregada: true },
    POTENCIA_DEGRADANDOSE: { etiqueta: 'Preventiva sugerida',  agregada: true },
    SIN_SENAL:             { etiqueta: 'Sin señal',            agregada: false },
    POTENCIA_BAJA:         { etiqueta: 'Señal débil',          agregada: false },
    POTENCIA_ALTA:         { etiqueta: 'Señal excesiva',       agregada: false },
  };

  const SEV: Record<string, { clase: string; punto: string; orden: number }> = {
    CRITICA: { clase: 'bg-red-50 text-red-800 border-red-200',       punto: 'bg-red-500',    orden: 1 },
    ALTA:    { clase: 'bg-orange-50 text-orange-800 border-orange-200', punto: 'bg-orange-500', orden: 2 },
    MEDIA:   { clase: 'bg-amber-50 text-amber-800 border-amber-200',  punto: 'bg-amber-500',  orden: 3 },
    BAJA:    { clase: 'bg-slate-50 text-slate-700 border-slate-200',  punto: 'bg-slate-400',  orden: 4 },
  };
  const sev = (s: string | null) => SEV[s ?? ''] ?? SEV.BAJA;

  async function cargar() {
    cargando = true;
    error = '';
    seleccion = new Set();
    try {
      [resumen, facetas, alertas] = await Promise.all([
        obtenerResumenAlertas(token()),
        obtenerFacetas(token()),
        listarAlertas(token(), {
          tipo: filtroTipo || undefined,
          zona: filtroZona || undefined,
          caja: filtroCaja || undefined,
          resueltas: verResueltas,
          limit: 200,
        }),
      ]);
    } catch (e) {
      error = e instanceof Error ? e.message : 'Error al cargar alertas';
    } finally {
      cargando = false;
    }
  }

  async function reevaluar() {
    evaluando = true;
    try { await evaluarAlertas(token()); await cargar(); }
    catch (e) { error = e instanceof Error ? e.message : 'Error al evaluar'; }
    finally { evaluando = false; }
  }

  function abrirModal(objetivo: Alerta[]) {
    modalObjetivo = objetivo;
    modalTexto = '';
    modalAbierto = true;
    // El foco al textarea para poder escribir sin tocar el mouse.
    setTimeout(() => inputModal?.focus(), 0);
  }

  async function confirmarRevision() {
    const obs = modalTexto.trim() || undefined;
    modalAbierto = false;
    try {
      for (const a of modalObjetivo) await revisarAlerta(token(), a.id_alerta, obs);
      await cargar();
    } catch (e) {
      error = e instanceof Error ? e.message : 'Error al marcar revisada';
    }
  }

  function alTeclado(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    if (modalAbierto) modalAbierto = false;
    else if (confirmando) confirmando = null;
  }

  async function verDetalle(a: Alerta) {
    if (detalleAbierto === a.id_alerta) { detalleAbierto = null; detalle = null; return; }
    detalleAbierto = a.id_alerta;
    detalle = null;
    cargandoDetalle = true;
    try { detalle = await detalleAlerta(token(), a.id_alerta); }
    catch (e) { error = e instanceof Error ? e.message : 'Error al cargar el detalle'; }
    finally { cargandoDetalle = false; }
  }

  /** Un link al mapa si hay coordenada; si no, null. */
  function mapa(a: Alerta): string | null {
    return a.caja?.latitud ? `https://www.google.com/maps?q=${a.caja.latitud},${a.caja.longitud}` : null;
  }

  /**
   * Nombre de la caja, venga de Tomodat o del nombre que usa SmartOLT.
   * El sufijo " (n)" lo agrega nuestro importador para distinguir cajas
   * homónimas del KML: es interno, no va en pantalla.
   */
  function nombreCaja(a: Alerta): string | null {
    const n = a.caja?.identificador_unico ?? a.clave_caja?.split('|')[1] ?? null;
    return n?.replace(/\s*\(\d+\)\s*$/, '').trim() || null;
  }

  let generandoOt = $state<number | null>(null);

  async function despacharOt(a: Alerta) {
    generandoOt = a.id_alerta;
    try {
      const r = await generarOt(token(), a.id_alerta);
      avisoConfirmacion = r.creada
        ? `OT #${r.ot.id_ot} (${r.ot.tipo_ot}) creada${r.clientes ? ` con ${r.clientes} clientes precargados` : ''}.`
        : `${r.motivo ?? 'Ya existía'}: OT #${r.ot.id_ot}.`;
      setTimeout(() => (avisoConfirmacion = ''), 6000);
      await cargar();
    } catch (e) {
      error = e instanceof Error ? e.message : 'Error al generar la OT';
    } finally {
      generandoOt = null;
    }
  }

  async function abrirConfirmacion(f: Afectado) {
    confirmando = f;
    cajaElegida = f.id_caja_nap ? String(f.id_caja_nap) : '';
    buscaCaja = '';
    if (cajasOpciones.length === 0) {
      try { cajasOpciones = await listarCajas(token()); }
      catch (e) { error = e instanceof Error ? e.message : 'Error al cargar las cajas'; }
    }
  }

  async function guardarConfirmacion() {
    if (!confirmando) return;
    const sn = confirmando.numero_serie;
    const id = cajaElegida === 'ninguna' ? null : cajaElegida ? Number(cajaElegida) : null;
    confirmando = null;
    try {
      const r = await confirmarCaja(token(), sn, id);
      if (detalleAbierto != null) {
        const a = alertas.find((x) => x.id_alerta === detalleAbierto);
        if (a) { detalleAbierto = null; await verDetalle(a); }
      }
      error = '';
      avisoConfirmacion = r.propagadas > 0
        ? `Caja confirmada. Se aplicó también a ${r.propagadas} clientes del mismo grupo.`
        : 'Caja confirmada.';
      setTimeout(() => (avisoConfirmacion = ''), 5000);
    } catch (e) {
      error = e instanceof Error ? e.message : 'Error al confirmar la caja';
    }
  }

  let avisoConfirmacion = $state('');

  // Las cajas se filtran en el cliente: son ~900, cabe de sobra en memoria y
  // evita un ida y vuelta por cada tecla.
  const cajasFiltradas = $derived(
    (buscaCaja.trim()
      ? cajasOpciones.filter((c) =>
          (c.identificador_unico ?? '').toLowerCase().includes(buscaCaja.trim().toLowerCase()))
      : cajasOpciones
    ).slice(0, 100)
  );

  function alternar(id: number) {
    const s = new Set(seleccion);
    if (s.has(id)) s.delete(id); else s.add(id);
    seleccion = s;
  }

  function hace(iso: string): string {
    const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
    if (min < 60) return `hace ${min} min`;
    if (min < 1440) return `hace ${Math.floor(min / 60)} h`;
    return `hace ${Math.floor(min / 1440)} d`;
  }

  const ordenadas = $derived(
    [...alertas].sort((a, b) => sev(a.severidad).orden - sev(b.severidad).orden)
  );
  const incidentes = $derived(ordenadas.filter((a) => TIPOS[a.tipo]?.agregada));
  const porCliente = $derived(ordenadas.filter((a) => !TIPOS[a.tipo]?.agregada));
  const clientesCubiertos = $derived(incidentes.reduce((s, a) => s + (a.afectados ?? 1), 0));
  const seleccionadas = $derived(porCliente.filter((a) => seleccion.has(a.id_alerta)));

  const porSeveridad = $derived(
    ['CRITICA', 'ALTA', 'MEDIA', 'BAJA'].map((s) => ({
      sev: s,
      n: alertas.filter((a) => a.severidad === s).length,
    }))
  );

  onMount(cargar);
</script>

<svelte:window onkeydown={alTeclado} />

<!-- sc-265: lo que se escribio en "¿Qué se encontró?" al revisar la alerta.
     Se guardaba y no se mostraba en ninguna parte. -->
{#snippet resolucion(a: Alerta)}
  {#if a.resuelta && a.observacion_resolucion}
    <p class="mt-1 text-xs text-gray-600 whitespace-pre-line">
      <span class="font-medium text-gray-700">Revisada{a.resuelta_en ? ` ${hace(a.resuelta_en)}` : ''}:</span>
      {a.observacion_resolucion}
    </p>
  {/if}
{/snippet}

<div class="space-y-5">
  <!-- Cabecera -->
  <div class="flex items-start justify-between gap-4 flex-wrap">
    <div>
      <h1 class="text-2xl font-bold text-gray-900">Alertas de red</h1>
      <p class="text-sm text-gray-500 mt-0.5">
        Detección automática sobre las lecturas de SmartOLT.
        {#if resumen}<span class="font-medium text-gray-700">{resumen.total_abiertas} abiertas.</span>{/if}
      </p>
    </div>
    <button
      onclick={reevaluar} disabled={evaluando}
      class="shrink-0 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gray-900 text-white text-sm
             font-medium hover:bg-gray-700 disabled:opacity-50 cursor-pointer transition-colors duration-200
             focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-900"
    >
      <svg class="h-4 w-4 {evaluando ? 'animate-spin' : ''}" viewBox="0 0 24 24" fill="none"
           stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/>
      </svg>
      {evaluando ? 'Evaluando…' : 'Re-evaluar ahora'}
    </button>
  </div>

  <!-- Resumen por severidad: lo que importa es la urgencia, no el tipo -->
  <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
    {#each porSeveridad as s}
      <div class="bg-white rounded-xl border p-4">
        <div class="flex items-center gap-2">
          <span class="h-2.5 w-2.5 rounded-full {sev(s.sev).punto}"></span>
          <p class="text-xs font-medium text-gray-500 uppercase tracking-wide">{s.sev}</p>
        </div>
        <p class="text-2xl font-bold text-gray-900 mt-1">{s.n}</p>
      </div>
    {/each}
  </div>

  <!-- Filtros -->
  <div class="bg-white rounded-xl border p-3 flex flex-wrap items-end gap-3">
    <div>
      <label for="f-tipo" class="block text-xs font-medium text-gray-500 mb-1">Tipo</label>
      <select id="f-tipo" bind:value={filtroTipo} onchange={cargar}
        class="border border-gray-300 rounded-lg px-3 py-1.5 text-sm min-w-44 cursor-pointer
               focus:outline-none focus:ring-2 focus:ring-gray-900">
        <option value="">Todos</option>
        {#each Object.entries(TIPOS) as [valor, t]}
          <option value={valor}>{t.etiqueta}</option>
        {/each}
      </select>
    </div>
    <div>
      <label for="f-zona" class="block text-xs font-medium text-gray-500 mb-1">Zona</label>
      <select id="f-zona" bind:value={filtroZona} onchange={cargar}
        class="border border-gray-300 rounded-lg px-3 py-1.5 text-sm min-w-44 cursor-pointer
               focus:outline-none focus:ring-2 focus:ring-gray-900">
        <option value="">Todas</option>
        {#each facetas?.zonas ?? [] as z}<option value={z.valor}>{z.valor} ({z.n})</option>{/each}
      </select>
    </div>
    <div>
      <label for="f-caja" class="block text-xs font-medium text-gray-500 mb-1">Caja NAP</label>
      <select id="f-caja" bind:value={filtroCaja} onchange={cargar}
        class="border border-gray-300 rounded-lg px-3 py-1.5 text-sm min-w-44 cursor-pointer
               focus:outline-none focus:ring-2 focus:ring-gray-900">
        <option value="">Todas</option>
        {#each facetas?.cajas ?? [] as c}<option value={c.valor}>{c.valor} ({c.n})</option>{/each}
      </select>
    </div>
    <label class="inline-flex items-center gap-2 text-sm text-gray-600 pb-1.5 cursor-pointer">
      <input type="checkbox" bind:checked={verResueltas} onchange={cargar}
             class="rounded border-gray-300 cursor-pointer focus:ring-gray-900" />
      Ver resueltas
    </label>
    {#if filtroTipo || filtroZona || filtroCaja}
      <button onclick={() => { filtroTipo = ''; filtroZona = ''; filtroCaja = ''; cargar(); }}
        class="btn-texto pb-1.5 hover:underline">Limpiar filtros</button>
    {/if}
  </div>

  {#if avisoConfirmacion}
    <div role="status" class="bg-green-50 border border-green-200 text-green-800 text-sm rounded-lg px-4 py-3">
      {avisoConfirmacion}
    </div>
  {/if}

  {#if error}
    <Alert class="rounded-lg text-sm">{error}</Alert>
  {/if}

  {#if cargando}
    <div class="space-y-2" aria-busy="true">
      {#each Array(3) as _}<div class="h-20 bg-gray-100 rounded-xl animate-pulse"></div>{/each}
    </div>
  {:else if ordenadas.length === 0}
    <div class="bg-green-50 border border-green-200 text-green-800 text-sm rounded-xl px-4 py-8 text-center">
      Sin alertas {verResueltas ? 'resueltas' : 'pendientes'} con estos filtros.
    </div>
  {:else}

    <!-- INCIDENTES: una causa, muchos clientes -->
    {#if incidentes.length > 0}
      <section>
        <h2 class="text-sm font-semibold text-gray-900 mb-2">
          Incidentes
          <span class="font-normal text-gray-500">
            — {incidentes.length} {incidentes.length === 1 ? 'causa' : 'causas'} que afectan a {clientesCubiertos} clientes
          </span>
        </h2>
        <div class="space-y-2">
          {#each incidentes as a (a.id_alerta)}
            <article class="bg-white rounded-xl border shadow-sm overflow-hidden">
              <div class="border-l-4 {sev(a.severidad).punto.replace('bg-', 'border-')} p-4">
                <div class="flex items-start justify-between gap-4 flex-wrap">
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2 flex-wrap">
                      <span class="px-2 py-0.5 rounded-md text-xs font-semibold border {sev(a.severidad).clase}">
                        {TIPOS[a.tipo]?.etiqueta ?? a.tipo}
                      </span>
                      <span class="px-2 py-0.5 rounded-md text-xs font-medium bg-gray-100 text-gray-700">
                        {a.afectados ?? 1} clientes
                      </span>
                      <span class="text-xs text-gray-400">{hace(a.creada_en)}</span>
                    </div>
                    <p class="mt-2 font-semibold text-gray-900">{a.mensaje}</p>
                    {@render resolucion(a)}

                    <div class="mt-2 flex items-center gap-3 flex-wrap text-sm">
                      {#if mapa(a)}
                        <a class="btn-texto gap-1.5 hover:underline"
                           href={mapa(a)} target="_blank" rel="noopener">
                          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                               stroke-width="2" aria-hidden="true">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M17.657 16.657L13.414 20.9a2 2 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/>
                            <path stroke-linecap="round" stroke-linejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/>
                          </svg>
                          Ver {nombreCaja(a)} en el mapa
                        </a>
                      {:else if nombreCaja(a)}
                        <span class="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5">
                          Caja {nombreCaja(a)} — sin ubicación en Tomodat
                        </span>
                      {/if}

                      <button onclick={() => verDetalle(a)}
                        class="inline-flex items-center gap-1 text-gray-700 hover:text-gray-900 hover:underline
                               cursor-pointer transition-colors duration-200 focus:outline-none focus:ring-2
                               focus:ring-gray-900 rounded">
                        <svg class="h-4 w-4 transition-transform duration-200 {detalleAbierto === a.id_alerta ? 'rotate-90' : ''}"
                             viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                          <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/>
                        </svg>
                        {detalleAbierto === a.id_alerta ? 'Ocultar' : 'Ver'} los clientes
                      </button>
                    </div>
                  </div>
                  <div class="shrink-0 flex items-center gap-2">
                    {#if a.ot_generada}
                      <span class="px-2.5 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-800
                                   text-xs font-medium" title={`${a.ot_generada.tipo_ot} · ${a.ot_generada.estado}`}>
                        OT #{a.ot_generada.id_ot} despachada
                      </span>
                    {:else if !a.resuelta}
                      <button onclick={() => despacharOt(a)} disabled={generandoOt === a.id_alerta}
                        class="btn btn-primario btn-chico">
                        {generandoOt === a.id_alerta ? 'Generando…' : 'Generar OT'}
                      </button>
                    {/if}
                    {#if !a.resuelta}
                      <!--
                        RF-42: "boton 'Enviar alerta a clientes afectados' en el
                        panel del jefe tecnico". Vive aca y no en la pantalla de
                        Notificaciones porque es aca donde esta parado cuando lo
                        decide; llevarlo alla lo obligaria a salir de la alerta,
                        buscar su numero y volver.
                      -->
                      <button onclick={() => abrirAviso(a)}
                        class="btn btn-secundario btn-chico">
                        Avisar a clientes
                      </button>
                      <button onclick={() => abrirModal([a])}
                        class="btn btn-secundario btn-chico">Revisar</button>
                    {/if}
                  </div>
                </div>
              </div>

              <!-- Detalle: quién está afectado y cómo, para decidir si va una OT -->
              {#if detalleAbierto === a.id_alerta}
                <div class="border-t bg-gray-50 px-4 py-3">
                  {#if cargandoDetalle}
                    <p class="text-sm text-gray-500">Cargando clientes…</p>
                  {:else if detalle}
                    <!-- Los contadores tienen que explicar el "N de M afectadas"
                         del titular. Faltaba el de potencia fuera de rango, que
                         suele ser la mayor parte: sobre la placa 2 de la OLT 2
                         eran 6 caidos y 42 fuera de rango, asi que quien sumaba
                         lo que veia en pantalla daba 27 y el titular decia 44.
                         "Degradandose" NO entra: es la franja preventiva, esos
                         clientes todavia tienen servicio. -->
                    {@const activas = detalle.afectados.filter((f) => !f.inactiva)}
                    {@const sinSenal = activas.filter((f) => f.estado && f.estado !== 'ONLINE').length}
                    {@const fueraDeRango = activas.filter((f) => f.potencia_fuera_de_rango).length}
                    {@const inactivas = detalle.afectados.length - activas.length}
                    <div class="flex gap-4 text-xs text-gray-600 mb-2 flex-wrap">
                      <!-- "en el padron" y no "en la caja": esta lista tambien se
                           abre para alertas de OLT y de placa, que no son cajas. -->
                      <span><strong class="text-gray-900">{detalle.total}</strong> en el padrón</span>
                      <span><strong class="text-red-700">{sinSenal}</strong> sin señal</span>
                      <span><strong class="text-orange-700">{fueraDeRango}</strong> con potencia fuera de rango</span>
                      <span><strong class="text-gray-600">{inactivas}</strong> inactivos (bajas)</span>
                      <span><strong class="text-amber-700">{detalle.degradados}</strong> degradándose</span>
                    </div>
                    <div class="overflow-x-auto rounded-lg border bg-white">
                      <table class="min-w-full text-xs">
                        <thead class="bg-gray-100 text-gray-600 uppercase tracking-wide">
                          <tr>
                            <th scope="col" class="px-2.5 py-1.5 text-left font-semibold">Estado</th>
                            <th scope="col" class="px-2.5 py-1.5 text-left font-semibold">Señal</th>
                            <th scope="col" class="px-2.5 py-1.5 text-left font-semibold">Cliente</th>
                            <th scope="col" class="px-2.5 py-1.5 text-left font-semibold">Dirección</th>
                            <th scope="col" class="px-2.5 py-1.5 text-left font-semibold">Contacto</th>
                            <th scope="col" class="px-2.5 py-1.5 text-left font-semibold">Caja</th>
                          </tr>
                        </thead>
                        <tbody class="divide-y divide-gray-100">
                          {#each detalle.afectados as f}
                            <tr class:bg-red-50={f.estado && f.estado !== 'ONLINE' && !f.inactiva}
                                class:opacity-60={f.inactiva}>
                              <td class="px-2.5 py-1.5 whitespace-nowrap font-medium
                                         {f.inactiva ? 'text-gray-500' : f.estado && f.estado !== 'ONLINE' ? 'text-red-700' : 'text-green-700'}">
                                {f.estado ?? '—'}
                                {#if f.horas_asi != null}
                                  <span class="text-gray-500 font-normal">
                                    · {f.horas_asi >= 48 ? `${Math.floor(f.horas_asi / 24)} d` : `${f.horas_asi} h`}
                                  </span>
                                {/if}
                                {#if f.inactiva}
                                  <span class="ml-1 px-1.5 py-0.5 rounded bg-gray-200 text-gray-600 text-[10px] font-normal"
                                        title="Caída hace más de una semana: probablemente un cliente dado de baja. No cuenta para el incidente.">
                                    inactiva
                                  </span>
                                {/if}
                              </td>
                              <td class="px-2.5 py-1.5 whitespace-nowrap font-mono
                                         {f.potencia_fuera_de_rango ? 'text-red-700 font-semibold' : f.degradandose ? 'text-amber-700' : 'text-gray-600'}">
                                {f.potencia_dbm ?? '—'}{f.potencia_dbm != null ? ' dBm' : ''}
                              </td>
                              <td class="px-2.5 py-1.5 text-gray-900">{f.cliente ?? '—'}</td>
                              <td class="px-2.5 py-1.5 text-gray-600">{f.direccion ?? '—'}</td>
                              <td class="px-2.5 py-1.5 text-gray-500 whitespace-nowrap">
                                {f.telefono ?? (formatearRut(f.rut) || '—')}
                              </td>
                              <!-- CU-20: el dato de caja se puede confirmar en terreno -->
                              <td class="px-2.5 py-1.5 whitespace-nowrap">
                                {#if f.caja_confirmada}
                                  <span class="inline-flex items-center gap-1 text-green-700"
                                        title="Verificada en terreno por una persona">
                                    <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                                         stroke-width="2.5" aria-hidden="true">
                                      <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/>
                                    </svg>
                                    confirmada
                                  </span>
                                {:else}
                                  <button onclick={() => abrirConfirmacion(f)}
                                    class="btn-texto hover:underline">
                                    {f.id_caja_nap ? 'confirmar' : 'asignar'}
                                  </button>
                                {/if}
                              </td>
                            </tr>
                          {/each}
                        </tbody>
                      </table>
                    </div>
                  {/if}
                </div>
              {/if}
            </article>
          {/each}
        </div>
      </section>
    {/if}

    <!-- POR CLIENTE -->
    {#if porCliente.length > 0}
      <section>
        <div class="flex items-center justify-between gap-3 mb-2 flex-wrap">
          <h2 class="text-sm font-semibold text-gray-900">
            Por cliente <span class="font-normal text-gray-500">— {porCliente.length}</span>
          </h2>
          {#if seleccionadas.length > 0}
            <button onclick={() => abrirModal(seleccionadas)}
              class="px-3 py-1.5 rounded-lg bg-gray-900 text-white text-sm font-medium hover:bg-gray-700
                     cursor-pointer transition-colors duration-200 focus:outline-none focus:ring-2
                     focus:ring-offset-2 focus:ring-gray-900">
              Revisar {seleccionadas.length} seleccionadas
            </button>
          {/if}
        </div>

        <div class="bg-white rounded-xl border overflow-x-auto">
          <table class="min-w-full text-sm">
            <thead class="bg-gray-50 text-gray-600 text-xs uppercase tracking-wide">
              <tr>
                <th scope="col" class="relative px-3 py-2.5 w-10">
                  <span class="sr-only">Seleccionar</span>
                </th>
                <th scope="col" class="px-3 py-2.5 text-left font-semibold">Alerta</th>
                <th scope="col" class="px-3 py-2.5 text-left font-semibold">Cliente y dirección</th>
                <th scope="col" class="px-3 py-2.5 text-left font-semibold">Ubicación de red</th>
                <th scope="col" class="px-3 py-2.5 text-left font-semibold">Detectada</th>
                <th scope="col" class="relative px-3 py-2.5"><span class="sr-only">Acciones</span></th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100">
              {#each porCliente as a (a.id_alerta)}
                <tr class="hover:bg-gray-50 transition-colors duration-150 align-top">
                  <td class="px-3 py-3">
                    <input type="checkbox" checked={seleccion.has(a.id_alerta)}
                      onchange={() => alternar(a.id_alerta)}
                      aria-label={`Seleccionar alerta de ${a.registro?.numero_serie ?? a.id_alerta}`}
                      class="rounded border-gray-300 cursor-pointer focus:ring-gray-900" />
                  </td>
                  <td class="px-3 py-3 whitespace-nowrap">
                    <span class="inline-flex items-center gap-1.5">
                      <span class="h-2 w-2 rounded-full {sev(a.severidad).punto}" aria-hidden="true"></span>
                      <span class="font-medium text-gray-900">{TIPOS[a.tipo]?.etiqueta ?? a.tipo}</span>
                    </span>
                    <p class="text-xs text-gray-500 mt-0.5">{a.mensaje}</p>
                    {@render resolucion(a)}
                  </td>

                  <!-- El dato que más se usa: sin truncar, con expansión si es largo -->
                  <td class="px-3 py-3 max-w-md">
                    <p class="font-medium text-gray-900 {expandida === a.id_alerta ? '' : 'line-clamp-2'}">
                      {a.cliente?.nombre_completo ?? a.registro?.nombre_cliente_ext ?? 'Cliente sin identificar'}
                    </p>
                    {#if a.registro?.direccion_cliente_ext}
                      <p class="text-gray-600 {expandida === a.id_alerta ? '' : 'line-clamp-2'}">
                        {a.registro.direccion_cliente_ext}
                      </p>
                    {/if}
                    {#if (a.registro?.direccion_cliente_ext?.length ?? 0) > 60}
                      <button onclick={() => expandida = expandida === a.id_alerta ? null : a.id_alerta}
                        class="text-xs text-blue-600 hover:underline cursor-pointer mt-0.5">
                        {expandida === a.id_alerta ? 'Ver menos' : 'Ver todo'}
                      </button>
                    {/if}
                  </td>

                  <td class="px-3 py-3 whitespace-nowrap text-gray-600">
                    <p>{a.registro?.zona?.replace(/\s+/g, ' ') ?? '—'}</p>
                    {#if nombreCaja(a)}
                      {#if mapa(a)}
                        <a href={mapa(a)} target="_blank" rel="noopener"
                           class="btn-texto hover:underline text-xs mt-0.5">
                          <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                               stroke-width="2" aria-hidden="true">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M17.657 16.657L13.414 20.9a2 2 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/>
                            <path stroke-linecap="round" stroke-linejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/>
                          </svg>
                          {nombreCaja(a)}
                        </a>
                      {:else}
                        <p class="text-xs text-gray-500 mt-0.5" title="La caja no está ubicada en Tomodat">
                          Caja {nombreCaja(a)}
                        </p>
                      {/if}
                    {/if}
                    <p class="text-xs text-gray-400 font-mono mt-0.5">{a.registro?.numero_serie ?? ''}</p>
                  </td>
                  <td class="px-3 py-3 whitespace-nowrap text-gray-500 text-xs">{hace(a.creada_en)}</td>
                  <td class="px-3 py-3 text-right whitespace-nowrap">
                    {#if !a.resuelta}
                      <button onclick={() => abrirModal([a])}
                        class="px-2.5 py-1 rounded-md border border-gray-300 text-xs font-medium
                               hover:bg-gray-100 cursor-pointer transition-colors duration-200
                               focus:outline-none focus:ring-2 focus:ring-gray-900">Revisar</button>
                    {:else}
                      <span class="text-xs text-gray-400">Resuelta</span>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}
  {/if}
</div>

<!-- Modal de revisión -->
{#if modalAbierto}
  <div class="fixed inset-0 z-50 flex items-center justify-center p-4">
    <button class="absolute inset-0 bg-gray-900/50 cursor-default" aria-label="Cerrar"
            onclick={() => modalAbierto = false}></button>
    <div role="dialog" aria-modal="true" aria-labelledby="titulo-modal"
         class="relative bg-white rounded-xl shadow-xl max-w-lg w-full p-5">
      <h3 id="titulo-modal" class="text-lg font-semibold text-gray-900">
        Marcar {modalObjetivo.length === 1 ? 'la alerta' : `${modalObjetivo.length} alertas`} como revisada{modalObjetivo.length === 1 ? '' : 's'}
      </h3>
      <p class="text-sm text-gray-500 mt-1">
        Queda registrado con su usuario y la fecha. No vuelve a levantarse por 24 horas aunque el
        problema siga.
      </p>

      <label for="obs" class="block text-sm font-medium text-gray-700 mt-4 mb-1">
        ¿Qué se encontró? <span class="font-normal text-gray-400">(opcional)</span>
      </label>
      <textarea id="obs" bind:this={inputModal} bind:value={modalTexto} rows="3"
        placeholder="Ej: conector sucio, se limpió en terreno"
        class="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm
               focus:outline-none focus:ring-2 focus:ring-gray-900"></textarea>

      <div class="flex justify-end gap-2 mt-4">
        <button onclick={() => modalAbierto = false}
          class="px-4 py-2 rounded-lg border border-gray-300 text-sm font-medium hover:bg-gray-50
                 cursor-pointer transition-colors duration-200">Cancelar</button>
        <button onclick={confirmarRevision}
          class="px-4 py-2 rounded-lg bg-gray-900 text-white text-sm font-medium hover:bg-gray-700
                 cursor-pointer transition-colors duration-200">Confirmar</button>
      </div>
    </div>
  </div>
{/if}

<!-- CU-20: confirmar en terreno de qué caja cuelga un cliente -->
{#if confirmando}
  <div class="fixed inset-0 z-50 flex items-center justify-center p-4">
    <button class="absolute inset-0 bg-gray-900/50 cursor-default" aria-label="Cerrar"
            onclick={() => confirmando = null}></button>
    <div role="dialog" aria-modal="true" aria-labelledby="titulo-caja"
         class="relative bg-white rounded-xl shadow-xl max-w-lg w-full p-5">
      <h3 id="titulo-caja" class="text-lg font-semibold text-gray-900">Confirmar caja NAP</h3>
      <p class="text-sm text-gray-600 mt-1">
        <strong>{confirmando.cliente ?? confirmando.numero_serie}</strong>
        {#if confirmando.direccion}<span class="text-gray-500"> · {confirmando.direccion}</span>{/if}
      </p>
      <p class="text-xs text-gray-500 mt-1">
        SmartOLT dice <strong>{confirmando.caja ?? 'sin dato'}</strong>. Lo que confirmes queda
        registrado con su usuario y el proceso automático no lo vuelve a tocar.
      </p>

      <label for="busca-caja" class="block text-sm font-medium text-gray-700 mt-4 mb-1">Buscar caja</label>
      <input id="busca-caja" bind:value={buscaCaja} placeholder="NAP 7, CTO 12…"
        class="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mb-2
               focus:outline-none focus:ring-2 focus:ring-gray-900" />

      <label for="sel-caja" class="sr-only">Caja</label>
      <select id="sel-caja" bind:value={cajaElegida} size="7"
        class="w-full border border-gray-300 rounded-lg px-2 py-1 text-sm font-mono
               focus:outline-none focus:ring-2 focus:ring-gray-900">
        <option value="ninguna">— No cuelga de ninguna caja del mapa —</option>
        {#each cajasFiltradas as c}
          <option value={String(c.id_caja_nap)}>{c.identificador_unico}</option>
        {/each}
      </select>
      {#if cajasFiltradas.length === 100}
        <p class="text-xs text-gray-400 mt-1">Mostrando las primeras 100. Afiná la búsqueda.</p>
      {/if}

      <div class="flex justify-end gap-2 mt-4">
        <button onclick={() => confirmando = null}
          class="px-4 py-2 rounded-lg border border-gray-300 text-sm font-medium hover:bg-gray-50
                 cursor-pointer transition-colors duration-200">Cancelar</button>
        <button onclick={guardarConfirmacion} disabled={!cajaElegida}
          class="px-4 py-2 rounded-lg bg-gray-900 text-white text-sm font-medium hover:bg-gray-700
                 disabled:opacity-50 cursor-pointer transition-colors duration-200">Confirmar</button>
      </div>
    </div>
  </div>
{/if}

<!--
  RF-42: el aviso a los clientes afectados.

  Son dos pasos a proposito. Primero se ve a quien alcanza --nombre, telefono,
  y quien queda fuera y por que-- y recien despues se elige con que plantilla y
  se confirma. Avisarle a decenas de personas de una vez no se deshace, y el
  endpoint de destinatarios existe justamente para poder mirar antes.
-->
{#if avisando}
  <div class="fixed inset-0 z-50 flex items-center justify-center p-4">
    <button class="absolute inset-0 bg-gray-900/50 cursor-default" aria-label="Cerrar" onclick={cerrarAviso}></button>
    <div class="relative flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-xl"
         role="dialog" aria-modal="true" aria-labelledby="titulo-aviso">
      <div class="flex items-start justify-between gap-3 border-b border-gray-100 px-5 py-4">
        <div>
          <h3 id="titulo-aviso" class="font-semibold text-gray-900">Avisar a clientes afectados</h3>
          <p class="mt-0.5 text-sm text-gray-600">
            {TIPOS[avisando.tipo]?.etiqueta ?? avisando.tipo}
            {#if avisando.clave_caja}· caja {avisando.clave_caja.split('|')[1]}{/if}
          </p>
        </div>
        <button onclick={cerrarAviso} class="btn-texto justify-center min-h-11 min-w-11 text-gray-400 hover:text-gray-600" aria-label="Cerrar">
          <svg class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="flex-1 overflow-y-auto px-5 py-4">
        {#if cargandoAviso}
          <p class="py-8 text-center text-sm text-gray-500">Viendo a quiénes alcanza…</p>
        {:else if resumenEnvio}
          <!-- Paso 3: qué pasó realmente. -->
          <div class="rounded-xl border border-green-200 bg-green-50 px-4 py-3">
            <p class="font-semibold text-green-900">
              {resumenEnvio.enviadas} {resumenEnvio.enviadas === 1 ? 'aviso registrado' : 'avisos registrados'}
            </p>
            <ul class="mt-2 space-y-0.5 text-sm text-green-900">
              <li>Alcanzados por el incidente: {resumenEnvio.destinatarios}</li>
              {#if resumenEnvio.ya_avisados > 0}<li>Ya avisados antes, no se repitió: {resumenEnvio.ya_avisados}</li>{/if}
              {#if resumenEnvio.sin_contacto > 0}<li>Sin teléfono ni correo: {resumenEnvio.sin_contacto}</li>{/if}
              <li>Canal: {resumenEnvio.canal}</li>
              {#if resumenEnvio.tiempo_estimado}<li>Se informó una demora de {resumenEnvio.tiempo_estimado}</li>{/if}
            </ul>
            {#if resumenEnvio.simulado}
              <p class="mt-2 text-sm font-medium text-amber-800">
                Envío simulado: queda registrado en el sistema, pero al cliente no le llegó nada.
              </p>
            {/if}
          </div>
        {:else if aviso}
          {#if !aviso.es_agregada}
            <p class="mb-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm text-blue-900">
              Esta alerta no es una falla de caja, placa ni OLT. Revise la lista antes de avisar: puede que estos clientes todavía tengan servicio.
            </p>
          {/if}

          <!-- Paso 1: a quién alcanza. -->
          <div class="grid grid-cols-3 gap-3 text-center">
            <div class="rounded-xl border border-gray-200 px-3 py-2.5">
              <p class="text-xl font-semibold text-gray-900">{aAvisar.length}</p>
              <p class="text-xs text-gray-600">se les avisa</p>
            </div>
            <div class="rounded-xl border border-gray-200 px-3 py-2.5">
              <p class="text-xl font-semibold text-gray-900">{sinContacto.length}</p>
              <p class="text-xs text-gray-600">sin contacto</p>
            </div>
            <div class="rounded-xl border border-gray-200 px-3 py-2.5">
              <p class="text-xl font-semibold text-gray-900">{yaAvisados.length}</p>
              <p class="text-xs text-gray-600">ya avisados</p>
            </div>
          </div>

          <div class="mt-3 max-h-56 overflow-y-auto rounded-xl border border-gray-200">
            <table class="w-full text-sm">
              <caption class="sr-only">Clientes que recibirían el aviso</caption>
              <tbody class="divide-y divide-gray-100">
                {#each aviso.destinatarios as d (d.numero_serie)}
                  <tr class={d.contactable && !d.ya_avisado ? '' : 'text-gray-400'}>
                    <td class="px-3 py-2">{d.nombre ?? 'Cliente sin identificar'}</td>
                    <td class="px-3 py-2 text-gray-500">{d.telefono ?? d.email ?? '—'}</td>
                    <td class="px-3 py-2 text-right text-xs">
                      {#if d.ya_avisado}ya avisado
                      {:else if !d.contactable}sin contacto
                      {:else}se le avisa{/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>

          <!-- Paso 2: con qué se le avisa. -->
          <label for="plantilla-aviso" class="mt-4 block text-sm font-medium text-gray-700">Plantilla</label>
          <select id="plantilla-aviso" bind:value={plantillaElegida}
            class="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500">
            <option value="">Elegir…</option>
            {#each plantillas as p (p.id_plantilla)}
              <option value={p.id_plantilla}>{p.tipo_evento ?? 'General'} · {p.canal}</option>
            {/each}
          </select>
          {#if plantillas.length === 0}
            <p class="mt-1 text-sm text-amber-800">
              No hay plantillas activas. Se crean en Notificaciones.
            </p>
          {/if}

          <label for="tiempo-aviso" class="mt-3 block text-sm font-medium text-gray-700">
            Demora estimada de este incidente <span class="font-normal text-gray-500">(opcional)</span>
          </label>
          <input id="tiempo-aviso" bind:value={tiempoEstimado} placeholder="Ej: 2 a 4 horas"
            class="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500" />
          <p class="mt-1 text-xs text-gray-500">
            Reemplaza a la de la plantilla: dos cortes de la misma caja no duran lo mismo.
          </p>

          {#if opcionesNotif && !opcionesNotif.envio_real_disponible}
            <p class="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
              No hay proveedor de SMS ni correo conectado: el aviso queda
              registrado en el sistema, pero al cliente no le llega nada.
            </p>
          {/if}
        {/if}

        {#if errorAviso}
          <p class="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800" role="alert">
            {errorAviso}
          </p>
        {/if}
      </div>

      <div class="flex justify-end gap-2 border-t border-gray-100 px-5 py-4">
        {#if resumenEnvio}
          <button class="btn btn-primario" onclick={cerrarAviso}>Cerrar</button>
        {:else}
          <button class="btn btn-secundario" onclick={cerrarAviso} disabled={enviandoAviso}>Cancelar</button>
          <button class="btn btn-primario"
            disabled={enviandoAviso || plantillaElegida === '' || aAvisar.length === 0}
            onclick={confirmarAviso}>
            {#if enviandoAviso}
              Avisando…
            {:else if aAvisar.length === 0}
              No hay a quién avisar
            {:else}
              Avisar a {aAvisar.length} {aAvisar.length === 1 ? 'cliente' : 'clientes'}
            {/if}
          </button>
        {/if}
      </div>
    </div>
  </div>
{/if}
