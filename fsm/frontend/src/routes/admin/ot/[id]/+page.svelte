<script lang="ts">
  import Alert from '$lib/components/Alert.svelte';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { page } from '$app/stores';
  import { authStore } from '$lib/stores/auth.store';
  import * as ordenesApi from '$lib/api/ordenes.api';
  import * as notificacionesApi from '$lib/api/notificaciones.api';
  import EstadoBadge from '$lib/components/EstadoBadge.svelte';
  import SemaforoRiesgo from '$lib/components/SemaforoRiesgo.svelte';
  import { nivelDeCliente } from '$lib/utils/riesgo';
  import { urlTransformada } from '$lib/utils/cloudinary';
  import { urlSegura } from '$lib/utils/url';
  import { estadoPotencia, POTENCIA_MINIMA_DBM, POTENCIA_MAXIMA_DBM } from '$lib/utils/potencia';
  import { armarBloqueHorario } from '$lib/utils/bloque-horario';

  let token = '';
  let rol = $state('');
  let userId = $state(0);

  let ot = $state<ordenesApi.OT | null>(null);
  let tecnicos = $state<ordenesApi.Tecnico[]>([]);
  let loading = $state(true);
  let errorMsg = $state('');

  let idTecnicoAsignar = $state('');
  let asignarDia = $state('');
  let asignarMes = $state('');
  let asignarAnio = $state('');
  let asignarHora = $state('');
  let asignando = $state(false);

  const buildBloqueAsignar = () => armarBloqueHorario(asignarDia, asignarMes, asignarAnio, asignarHora);
  let asignarError = $state('');

  let mostrarModalCancelar = $state(false);
  let obsCancelacion = $state('');
  let cancelando = $state(false);
  let cancelarError = $state('');

  let mostrarModalAusente = $state(false);
  let obsAusente = $state('');
  let marcandoAusente = $state(false);
  let ausenteError = $state('');

  let cambiandoEstado = $state(false);

  // CU-50: aviso anticipado de mantencion.
  let plantillasMantencion = $state<notificacionesApi.Plantilla[]>([]);
  let mostrarAviso = $state(false);
  let idPlantillaAviso = $state('');
  let avisoMenos24 = $state(false);
  let avisando = $state(false);
  let avisoError = $state('');
  let avisoHecho = $state<notificacionesApi.AvisoMantencion | null>(null);
  const puedeAvisar = $derived(
    Boolean(ot?.fecha_programada && new Date(ot.fecha_programada) > new Date()) &&
      (rol === 'ADMIN' || rol === 'JEFE_TECNICO'),
  );

  async function abrirAviso() {
    avisoError = '';
    avisoMenos24 = false;
    mostrarAviso = true;
    try {
      plantillasMantencion = (await notificacionesApi.listarPlantillas(token)).filter(
        (p) => p.tipo_evento === 'MANTENCION_PROGRAMADA' && p.activa,
      );
      idPlantillaAviso = plantillasMantencion[0] ? String(plantillasMantencion[0].id_plantilla) : '';
    } catch (err) {
      avisoError = err instanceof Error ? err.message : 'No se pudieron cargar las plantillas';
    }
  }

  async function avisar(inmediato: boolean) {
    if (!idPlantillaAviso) return;
    avisando = true;
    avisoError = '';
    try {
      avisoHecho = await notificacionesApi.programarAvisoMantencion(token, idOT, Number(idPlantillaAviso), inmediato);
      mostrarAviso = false;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al programar el aviso';
      // Excepcion 1 de CU-50: con menos de 24 h se ofrece enviar de inmediato.
      if (msg.includes('menor a 24 horas')) avisoMenos24 = true;
      avisoError = msg;
    } finally {
      avisando = false;
    }
  }

  // CU-56: resolucion a distancia por el jefe tecnico.
  let mostrarModalRemoto = $state(false);
  let obsRemoto = $state('');
  let resolviendoRemoto = $state(false);
  let remotoError = $state('');

  async function resolverRemoto() {
    if (!obsRemoto.trim()) {
      remotoError = 'Anota qué se hizo para resolverla';
      return;
    }
    resolviendoRemoto = true;
    remotoError = '';
    try {
      ot = await ordenesApi.resolverRemoto(token, idOT, obsRemoto.trim());
      mostrarModalRemoto = false;
      obsRemoto = '';
    } catch (err) {
      remotoError = err instanceof Error ? err.message : 'Error al resolver a distancia';
    } finally {
      resolviendoRemoto = false;
    }
  }

  // MOD RF-04: aprobacion del cierre del tecnico.
  let obsAprobacion = $state('');
  let aprobando = $state(false);
  let aprobarError = $state('');
  let mostrarModalRechazo = $state(false);
  let motivoRechazo = $state('');
  let rechazando = $state(false);
  let rechazoError = $state('');

  async function aprobarCierre() {
    aprobando = true;
    aprobarError = '';
    try {
      ot = await ordenesApi.aprobarCierre(token, idOT, obsAprobacion.trim() || undefined);
      obsAprobacion = '';
    } catch (err) {
      aprobarError = err instanceof Error ? err.message : 'Error al aprobar el cierre';
    } finally {
      aprobando = false;
    }
  }

  async function confirmarRechazo() {
    // El tecnico tiene que saber que corregir: mismo minimo que la cancelacion.
    if (motivoRechazo.trim().length < 10) {
      rechazoError = 'El motivo debe tener al menos 10 caracteres';
      return;
    }
    rechazando = true;
    rechazoError = '';
    try {
      ot = await ordenesApi.rechazarCierre(token, idOT, motivoRechazo.trim());
      mostrarModalRechazo = false;
      motivoRechazo = '';
    } catch (err) {
      rechazoError = err instanceof Error ? err.message : 'Error al rechazar el cierre';
    } finally {
      rechazando = false;
    }
  }

  const idOT = $derived(Number($page.params.id ?? 0));

  onMount(() => {
    authStore.checkAuth();
    const state = get(authStore);

    if (!state.isAuthenticated) {
      goto('/login');
      return;
    }
    if (!['ADMIN', 'JEFE_TECNICO', 'TECNICO'].includes(state.usuario?.rol ?? '')) {
      goto('/admin/dashboard');
      return;
    }

    token = state.token ?? '';
    rol = state.usuario?.rol ?? '';
    userId = state.usuario?.userId ?? 0;
    cargarDatos();
  });

  async function cargarDatos() {
    loading = true;
    errorMsg = '';
    try {
      ot = await ordenesApi.obtenerOT(token, idOT);
      if (rol !== 'TECNICO') {
        tecnicos = await ordenesApi.listarTecnicos(token);
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Error al cargar OT';
    } finally {
      loading = false;
    }
  }

  async function asignarTecnico() {
    if (!idTecnicoAsignar) {
      asignarError = 'Seleccione un técnico';
      return;
    }
    asignando = true;
    asignarError = '';
    try {
      ot = await ordenesApi.asignarTecnico(token, idOT, {
        id_tecnico: +idTecnicoAsignar,
        bloque_horario: buildBloqueAsignar(),
      });
    } catch (err) {
      asignarError = err instanceof Error ? err.message : 'Error al asignar';
    } finally {
      asignando = false;
    }
  }

  async function cambiarEstado(nuevoEstado: string) {
    cambiandoEstado = true;
    try {
      ot = await ordenesApi.actualizarEstado(token, idOT, nuevoEstado);
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Error al actualizar estado';
    } finally {
      cambiandoEstado = false;
    }
  }

  async function confirmarCancelacion() {
    if (obsCancelacion.trim().length < 10) {
      cancelarError = 'El motivo debe tener al menos 10 caracteres';
      return;
    }
    cancelando = true;
    cancelarError = '';
    try {
      ot = await ordenesApi.actualizarEstado(token, idOT, 'CANCELADA', obsCancelacion);
      mostrarModalCancelar = false;
      obsCancelacion = '';
    } catch (err) {
      cancelarError = err instanceof Error ? err.message : 'Error al cancelar';
    } finally {
      cancelando = false;
    }
  }

  async function confirmarClienteAusente() {
    if (obsAusente.trim().length < 10) {
      ausenteError = 'La observación debe tener al menos 10 caracteres';
      return;
    }
    marcandoAusente = true;
    ausenteError = '';
    try {
      ot = await ordenesApi.actualizarEstado(
        token,
        idOT,
        'PENDIENTE_CLIENTE_AUSENTE',
        undefined,
        obsAusente,
      );
      mostrarModalAusente = false;
      obsAusente = '';
    } catch (err) {
      ausenteError = err instanceof Error ? err.message : 'Error al marcar cliente ausente';
    } finally {
      marcandoAusente = false;
    }
  }

  // SC-228: el jefe tecnico mueve la fecha de la visita.
  let mostrarModalReagendar = $state(false);
  let reagendarDia = $state('');
  let reagendarMes = $state('');
  let reagendarAnio = $state('');
  let reagendarHora = $state('');
  let motivoReagendar = $state<ordenesApi.MotivoReagendar | ''>('');
  let comentarioReagendar = $state('');
  let reagendando = $state(false);
  let reagendarError = $state('');
  let avisosAnulados = $state(0);

  function cerrarModalReagendar() {
    mostrarModalReagendar = false;
    reagendarError = '';
  }

  async function confirmarReagendar() {
    const fecha = armarBloqueHorario(reagendarDia, reagendarMes, reagendarAnio, reagendarHora);
    const comentario = comentarioReagendar.trim();
    if (!fecha) {
      reagendarError = 'Indique la nueva fecha y hora';
      return;
    }
    if (!motivoReagendar) {
      reagendarError = 'Seleccione el motivo';
      return;
    }
    if (motivoReagendar === 'OTRO' && !comentario) {
      reagendarError = 'Indique el motivo en el comentario';
      return;
    }
    reagendando = true;
    reagendarError = '';
    try {
      const { avisos_anulados, ...actualizada } = await ordenesApi.reagendarOT(token, idOT, {
        fecha_programada: fecha,
        motivo: motivoReagendar,
        ...(comentario && { comentario }),
      });
      ot = actualizada;
      avisosAnulados = avisos_anulados;
      // El aviso que se mostraba era para la fecha anterior.
      if (avisos_anulados > 0) avisoHecho = null;
      mostrarModalReagendar = false;
      reagendarDia = reagendarMes = reagendarAnio = reagendarHora = '';
      motivoReagendar = '';
      comentarioReagendar = '';
    } catch (err) {
      reagendarError = err instanceof Error ? err.message : 'Error al reagendar';
    } finally {
      reagendando = false;
    }
  }

  /**
   * Parte un texto en tramos de texto y de URL para poder renderizar los links
   * sin usar {@html}: las observaciones incluyen lo que escriben los técnicos
   * al cerrar una OT, así que meterlas como HTML sería una vía de inyección.
   */
  function tramos(texto: string): { url: boolean; valor: string }[] {
    return texto
      .split(/(https?:\/\/[^\s]+)/g)
      .filter((t) => t !== '')
      .map((t) => ({ url: /^https?:\/\//.test(t), valor: t }));
  }

  function formatFecha(fecha?: string): string {
    if (!fecha) return '-';
    return new Date(fecha).toLocaleString('es-CL', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  const esMiOT = $derived(ot?.id_tecnico === userId);

  const COLOR_POTENCIA = {
    BAJA: { valor: 'text-red-600', nota: 'text-red-500' },
    ALTA: { valor: 'text-amber-600', nota: 'text-amber-500' },
    OPTIMA: { valor: 'text-green-600', nota: '' },
    SIN_DATO: { valor: 'text-gray-400', nota: '' },
  };

  const nivelPotencia = $derived(estadoPotencia(ot?.potencia_optica_dbm));

  // Lo que el tecnico escribio al cerrar: comentario, datos de la reparacion y
  // detalle de los equipos. Todo vive en `cierre_equipos`.
  const cierre = $derived(ot?.cierre_equipos ?? null);
  const ETIQUETA_RESULTADO: Record<string, string> = {
    RESUELTO: 'Resuelto',
    PARCIAL: 'Parcial',
    SIN_SOLUCION: 'Sin solución',
  };
  const equiposCierre = $derived([
    ...(cierre?.instalados ?? []).map((e) => ({ ...e, grupo: 'Instalado' })),
    ...(cierre?.retirados ?? []).map((e) => ({ ...e, grupo: 'Retirado' })),
    ...(cierre?.faltantes ?? []).map((e) => ({ ...e, grupo: 'No recuperado' })),
  ] as (ordenesApi.EquipoCierre & { grupo: string })[]);
  const hayCierreTecnico = $derived(!!cierre?.comentario || !!cierre?.reparacion || equiposCierre.length > 0);

  // sc-265: el motivo de la cancelacion vive en el historial; `observaciones`
  // conserva lo anotado al crear la OT. El historial viene del mas nuevo al mas
  // viejo, asi que el primero que entra a CANCELADA es la cancelacion vigente.
  const motivoCancelacion = $derived(
    ot?.estado === 'CANCELADA'
      ? (ot.historial?.find((h) => h.estado_nuevo === 'CANCELADA')?.observaciones ?? null)
      : null,
  );
  // Las OT canceladas antes del arreglo tienen el motivo copiado encima de las
  // observaciones: no se muestra dos veces.
  const observacionesOT = $derived(
    ot?.observaciones && ot.observaciones !== motivoCancelacion ? ot.observaciones : null,
  );
</script>

{#if loading}
  <div class="text-center py-12 text-gray-500">Cargando orden de trabajo...</div>
{:else if errorMsg}
  <Alert class="rounded-lg">{errorMsg}</Alert>
{:else if ot}
  <div class="max-w-3xl mx-auto space-y-5">
    <div class="flex items-center gap-3">
      <button onclick={() => goto('/admin/ot')} class="btn-texto text-lg text-slate-400 hover:text-slate-600">&larr;</button>
      <h2 class="text-xl font-bold text-gray-800">Orden de Trabajo #{ot.id_ot}</h2>
    </div>

    <div class="bg-white rounded-xl shadow p-6">
      <div class="flex items-start justify-between mb-4">
        <div class="flex items-center gap-3 flex-wrap">
          <span class="font-medium text-gray-600 text-sm">{ot.tipo_ot}</span>
          <EstadoBadge estado={ot.prioridad} />
          <EstadoBadge estado={ot.estado} />
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
        {#if !ot.cliente && ot.caja_nap}
          <!-- OT del monitoreo: es de una caja, no de un cliente -->
          <div>
            <p class="text-gray-500 text-xs font-medium uppercase mb-0.5">Caja NAP</p>
            <p class="text-gray-900 font-medium">
              {ot.caja_nap.identificador_unico?.replace(/\s*\(\d+\)\s*$/, '') ?? '-'}
            </p>
            <p class="text-gray-500 text-xs">Afecta a varios clientes (ver observaciones)</p>
          </div>
          <div>
            <p class="text-gray-500 text-xs font-medium uppercase mb-0.5">Dónde ir</p>
            {#if ot.caja_nap.latitud}
              <a href={`https://www.google.com/maps?q=${ot.caja_nap.latitud},${ot.caja_nap.longitud}`}
                 target="_blank" rel="noopener"
                 class="btn-texto gap-1.5 hover:underline">
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                     stroke-width="2" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M17.657 16.657L13.414 20.9a2 2 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/>
                  <path stroke-linecap="round" stroke-linejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/>
                </svg>
                Abrir en el mapa
              </a>
            {:else}
              <p class="text-gray-500">La caja no está ubicada en la topología</p>
            {/if}
            {#if ot.caja_nap.zona}<p class="text-gray-500 text-xs mt-0.5">{ot.caja_nap.zona}</p>{/if}
          </div>
        {:else}
          {@const persona = !ot.cliente ? ot.solicitud_integracion : null}
          {@const telefono = ot.cliente?.telefono ?? persona?.telefono}
          <div>
            <!-- La OT de instalacion que pide G8 no tiene cliente todavia: la
                 persona a visitar viene de la solicitud (P0-d). -->
            <p class="text-gray-500 text-xs font-medium uppercase mb-0.5">
              {persona ? 'Solicitud de instalación (CRM)' : 'Cliente'}
            </p>
            <p class="text-gray-900 font-medium">{ot.cliente?.nombre_completo ?? persona?.nombre_completo ?? '-'}</p>
            {#if ot.cliente && nivelDeCliente(ot.cliente) !== 'VERDE'}
              <SemaforoRiesgo nivel={nivelDeCliente(ot.cliente)} />
            {/if}
            <p class="text-gray-500 font-mono text-xs">{ot.cliente?.rut ?? ''}</p>
            {#if telefono}
              <a href={`tel:${telefono}`} class="btn-texto text-xs font-mono">{telefono}</a>
            {/if}
          </div>
          <div>
            <p class="text-gray-500 text-xs font-medium uppercase mb-0.5">Dirección</p>
            <p class="text-gray-900">
              {ot.direccion?.direccion_completa ?? ot.cliente?.direcciones?.[0]?.direccion_completa ?? '-'}
            </p>
            <p class="text-gray-500 text-xs">
              {ot.direccion?.comuna ?? ot.cliente?.direcciones?.[0]?.comuna ?? ''}
            </p>
          </div>
        {/if}
        <div>
          <p class="text-gray-500 text-xs font-medium uppercase mb-0.5">Técnico asignado</p>
          <p class="text-gray-900">{ot.tecnico?.nombre_completo ?? 'Sin asignar'}</p>
        </div>
        <div>
          <p class="text-gray-500 text-xs font-medium uppercase mb-0.5">Fechas</p>
          <p class="text-gray-700">Creación: {formatFecha(ot.fecha_creacion)}</p>
          {#if ot.fecha_programada}
            <p class="text-gray-700">Programada: {formatFecha(ot.fecha_programada)}</p>
          {/if}
          {#if ot.fecha_completada}
            <p class="text-gray-700">Completada: {formatFecha(ot.fecha_completada)}</p>
          {/if}
        </div>
        {#if observacionesOT}
          <div class="sm:col-span-2">
            <p class="text-gray-500 text-xs font-medium uppercase mb-0.5">Observaciones</p>
            <!-- whitespace-pre-line: las OT del monitoreo vienen formateadas
                 con saltos de linea y sin esto quedan como un parrafo ilegible -->
            <p class="text-gray-700 whitespace-pre-line">{#each tramos(observacionesOT) as t}{#if t.url}<a
                  href={t.valor} target="_blank" rel="noopener"
                  class="text-blue-600 hover:text-blue-800 hover:underline cursor-pointer
                         transition-colors duration-200">{t.valor}</a>{:else}{t.valor}{/if}{/each}</p>
          </div>
        {/if}
        {#if ot.estado === 'PENDIENTE_CLIENTE_AUSENTE' && ot.obs_cliente_ausente}
          <div class="sm:col-span-2">
            <p class="text-gray-500 text-xs font-medium uppercase mb-0.5">Cliente ausente</p>
            <p class="text-amber-700">{ot.obs_cliente_ausente}</p>
            {#if ot.antiguedad_dias !== undefined}
              <p class="text-xs text-amber-600 mt-1">Antiguedad: {ot.antiguedad_dias} dias</p>
            {/if}
          </div>
        {/if}
        {#if motivoCancelacion}
          <div class="sm:col-span-2">
            <p class="text-gray-500 text-xs font-medium uppercase mb-0.5">Motivo de cancelación</p>
            <p class="text-red-700 whitespace-pre-line">{motivoCancelacion}</p>
          </div>
        {/if}
      </div>
    </div>

    <!-- Panel de acciones -->
    {#if ot.estado !== 'COMPLETADA' && ot.estado !== 'CANCELADA'}
      <div class="bg-white rounded-xl shadow p-6">
        <h3 class="font-semibold text-gray-700 mb-4">Acciones</h3>

        <!-- CU-50: aviso anticipado a los clientes de la caja. -->
        {#if puedeAvisar}
          <button onclick={abrirAviso} class="btn-texto mb-4 mr-4">Avisar mantención</button>
        {/if}
        {#if avisoHecho}
          <p role="status" class="mb-4 text-sm text-green-700">
            {avisoHecho.estado === 'SIMULADO'
              ? `Aviso enviado a ${avisoHecho.destinatarios} clientes (simulado).`
              : `Aviso programado para el ${new Date(avisoHecho.envio_en).toLocaleString('es-CL')} a ${avisoHecho.destinatarios} clientes.`}
          </p>
        {/if}

        {#if avisosAnulados > 0}
          <p role="status" class="mb-4 text-sm text-amber-800">
            La OT tenía un aviso de mantención programado; se anuló porque era para la fecha anterior. Vuelva a programarlo.
          </p>
        {/if}

        <!-- CU-56: el jefe tecnico puede resolverla sin visita. -->
        {#if (rol === 'ADMIN' || rol === 'JEFE_TECNICO') && ot.estado !== 'PENDIENTE_APROBACION'}
          <button onclick={() => (mostrarModalRemoto = true)} class="btn-texto mb-4">Resolver a distancia</button>
        {/if}

        {#if ot.estado === 'PENDIENTE' && (rol === 'ADMIN' || rol === 'JEFE_TECNICO')}
          <div class="space-y-3">
            <p class="text-sm text-gray-600">Asignar técnico a esta OT:</p>
            <select
              bind:value={idTecnicoAsignar}
              class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">Seleccione técnico</option>
              {#each tecnicos as t}
                <option value={t.id_usuario}>
                  {t.nombre_completo} ({t.ot_activas_hoy} OT activas)
                </option>
              {/each}
            </select>
            <div class="flex items-center gap-1 flex-wrap">
              <input
                type="number" min="1" max="31"
                bind:value={asignarDia}
                placeholder="DD"
                class="w-14 border rounded-lg px-2 py-2 text-sm text-center text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span class="text-gray-400 font-medium">/</span>
              <input
                type="number" min="1" max="12"
                bind:value={asignarMes}
                placeholder="MM"
                class="w-14 border rounded-lg px-2 py-2 text-sm text-center text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span class="text-gray-400 font-medium">/</span>
              <input
                type="number" min="2024" max="2099"
                bind:value={asignarAnio}
                placeholder="AAAA"
                class="w-20 border rounded-lg px-2 py-2 text-sm text-center text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span class="text-gray-400 text-xs ml-1">a las</span>
              <input
                type="time"
                bind:value={asignarHora}
                class="border rounded-lg px-2 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <p class="text-xs text-gray-400 mt-1">Bloque horario opcional (dd/mm/aaaa — hora 24h)</p>
            {#if asignarError}
              <p class="text-red-500 text-sm">{asignarError}</p>
            {/if}
            <button
              onclick={asignarTecnico}
              disabled={asignando}
              class="btn btn-primario"
            >
              {asignando ? 'Asignando...' : 'Asignar técnico'}
            </button>
            <button
              onclick={() => (mostrarModalReagendar = true)}
              class="btn btn-secundario"
            >
              Reagendar
            </button>
          </div>

        {:else if ot.estado === 'ASIGNADA' && (rol === 'ADMIN' || rol === 'JEFE_TECNICO')}
          <div class="flex gap-3 flex-wrap">
            <button
              onclick={() => cambiarEstado('EN_CURSO')}
              disabled={cambiandoEstado}
              class="btn btn-primario"
            >
              Marcar OT en curso
            </button>
            <button
              onclick={() => (mostrarModalCancelar = true)}
              class="btn btn-secundario text-red-800 border-red-300 bg-red-50 hover:bg-red-100"
            >
              Cancelar OT
            </button>
            <button
              onclick={() => (mostrarModalAusente = true)}
              class="btn btn-secundario text-amber-800 border-amber-300 bg-amber-50 hover:bg-amber-100"
            >
              Cliente ausente
            </button>
            <button
              onclick={() => (mostrarModalReagendar = true)}
              class="btn btn-secundario"
            >
              Reagendar
            </button>
          </div>

        {:else if ot.estado === 'ASIGNADA' && rol === 'TECNICO' && esMiOT}
          <div class="flex gap-3 flex-wrap">
            <button
              onclick={() => cambiarEstado('EN_CURSO')}
              disabled={cambiandoEstado}
              class="btn btn-primario"
            >
              Iniciar trabajo
            </button>
            <button
              onclick={() => (mostrarModalAusente = true)}
              class="btn btn-secundario text-amber-800 border-amber-300 bg-amber-50 hover:bg-amber-100"
            >
              Cliente ausente
            </button>
          </div>

        {:else if ot.estado === 'ASIGNADA' && rol === 'TECNICO'}
          <p class="text-sm text-gray-500">Esta OT está asignada a otro técnico.</p>

        {:else if ot.estado === 'EN_CURSO' && rol === 'TECNICO' && esMiOT}
          <div class="flex gap-3 flex-wrap">
            <button
              onclick={() => goto(`/terreno/cerrar/${ot!.id_ot}`)}
              class="btn btn-exito"
            >
              Ir a cerrar OT
            </button>
            <button
              onclick={() => (mostrarModalAusente = true)}
              class="btn btn-secundario text-amber-800 border-amber-300 bg-amber-50 hover:bg-amber-100"
            >
              Cliente ausente
            </button>
          </div>

        {:else if ot.estado === 'EN_CURSO' && rol === 'TECNICO'}
          <p class="text-sm text-gray-500">Esta OT está asignada a otro técnico.</p>

        {:else if ot.estado === 'PENDIENTE_APROBACION' && (rol === 'ADMIN' || rol === 'JEFE_TECNICO')}
          <!-- MOD RF-04: la evidencia, los materiales y la llamada del cierre
               estan en esta misma pantalla, mas abajo. -->
          <div class="space-y-3">
            <p class="text-sm text-gray-700">
              El técnico cerró esta OT y espera su aprobación. Revise la evidencia, los materiales y la llamada antes de decidir.
            </p>
            <label for="obs-aprobacion" class="block text-xs font-medium text-gray-600">
              Observación de la aprobación (opcional)
            </label>
            <textarea
              id="obs-aprobacion"
              bind:value={obsAprobacion}
              rows={2}
              maxlength={500}
              class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-green-500 resize-none"
            ></textarea>
            {#if aprobarError}
              <p class="text-red-500 text-sm">{aprobarError}</p>
            {/if}
            <div class="flex gap-3 flex-wrap">
              <button onclick={aprobarCierre} disabled={aprobando} class="btn btn-exito">
                {aprobando ? 'Aprobando...' : 'Aprobar cierre'}
              </button>
              <button
                onclick={() => (mostrarModalRechazo = true)}
                class="btn btn-secundario text-red-800 border-red-300 bg-red-50 hover:bg-red-100"
              >
                Rechazar cierre
              </button>
            </div>
          </div>

        {:else if ot.estado === 'PENDIENTE_APROBACION'}
          <p class="text-sm text-gray-500">El cierre de esta OT espera la aprobación del jefe técnico.</p>

        {:else if ot.estado === 'EN_CURSO' && (rol === 'ADMIN' || rol === 'JEFE_TECNICO')}
          <div class="flex gap-3 flex-wrap">
            <button
              onclick={() => (mostrarModalCancelar = true)}
              class="btn btn-secundario text-red-800 border-red-300 bg-red-50 hover:bg-red-100"
            >
              Cancelar OT
            </button>
            <button
              onclick={() => (mostrarModalAusente = true)}
              class="btn btn-secundario text-amber-800 border-amber-300 bg-amber-50 hover:bg-amber-100"
            >
              Cliente ausente
            </button>
          </div>

        {:else if ot.estado === 'PENDIENTE_CLIENTE_AUSENTE'}
          {#if rol === 'ADMIN' || rol === 'JEFE_TECNICO' || ot.id_tecnico === userId}
            <div class="flex gap-3 flex-wrap">
              {#if rol === 'ADMIN' || rol === 'JEFE_TECNICO'}
                <!-- SC-228: el jefe reagenda con fecha nueva; reintentar dejaba la fecha vencida. -->
                <button onclick={() => (mostrarModalReagendar = true)} class="btn btn-primario">
                  Reagendar
                </button>
              {:else}
                <button
                  onclick={() => cambiarEstado('ASIGNADA')}
                  disabled={cambiandoEstado}
                  class="btn btn-primario"
                >
                  {cambiandoEstado ? 'Reintentando...' : 'Reintentar visita'}
                </button>
              {/if}
              {#if rol === 'ADMIN' || rol === 'JEFE_TECNICO'}
                <button
                  onclick={() => (mostrarModalCancelar = true)}
                  class="btn btn-secundario text-red-800 border-red-300 bg-red-50 hover:bg-red-100"
                >
                  Cancelar OT
                </button>
              {/if}
            </div>
            <p class="text-xs text-gray-400 mt-3">
              {rol === 'ADMIN' || rol === 'JEFE_TECNICO'
                ? 'Reagendar devuelve la OT a ASIGNADA con el mismo técnico y la nueva fecha.'
                : 'Reintentar devuelve la OT a ASIGNADA con el mismo técnico y limpia la observación de cliente ausente.'}
            </p>
          {:else}
            <p class="text-sm text-gray-500">
              OT pendiente por cliente ausente. Solo el técnico asignado o un administrador puede reintentarla o cancelarla.
            </p>
          {/if}
        {/if}
      </div>
    {:else}
      <div class="bg-gray-50 border border-gray-200 rounded-xl px-5 py-4 text-sm text-gray-500">
        Esta OT se encuentra en estado final: <strong>{ot.estado}</strong>. No hay acciones disponibles.
      </div>
    {/if}

    <!-- Galería de fotos -->
    {#if ot.fotos && ot.fotos.length > 0}
      <div class="bg-white rounded-xl shadow p-6">
        <h3 class="font-semibold text-gray-700 mb-4">Galería de evidencia</h3>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {#each ot.fotos as foto, indice (foto.id_foto)}
            {@const enlace = urlSegura(foto.url_cloudinary)}
            {@const alt = `Evidencia ${indice + 1} de la OT #${ot.id_ot}`}
            {#snippet miniatura()}
              <!-- El <img> mide 384 px de ancho como maximo; se pide el doble
                   para pantallas de densidad alta. Servir el original de 2 a 4 MB
                   que sube el tecnico desde el telefono es lo que corrige M12. -->
              <img
                src={urlTransformada(foto.url_cloudinary, { ancho: 768, alto: 384, modo: 'fill' })}
                {alt}
                loading="lazy"
                class="w-full h-48 object-cover rounded-lg shadow-sm hover:opacity-90 transition-opacity"
              />
            {/snippet}
            <!-- Solo se enlaza una URL https (ver urlSegura). Si no pasa, la foto
                 se sigue viendo, pero sin enlace. -->
            {#if enlace}
              <a href={enlace} target="_blank" rel="noopener noreferrer">{@render miniatura()}</a>
            {:else}
              {@render miniatura()}
            {/if}
          {/each}
        </div>
      </div>
    {:else}
      <div class="bg-white rounded-xl shadow p-6">
        <h3 class="font-semibold text-gray-700 mb-2">Galería de evidencia</h3>
        <p class="text-sm text-gray-400">Sin fotografías de evidencia registradas.</p>
      </div>
    {/if}

    <!-- Cierre del técnico: lo que escribió al cerrar -->
    {#if hayCierreTecnico && cierre}
      <section class="bg-white rounded-xl shadow p-6 space-y-4">
        <h3 class="font-semibold text-gray-700">Cierre del técnico</h3>

        {#if cierre.comentario}
          <div>
            <p class="text-gray-500 text-xs font-medium uppercase mb-0.5">Comentarios</p>
            <p class="text-sm text-gray-800 whitespace-pre-line">{cierre.comentario}</p>
          </div>
        {/if}

        {#if cierre.reparacion}
          <dl class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div>
              <dt class="text-gray-500 text-xs font-medium uppercase mb-0.5">Falla encontrada</dt>
              <dd class="text-gray-800 whitespace-pre-line">{cierre.reparacion.falla_reportada}</dd>
            </div>
            <div>
              <dt class="text-gray-500 text-xs font-medium uppercase mb-0.5">Solución aplicada</dt>
              <dd class="text-gray-800 whitespace-pre-line">{cierre.reparacion.solucion_aplicada}</dd>
            </div>
            <div>
              <dt class="text-gray-500 text-xs font-medium uppercase mb-0.5">Resultado</dt>
              <dd class="text-gray-800">{ETIQUETA_RESULTADO[cierre.reparacion.resultado] ?? cierre.reparacion.resultado}</dd>
            </div>
          </dl>
        {/if}

        {#if equiposCierre.length > 0}
          <div>
            <p class="text-gray-500 text-xs font-medium uppercase mb-2">Equipos</p>
            <ul class="divide-y divide-gray-100 text-sm">
              {#each equiposCierre as e, i (i)}
                <li class="py-2">
                  <p class="text-gray-900">
                    <span class="font-mono">{e.numero_serie}</span>
                    <span class="text-gray-500"> · {e.grupo}</span>
                    {#if e.diagnostico}<span class="text-gray-500"> · {e.diagnostico}</span>{/if}
                  </p>
                  {#if e.observacion_estado_fisico}
                    <p class="text-gray-600 text-xs mt-0.5">Estado físico: {e.observacion_estado_fisico}</p>
                  {/if}
                  {#if e.motivo}
                    <p class="text-gray-600 text-xs mt-0.5">Motivo: {e.motivo}</p>
                  {/if}
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      </section>
    {/if}

    <!-- Materiales utilizados -->
    <div class="bg-white rounded-xl shadow p-6">
      <h3 class="font-semibold text-gray-700 mb-4">Materiales utilizados</h3>
      {#if ot.materiales && ot.materiales.length > 0}
        <table class="w-full text-sm">
          <thead>
            <tr class="border-b border-gray-200">
              <th class="text-left py-2 px-3 text-gray-600 font-medium">Equipo</th>
              <th class="text-left py-2 px-3 text-gray-600 font-medium">Categoría</th>
              <th class="text-right py-2 px-3 text-gray-600 font-medium">Cantidad</th>
            </tr>
          </thead>
          <tbody>
            {#each ot.materiales as mat (mat.id_uso)}
              <tr class="border-b border-gray-100">
                <td class="py-2 px-3 text-gray-900">{mat.tipo_equipo?.nombre ?? '-'}</td>
                <td class="py-2 px-3 text-gray-500">{mat.tipo_equipo?.categoria ?? '-'}</td>
                <td class="py-2 px-3 text-right text-gray-900">{mat.cantidad}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {:else}
        <p class="text-sm text-gray-400">Sin materiales registrados.</p>
      {/if}
    </div>

    <!-- Potencia óptica medida -->
    <div class="bg-white rounded-xl shadow p-6">
      <h3 class="font-semibold text-gray-700 mb-4">Potencia óptica medida</h3>
      {#if nivelPotencia !== 'SIN_DATO'}
        <p class="text-2xl font-bold {COLOR_POTENCIA[nivelPotencia].valor}">
          {ot.potencia_optica_dbm} dBm
        </p>
        {#if nivelPotencia === 'BAJA'}
          <p class="text-xs {COLOR_POTENCIA.BAJA.nota} mt-1">
            Potencia baja (por debajo de {POTENCIA_MINIMA_DBM} dBm)
          </p>
        {:else if nivelPotencia === 'ALTA'}
          <p class="text-xs {COLOR_POTENCIA.ALTA.nota} mt-1">
            Potencia alta (por encima de {POTENCIA_MAXIMA_DBM} dBm)
          </p>
        {/if}
      {:else}
        <p class="text-sm text-gray-400">Sin medición de potencia óptica registrada.</p>
      {/if}
    </div>

    <!-- Llamada de cortesía -->
    <div class="bg-white rounded-xl shadow p-6">
      <h3 class="font-semibold text-gray-700 mb-4">Llamada de cortesía</h3>
      {#if ot.llamada}
        <div class="flex items-center gap-3">
          <span
            class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium {ot.llamada
              .resultado === 'CONFORME'
              ? 'bg-green-100 text-green-800'
              : 'bg-red-100 text-red-800'}"
          >
            {ot.llamada.resultado}
          </span>
          <span class="text-xs text-gray-400">
            {new Date(ot.llamada.fecha_llamada).toLocaleString('es-CL')}
          </span>
        </div>
        {#if ot.llamada.observaciones}
          <p class="text-sm text-gray-600 mt-2">{ot.llamada.observaciones}</p>
        {/if}
      {:else}
        <p class="text-sm text-gray-400">Sin llamada de cortesía registrada.</p>
      {/if}
    </div>

    <!-- Historial -->
    {#if ot.historial && ot.historial.length > 0}
      <div class="bg-white rounded-xl shadow p-6">
        <h3 class="font-semibold text-gray-700 mb-4">Historial de estados</h3>
        <div class="space-y-3">
          {#each ot.historial as h}
            <div class="flex gap-3">
              <div class="flex flex-col items-center">
                <div class="w-2.5 h-2.5 rounded-full bg-blue-400 mt-1 flex-shrink-0"></div>
                <div class="w-px flex-1 bg-gray-200 mt-1"></div>
              </div>
              <div class="pb-3">
                <div class="flex items-center gap-2 flex-wrap">
                  {#if h.estado_anterior}
                    <EstadoBadge estado={h.estado_anterior} size="sm" />
                    <span class="text-gray-400 text-xs">&rarr;</span>
                  {/if}
                  {#if h.estado_nuevo}
                  <EstadoBadge estado={h.estado_nuevo} size="sm" />
                  {/if}
                  <span class="text-gray-400 text-xs">{formatFecha(h.fecha_hora)}</span>
                </div>
                {#if h.observaciones}
                  <p class="text-xs text-gray-500 mt-1">{h.observaciones}</p>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  </div>
{/if}

<!-- Modal reagendar (SC-228) -->
{#if mostrarModalReagendar}
  <div class="fixed inset-0 bg-black/40 flex items-center justify-center z-50" role="dialog" aria-modal="true" aria-labelledby="titulo-reagendar">
    <div class="bg-white rounded-xl shadow-xl p-6 w-full max-w-md mx-4 space-y-3">
      <h3 id="titulo-reagendar" class="font-semibold text-gray-800">Reagendar OT #{ot?.id_ot}</h3>
      <p class="text-sm text-gray-600">
        Fecha actual: {ot?.fecha_programada ? formatFecha(ot.fecha_programada) : 'Sin fecha'}
      </p>
      <fieldset>
        <legend class="block text-sm font-medium text-gray-700 mb-2">Nueva fecha</legend>
        <div class="flex items-center gap-1 flex-wrap">
          <input id="reagendar-dia" aria-label="Día" type="number" min="1" max="31" bind:value={reagendarDia} placeholder="DD"
            class="w-14 border rounded-lg px-2 py-2 text-sm text-center text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500" />
          <span class="text-gray-400 font-medium">/</span>
          <input id="reagendar-mes" aria-label="Mes" type="number" min="1" max="12" bind:value={reagendarMes} placeholder="MM"
            class="w-14 border rounded-lg px-2 py-2 text-sm text-center text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500" />
          <span class="text-gray-400 font-medium">/</span>
          <input id="reagendar-anio" aria-label="Año" type="number" min="2024" max="2099" bind:value={reagendarAnio} placeholder="AAAA"
            class="w-20 border rounded-lg px-2 py-2 text-sm text-center text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500" />
          <span class="text-gray-400 text-xs ml-1">a las</span>
          <input id="reagendar-hora" aria-label="Hora" type="time" bind:value={reagendarHora}
            class="border rounded-lg px-2 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500" />
        </div>
      </fieldset>
      <label class="block text-sm font-medium text-gray-700" for="reagendar-motivo">Motivo</label>
      <select id="reagendar-motivo" bind:value={motivoReagendar}
        class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500">
        <option value="">Seleccione motivo</option>
        {#each Object.entries(ordenesApi.MOTIVOS_REAGENDAR) as [valor, texto] (valor)}
          <option value={valor}>{texto}</option>
        {/each}
      </select>
      <label class="block text-sm font-medium text-gray-700" for="reagendar-comentario">
        Comentario <span class="text-gray-400 text-xs">{motivoReagendar === 'OTRO' ? '(obligatorio)' : '(opcional)'}</span>
      </label>
      <textarea id="reagendar-comentario" bind:value={comentarioReagendar} rows={3} maxlength={500}
        class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
        placeholder="Ej: El cliente llamó y no estará el jueves"></textarea>
      {#if reagendarError}
        <p class="text-red-500 text-sm">{reagendarError}</p>
      {/if}
      <div class="flex gap-3">
        <button onclick={cerrarModalReagendar} class="flex-1 btn btn-secundario text-sm">Volver</button>
        <button onclick={confirmarReagendar} disabled={reagendando} class="flex-1 btn btn-primario text-sm">
          {reagendando ? 'Reagendando...' : 'Reagendar'}
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- Modal cliente ausente -->
{#if mostrarModalAusente}
  <div
    class="fixed inset-0 bg-black/40 flex items-center justify-center z-50"
    role="dialog"
    aria-modal="true"
  >
    <div class="bg-white rounded-xl shadow-xl p-6 w-full max-w-md mx-4">
      <h3 class="font-semibold text-gray-800 mb-3">Cliente ausente OT #{ot?.id_ot}</h3>
      <p class="text-sm text-gray-600 mb-4">Indique la observación de la visita fallida:</p>
      <textarea
        bind:value={obsAusente}
        rows={4}
        maxlength={500}
        class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-amber-400 resize-none"
        placeholder="Ej: Cliente no responde en domicilio ni teléfono..."
      ></textarea>
      {#if ausenteError}
        <p class="text-red-500 text-sm mt-2">{ausenteError}</p>
      {/if}
      <div class="flex gap-3 mt-4">
        <button
          onclick={() => { mostrarModalAusente = false; ausenteError = ''; }}
          class="flex-1 btn btn-secundario text-sm"
        >
          Volver
        </button>
        <button
          onclick={confirmarClienteAusente}
          disabled={marcandoAusente}
          class="btn btn-bloque flex-1 bg-amber-500 text-white shadow-sm hover:bg-amber-600 focus-visible:ring-amber-500 text-sm"
        >
          {marcandoAusente ? 'Marcando...' : 'Marcar ausente'}
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- Modal aviso de mantencion (CU-50) -->
{#if mostrarAviso}
  <div class="fixed inset-0 bg-black/40 flex items-center justify-center z-50" role="dialog" aria-modal="true" aria-labelledby="titulo-aviso">
    <div class="bg-white rounded-xl shadow-xl p-6 w-full max-w-md mx-4 space-y-3">
      <h3 id="titulo-aviso" class="font-semibold text-gray-800">Avisar la mantención de la OT #{ot?.id_ot}</h3>
      <p class="text-sm text-gray-600">
        Se avisa a los clientes de la caja NAP 24 horas antes de la intervención. El envío queda registrado como simulado mientras no haya proveedor de mensajería.
      </p>
      <label class="block text-xs font-medium text-gray-600">Plantilla
        <select bind:value={idPlantillaAviso} class="mt-1 w-full border rounded-lg px-3 py-2 text-sm bg-white">
          {#each plantillasMantencion as p (p.id_plantilla)}
            <option value={String(p.id_plantilla)}>{p.canal} · {p.contenido_texto?.slice(0, 40)}</option>
          {:else}
            <option value="">No hay plantillas de mantención programada</option>
          {/each}
        </select>
      </label>
      {#if avisoError}<p class="text-sm text-amber-800">{avisoError}</p>{/if}
      <div class="flex gap-3">
        <button onclick={() => (mostrarAviso = false)} class="flex-1 btn btn-secundario text-sm">Volver</button>
        {#if avisoMenos24}
          <button onclick={() => avisar(true)} disabled={avisando} class="flex-1 btn btn-peligro text-sm">Enviar de inmediato</button>
        {:else}
          <button onclick={() => avisar(false)} disabled={avisando || !idPlantillaAviso} class="flex-1 btn btn-primario text-sm">Programar aviso</button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<!-- Modal resolver a distancia (CU-56) -->
{#if mostrarModalRemoto}
  <div class="fixed inset-0 bg-black/40 flex items-center justify-center z-50" role="dialog" aria-modal="true" aria-labelledby="titulo-remoto">
    <div class="bg-white rounded-xl shadow-xl p-6 w-full max-w-md mx-4 space-y-3">
      <h3 id="titulo-remoto" class="font-semibold text-gray-800">Resolver la OT #{ot?.id_ot} a distancia</h3>
      <p class="text-sm text-gray-600">La OT queda completada sin visita ni fotos, como resuelta remotamente.</p>
      {#if ot?.fotos?.length}
        <p class="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2">
          Esta OT tiene fotografías adjuntas, lo que sugiere que hubo visita presencial. ¿Confirmas que la resolución fue remota?
        </p>
      {/if}
      <label for="obs-remoto" class="block text-xs font-medium text-gray-600">Qué se hizo</label>
      <textarea id="obs-remoto" bind:value={obsRemoto} rows={3} maxlength={1000} class="w-full border rounded-lg px-3 py-2 text-sm resize-none"></textarea>
      {#if remotoError}<p class="text-red-500 text-sm">{remotoError}</p>{/if}
      <div class="flex gap-3">
        <button onclick={() => (mostrarModalRemoto = false)} class="flex-1 btn btn-secundario text-sm">Volver</button>
        <button onclick={resolverRemoto} disabled={resolviendoRemoto} class="flex-1 btn btn-exito text-sm">
          {resolviendoRemoto ? 'Guardando...' : 'Marcar resuelta'}
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- Modal rechazar cierre (MOD RF-04) -->
{#if mostrarModalRechazo}
  <div
    class="fixed inset-0 bg-black/40 flex items-center justify-center z-50"
    role="dialog"
    aria-modal="true"
    aria-labelledby="titulo-rechazo"
  >
    <div class="bg-white rounded-xl shadow-xl p-6 w-full max-w-md mx-4">
      <h3 id="titulo-rechazo" class="font-semibold text-gray-800 mb-3">Rechazar el cierre de la OT #{ot?.id_ot}</h3>
      <p class="text-sm text-gray-600 mb-4">
        La OT vuelve al técnico en curso. El motivo le queda en el historial para que sepa qué corregir.
      </p>
      <label for="motivo-rechazo" class="block text-xs font-medium text-gray-600 mb-1">Motivo del rechazo</label>
      <textarea
        id="motivo-rechazo"
        bind:value={motivoRechazo}
        rows={4}
        maxlength={500}
        class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-red-400 resize-none"
        placeholder="Qué falta o qué hay que corregir..."
      ></textarea>
      {#if rechazoError}
        <p class="text-red-500 text-sm mt-2">{rechazoError}</p>
      {/if}
      <div class="flex gap-3 mt-4">
        <button
          onclick={() => { mostrarModalRechazo = false; rechazoError = ''; }}
          class="flex-1 btn btn-secundario text-sm"
        >
          Volver
        </button>
        <button
          onclick={confirmarRechazo}
          disabled={rechazando}
          class="btn btn-peligro btn-bloque flex-1 text-sm"
        >
          {rechazando ? 'Rechazando...' : 'Rechazar y devolver al técnico'}
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- Modal cancelar -->
{#if mostrarModalCancelar}
  <div
    class="fixed inset-0 bg-black/40 flex items-center justify-center z-50"
    role="dialog"
    aria-modal="true"
  >
    <div class="bg-white rounded-xl shadow-xl p-6 w-full max-w-md mx-4">
      <h3 class="font-semibold text-gray-800 mb-3">Cancelar OT #{ot?.id_ot}</h3>
      <p class="text-sm text-gray-600 mb-4">Indique el motivo de cancelación (mínimo 10 caracteres):</p>
      <textarea
        bind:value={obsCancelacion}
        rows={4}
        maxlength={500}
        class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-red-400 resize-none"
        placeholder="Motivo de cancelación..."
      ></textarea>
      {#if cancelarError}
        <p class="text-red-500 text-sm mt-2">{cancelarError}</p>
      {/if}
      <div class="flex gap-3 mt-4">
        <button
          onclick={() => { mostrarModalCancelar = false; cancelarError = ''; }}
          class="flex-1 btn btn-secundario text-sm"
        >
          Volver
        </button>
        <button
          onclick={confirmarCancelacion}
          disabled={cancelando}
          class="btn btn-peligro btn-bloque flex-1 text-sm"
        >
          {cancelando ? 'Cancelando...' : 'Confirmar cancelación'}
        </button>
      </div>
    </div>
  </div>
{/if}
