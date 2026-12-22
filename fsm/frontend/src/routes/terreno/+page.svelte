<script lang="ts">
  import SemaforoRiesgo from '$lib/components/SemaforoRiesgo.svelte';
  import { nivelDeCliente } from '$lib/utils/riesgo';
  import Alert from '$lib/components/Alert.svelte';
  import Spinner from '$lib/components/Spinner.svelte';
  import Cargando from '$lib/components/Cargando.svelte';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { authStore } from '$lib/stores/auth.store';
  import * as ordenesApi from '$lib/api/ordenes.api';
  import EstadoBadge from '$lib/components/EstadoBadge.svelte';
  import HistorialClienteTecnico from '$lib/components/HistorialClienteTecnico.svelte';

  let token = '';
  let nombreTecnico = $state('');
  let historialClienteId = $state<number | null>(null);

  let ots = $state<ordenesApi.OT[]>([]);
  let totalDia = $state(0);
  let loading = $state(true);
  let errorMsg = $state('');
  let iniciando = $state<number | null>(null);
  let marcandoAusente = $state<number | null>(null);
  let reintentando = $state<number | null>(null);

  // El filtro de "mi dia" (activas + completadas hoy) ya lo aplica el
  // backend via ?mi_dia=true (M11): el servidor solo devuelve lo que esta
  // vista necesita, en vez de traer hasta 100 OT y descartar la mayoria
  // aca, que es justo el costo mas caro sobre red celular.
  //
  // La fecha no viaja: el dia lo resuelve el Controlador en la zona de
  // operacion de FiNet. Calcularlo aca ataba la jornada al reloj del telefono
  // y ademas se congelaba al montar, asi que una sesion abierta cruzando la
  // medianoche seguia pidiendo el dia anterior.
  const TERMINADAS = ['COMPLETADA', 'PENDIENTE_APROBACION'];

  const resumen = $derived({
    total: ots.length,
    // MOD RF-04: lo que el tecnico ya cerro cuenta como hecho aunque el jefe
    // tecnico todavia no lo apruebe. Para el no queda nada pendiente ahi.
    completadas: ots.filter((o) => TERMINADAS.includes(o.estado)).length,
    pendientes: ots.filter((o) => !TERMINADAS.includes(o.estado)).length,
  });

  const fechaFormateada = $derived(
    new Date().toLocaleDateString('es-CL', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }),
  );

  onMount(() => {
    authStore.checkAuth();
    const state = get(authStore);

    if (!state.isAuthenticated) {
      goto('/login');
      return;
    }
    if (state.usuario?.rol !== 'TECNICO') {
      goto('/admin/dashboard');
      return;
    }

    token = state.token ?? '';
    nombreTecnico = state.usuario?.nombre_usuario ?? '';
    cargarOTs();
  });

  async function cargarOTs() {
    loading = true;
    errorMsg = '';
    try {
      const result = await ordenesApi.listarOT(token, { mi_dia: true, limit: 30 });
      ots = result.data;
      // La vista de terreno no pagina. Si el dia trae mas OT que el limite, hay
      // que decirlo en vez de recortar en silencio.
      totalDia = result.total;
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Error al cargar órdenes';
    } finally {
      loading = false;
    }
  }

  async function iniciarTrabajo(idOT: number) {
    iniciando = idOT;
    errorMsg = '';
    try {
      await ordenesApi.actualizarEstado(token, idOT, 'EN_CURSO');
      await cargarOTs();
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Error al iniciar trabajo';
    } finally {
      iniciando = null;
    }
  }

  // El Controlador exige un minimo para la observacion de cliente ausente.
  // Antes se pedia con window.prompt: el dialogo nativo no dice cuanto falta,
  // no se puede escribir comodo en un telefono y, si el tecnico ponia menos
  // de lo exigido, lo escrito se perdia y solo quedaba un error en rojo.
  const MIN_OBS_AUSENTE = 10;

  let ausenteOT = $state<number | null>(null);
  let obsAusente = $state('');
  const faltanCaracteres = $derived(Math.max(0, MIN_OBS_AUSENTE - obsAusente.trim().length));

  function abrirAusente(idOT: number) {
    ausenteOT = idOT;
    obsAusente = '';
    errorMsg = '';
  }

  function cerrarAusente() {
    // No se cierra mientras se esta enviando: lo escrito se perderia.
    if (marcandoAusente !== null) return;
    ausenteOT = null;
    obsAusente = '';
  }

  async function confirmarAusente() {
    if (ausenteOT === null || faltanCaracteres > 0) return;
    marcandoAusente = ausenteOT;
    errorMsg = '';
    try {
      await ordenesApi.actualizarEstado(
        token,
        ausenteOT,
        'PENDIENTE_CLIENTE_AUSENTE',
        undefined,
        obsAusente.trim(),
      );
      marcandoAusente = null;
      cerrarAusente();
      await cargarOTs();
    } catch (err) {
      // Se deja la hoja abierta con el texto puesto: si falla la red en
      // terreno, volver a escribirlo es lo ultimo que se necesita.
      errorMsg = err instanceof Error ? err.message : 'Error al marcar cliente ausente';
    } finally {
      marcandoAusente = null;
    }
  }

  function alTeclado(e: KeyboardEvent) {
    if (e.key === 'Escape' && ausenteOT !== null) cerrarAusente();
  }

  async function reintentarVisita(idOT: number) {
    reintentando = idOT;
    errorMsg = '';
    try {
      await ordenesApi.actualizarEstado(token, idOT, 'ASIGNADA');
      await cargarOTs();
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Error al reintentar la visita';
    } finally {
      reintentando = null;
    }
  }

  function cerrarSesion() {
    authStore.logout();
  }
</script>

<svelte:window onkeydown={alTeclado} />

<div class="min-h-screen bg-gray-50 flex flex-col">
  <!-- Header fijo -->
  <header class="bg-slate-900 text-white px-4 py-3 sticky top-0 z-10 shadow-lg">
    <div class="flex items-center justify-between">
      <div>
        <div class="flex items-center gap-2 mb-0.5">
          <img src="/logo_finet.png?v=2" alt="FiNet" class="h-5 w-auto" />
          <span class="text-sm font-semibold text-slate-100">{nombreTecnico}</span>
        </div>
        <p class="text-xs text-slate-400 capitalize">{fechaFormateada}</p>
      </div>
      <button
        onclick={cerrarSesion}
        class="flex items-center justify-center gap-1.5 min-h-11 cursor-pointer text-xs text-slate-300 hover:text-red-400 border border-slate-700 hover:border-red-500 px-3 py-1.5 rounded-lg transition-colors"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
        </svg>
        Salir
      </button>
    </div>
  </header>

  <main class="flex-1 px-4 py-5 space-y-4">
    {#if errorMsg && ausenteOT === null}
      <Alert class="rounded-xl text-sm">
        {errorMsg}
      </Alert>
    {/if}

    <!-- Resumen del día -->
    <div class="grid grid-cols-3 gap-3">
      <div class="bg-white rounded-xl shadow-sm border border-slate-100 p-3 text-center">
        <p class="text-2xl font-bold text-slate-800">{resumen.total}</p>
        <p class="text-xs text-slate-500 mt-0.5">Total</p>
      </div>
      <div class="bg-white rounded-xl shadow-sm border border-slate-100 p-3 text-center">
        <p class="text-2xl font-bold text-green-600">{resumen.completadas}</p>
        <p class="text-xs text-slate-500 mt-0.5">Completadas</p>
      </div>
      <div class="bg-white rounded-xl shadow-sm border border-slate-100 p-3 text-center">
        <p class="text-2xl font-bold text-blue-600">{resumen.pendientes}</p>
        <p class="text-xs text-slate-500 mt-0.5">Pendientes</p>
      </div>
    </div>

    <!-- Lista de OT -->
    {#if loading}
      <Cargando mensaje="Cargando órdenes..." class="bg-white rounded-xl shadow-sm border border-slate-100 p-8 text-center" spinnerClass="h-8 w-8 text-blue-500 mx-auto mb-3" mensajeClass="text-slate-400 text-sm" />
    {:else if ots.length === 0}
      <div class="bg-white rounded-xl shadow-sm border border-slate-100 p-8 text-center">
        <svg class="w-12 h-12 text-slate-200 mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5">
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
        </svg>
        <!-- Texto literal de la Excepcion 1 de CU-11. -->
        <p class="text-slate-400 text-sm">No tiene órdenes de trabajo asignadas para hoy.</p>
      </div>
    {:else}
      {#if totalDia > ots.length}
        <div class="bg-amber-50 border border-amber-200 text-amber-800 px-4 py-3 rounded-xl text-sm">
          Mostrando {ots.length} de {totalDia} órdenes del día. Contacta a tu jefe técnico si
          falta alguna.
        </div>
      {/if}
      <div class="space-y-3">
        {#each ots as ot}
          <div class="bg-white rounded-xl shadow-sm border border-slate-100 overflow-hidden">
            <div class="p-4">
              <!-- Badges -->
              <div class="flex items-center gap-2 flex-wrap mb-2">
                <!-- CU-11 pide el ID de la OT entre los campos de la tarjeta. -->
                <span class="text-xs font-bold text-slate-500 tabular-nums">#{ot.id_ot}</span>
                <span class="text-xs font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-full">
                  {ot.tipo_ot}
                </span>
                <EstadoBadge estado={ot.prioridad} />
                <EstadoBadge estado={ot.estado} />
                <!-- MOD RF-32: el tecnico ve el nivel antes de la visita. VERDE no se muestra. -->
                {#if nivelDeCliente(ot.cliente) !== 'VERDE'}
                  <SemaforoRiesgo nivel={nivelDeCliente(ot.cliente)} />
                {/if}
              </div>

              <!-- Cliente y dirección. La OT de instalacion que pide G8 no tiene
                   cliente todavia: la persona a visitar viene de la solicitud. -->
              <p class="font-semibold text-slate-800 text-base">
                {ot.cliente?.nombre_completo ?? ot.solicitud_integracion?.nombre_completo ?? '-'}
              </p>
              <p class="text-sm text-slate-500 mt-0.5">
                {ot.direccion?.direccion_completa ?? '-'}, {ot.direccion?.comuna ?? ''}
              </p>
              {#if ot.solicitud_integracion?.telefono}
                <a
                  href={`tel:${ot.solicitud_integracion.telefono}`}
                  class="btn-texto mt-1 min-h-11 gap-1.5"
                >
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                  </svg>
                  Llamar {ot.solicitud_integracion.telefono}
                </a>
              {/if}

              <!-- sc-265: lo que se anoto al crear la OT (indicaciones del jefe,
                   del ticket, el reclamo de la llamada de cortesia o los
                   afectados del monitoreo). Es para el tecnico y no lo veia. -->
              {#if ot.observaciones}
                <div class="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                  <p class="text-xs font-medium uppercase text-slate-500">Observaciones</p>
                  <p class="text-sm text-slate-700 whitespace-pre-line break-words">{ot.observaciones}</p>
                </div>
              {/if}

              <!-- MOD RF-04: si el jefe tecnico rechazo el cierre, el motivo. -->
              {#if ot.estado === 'EN_CURSO' && ot.historial?.[0]?.observaciones}
                <p class="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
                  {ot.historial[0].observaciones}
                </p>
              {/if}

              <!-- Bloque horario -->
              {#if ot.fecha_programada}
                <p class="text-xs text-slate-400 mt-1">
                  Programada: {new Date(ot.fecha_programada).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </p>
              {/if}

              <!-- SC-260: en toda OT con cliente que el tecnico aun no termina. La
                   ruta solo responde para esas, asi que en las demas no se ofrece. -->
              {#if ot.cliente?.id_cliente && ![...TERMINADAS, 'CANCELADA'].includes(ot.estado)}
                <button
                  onclick={() => historialClienteId = ot.cliente?.id_cliente ?? null}
                  class="btn-texto mt-2 min-h-11 gap-1.5 text-orange-700 hover:text-orange-900 focus-visible:ring-orange-500"
                >
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                  Ver historial del cliente
                </button>
              {/if}
            </div>

            <!-- Acciones -->
            {#if ot.estado === 'ASIGNADA'}
              <div class="px-4 pb-4 space-y-2">
                <button
                  onclick={() => iniciarTrabajo(ot.id_ot)}
                  disabled={iniciando === ot.id_ot}
                  class="btn btn-primario btn-bloque btn-grande"
                >
                  {#if iniciando === ot.id_ot}
                    <Spinner class="h-5 w-5" />
                    Iniciando...
                  {:else}
                    <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
                      <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    Iniciar trabajo
                  {/if}
                </button>
                <button
                  onclick={() => abrirAusente(ot.id_ot)}
                  disabled={marcandoAusente === ot.id_ot}
                  class="btn btn-bloque btn-grande bg-amber-100 text-amber-800 hover:bg-amber-200 focus-visible:ring-amber-500 disabled:opacity-50"
                >
                  {marcandoAusente === ot.id_ot ? 'Marcando...' : 'Cliente ausente'}
                </button>
              </div>
            {:else if ot.estado === 'EN_CURSO'}
              <div class="px-4 pb-4 space-y-2">
                <button
                  onclick={() => goto(`/terreno/cerrar/${ot.id_ot}`)}
                  class="btn btn-exito btn-bloque btn-grande"
                >
                  <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                  Cerrar OT
                </button>
                <button
                  onclick={() => abrirAusente(ot.id_ot)}
                  disabled={marcandoAusente === ot.id_ot}
                  class="btn btn-bloque btn-grande bg-amber-100 text-amber-800 hover:bg-amber-200 focus-visible:ring-amber-500 disabled:opacity-50"
                >
                  {marcandoAusente === ot.id_ot ? 'Marcando...' : 'Cliente ausente'}
                </button>
              </div>
            {:else if ot.estado === 'PENDIENTE_CLIENTE_AUSENTE'}
              <div class="px-4 pb-4 space-y-2">
                <div class="w-full bg-amber-50 text-amber-700 font-semibold py-3 rounded-xl text-sm text-center border border-amber-200">
                  Cliente ausente
                </div>
                <button
                  onclick={() => reintentarVisita(ot.id_ot)}
                  disabled={reintentando === ot.id_ot}
                  class="btn btn-primario btn-bloque btn-grande"
                >
                  {reintentando === ot.id_ot ? 'Reintentando...' : 'Reintentar visita'}
                </button>
              </div>
            {:else if ot.estado === 'PENDIENTE_APROBACION'}
              <div class="px-4 pb-4">
                <div class="w-full bg-teal-50 text-teal-700 font-semibold py-3 rounded-xl text-sm text-center border border-teal-200">
                  Cerrada · espera aprobación
                </div>
              </div>
            {:else if ot.estado === 'COMPLETADA'}
              <div class="px-4 pb-4">
                <div class="w-full bg-green-50 text-green-700 font-semibold py-3 rounded-xl text-sm text-center border border-green-200">
                  Completada
                </div>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </main>
</div>

<!-- Bottom sheet: historial del cliente (SC-260) -->
{#if historialClienteId !== null}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="fixed inset-0 z-50" onclick={() => historialClienteId = null}>
    <div class="absolute inset-0 bg-black/50" aria-hidden="true"></div>
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="absolute bottom-0 left-0 right-0 bg-white rounded-t-2xl max-h-[85vh] flex flex-col"
      onclick={(e: MouseEvent) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      aria-labelledby="titulo-historial-cliente"
    >
      <div class="flex items-center justify-between px-4 py-3 border-b border-slate-100 flex-shrink-0">
        <h3 id="titulo-historial-cliente" class="font-semibold text-slate-800">Historial del cliente</h3>
        <button
          onclick={() => historialClienteId = null}
          class="btn-texto justify-center min-h-11 min-w-11 text-slate-400 hover:text-slate-600"
          aria-label="Cerrar"
        >
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div class="overflow-y-auto flex-1 p-4">
        <HistorialClienteTecnico id_cliente={historialClienteId} />
      </div>
    </div>
  </div>
{/if}

<!-- Hoja de cliente ausente: reemplaza al window.prompt -->
{#if ausenteOT !== null}
  <div class="fixed inset-0 z-50">
    <button
      class="absolute inset-0 bg-black/50 cursor-default"
      aria-label="Cerrar"
      onclick={cerrarAusente}
    ></button>
    <div
      class="absolute bottom-0 left-0 right-0 bg-white rounded-t-2xl max-h-[90vh] flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-labelledby="titulo-ausente"
    >
      <div class="flex items-center justify-between px-4 py-3 border-b border-slate-100 flex-shrink-0">
        <h3 id="titulo-ausente" class="font-semibold text-slate-800">Cliente ausente</h3>
        <button
          onclick={cerrarAusente}
          class="btn-texto justify-center min-h-11 min-w-11 text-slate-400 hover:text-slate-600"
          aria-label="Cerrar"
        >
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="overflow-y-auto flex-1 p-4 space-y-3">
        <label for="obs-ausente" class="block text-sm font-medium text-slate-700">
          Describa qué pasó en la visita
        </label>
        <!-- svelte-ignore a11y_autofocus -->
        <textarea
          id="obs-ausente"
          bind:value={obsAusente}
          rows="4"
          autofocus
          placeholder="Ej: se tocó el timbre tres veces y no hubo respuesta"
          aria-describedby="ayuda-ausente"
          class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-base text-slate-900
                 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500
                 focus:border-amber-500 transition-shadow duration-150"
        ></textarea>
        <p
          id="ayuda-ausente"
          aria-live="polite"
          class="text-sm {faltanCaracteres > 0 ? 'text-amber-700' : 'text-green-700'}"
        >
          {#if faltanCaracteres > 0}
            {faltanCaracteres === 1 ? 'Falta 1 carácter' : `Faltan ${faltanCaracteres} caracteres`}
          {:else}
            Listo para registrar
          {/if}
        </p>

        {#if errorMsg}
          <Alert>{errorMsg}</Alert>
        {/if}

        <button
          onclick={confirmarAusente}
          disabled={faltanCaracteres > 0 || marcandoAusente !== null}
          class="btn btn-bloque btn-grande bg-amber-500 text-white shadow-sm
                 hover:bg-amber-600 active:bg-amber-700 focus-visible:ring-amber-500"
        >
          {#if marcandoAusente !== null}
            <Spinner class="h-5 w-5" />
            Registrando...
          {:else}
            Registrar cliente ausente
          {/if}
        </button>
      </div>
    </div>
  </div>
{/if}
