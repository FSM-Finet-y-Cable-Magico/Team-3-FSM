<script lang="ts">
  import * as notificacionesApi from '$lib/api/notificaciones.api';
  import { onMount, onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { goto } from '$app/navigation';
  import { io, type Socket } from 'socket.io-client';
  import { API_URL } from '$lib/api/config.js';
  import { authStore } from '$lib/stores/auth.store';
  import { dashboardStore } from '$lib/stores/dashboard.store';
  import type { IndicadoresDashboard } from '$lib/api/dashboard.api';
  import StatCard from '$lib/components/StatCard.svelte';
  import TecnicoCard from '$lib/components/TecnicoCard.svelte';
  import {
    ICONO_CLOCK,
    ICONO_LIGHTNING,
    ICONO_CHECK,
    ICONO_EXCLAM,
    ICONO_USERS,
    ICONO_DESKTOP,
    ICONO_HOURGLASS,
    ICONO_TICKET,
  } from '$lib/components/iconos-statcard';

  const ICONO_REFRESH = `<svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>`;

  let token = '';
  let rol = $state('');
  let actualizando = $state(false);
  let indicadores = $state<IndicadoresDashboard | null>(null);
  // SC-242: un backend sin este dato (despliegue a medias) muestra 0, no rompe.
  const tk = $derived(indicadores?.tickets_abiertos ?? { total: 0, sla_vencido: 0 });
  let isLoading = $state(true);
  let ultimaActualizacion = $state<Date | null>(null);
  let socket: Socket | null = null;
  let intervalo: ReturnType<typeof setInterval> | null = null;
  let unsubDashboard: (() => void) | null = null;
  // Bandera de cancelacion (#45, m1 de #24). `inicializarDashboard` tiene dos
  // llamadas a la API antes de crear el socket, y cada una arrastra su
  // preflight de CORS: son cuatro viajes al backend durante los cuales el
  // usuario puede irse del dashboard. Si eso pasa, `onDestroy` ya corrio con
  // `socket` todavia en null y su `disconnect()` no desconecta nada; sin esta
  // bandera la promesa resuelve despues y crea una conexion huerfana, que se
  // lleva consigo el listener de `dashboard_update` y el setInterval de 60 s.
  let destruido = false;

  const tiempoDesdeActualizacion = $derived(() => {
    if (!ultimaActualizacion) return 'nunca';
    const diff = Math.floor((Date.now() - ultimaActualizacion.getTime()) / 1000);
    if (diff < 60) return 'hace un momento';
    return `hace ${Math.floor(diff / 60)} min`;
  });

  const fechaFormateada = $derived(
    new Date().toLocaleDateString('es-CL', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }),
  );

  // La limpieza vive entera en `onDestroy`, no repartida entre este `return` y
  // aquel: tener dos caminos era justamente lo que dejaba fuera al socket.
  onMount(() => {
    inicializarDashboard();
  });

  async function inicializarDashboard() {
    authStore.checkAuth();
    const state = get(authStore);

    if (!state.isAuthenticated) {
      goto('/login');
      return;
    }
    if (state.usuario?.rol === 'TECNICO') {
      goto('/terreno');
      return;
    }

    token = state.token ?? '';
    rol = state.usuario?.rol ?? '';

    unsubDashboard = dashboardStore.subscribe((s) => {
      indicadores = s.indicadores;
      isLoading = s.isLoading;
      ultimaActualizacion = s.ultimaActualizacion;
    });

    // Hay un chequeo despues de cada `await`, y el invariante que sostiene al
    // resto es que entre el ultimo de ellos y la creacion del socket no queda
    // ningun `await`: por eso alcanzan para cubrir tambien al `setInterval`.
    // Si mas adelante se agrega una llamada mas, va con su propio chequeo.
    await cargar();
    if (destruido) return;

    // Por si `inicializarDashboard` llegara a correr dos veces: reasignar sin
    // desconectar dejaba la instancia anterior viva y ya sin referencia.
    socket?.disconnect();
    socket = io(`${API_URL}/dashboard`, { auth: { token } });
    // El servidor deriva la empresa del token; no se manda ningun id.
    socket.emit('join_empresa');
    socket.on('dashboard_update', () => cargar());
    socket.on('disconnect', (motivo) => {
      if (motivo === 'io server disconnect') {
        console.warn('Dashboard en tiempo real desconectado: sesión no válida');
      }
    });

    intervalo = setInterval(() => cargar(), 60000);
  }

  // Unico punto de limpieza, y cubre los dos caminos: el normal (el socket y
  // el intervalo ya existen y se liberan) y el del desmontaje temprano (todavia
  // son null, y la bandera impide que se lleguen a crear).
  onDestroy(() => {
    destruido = true;
    socket?.disconnect();
    socket = null;
    if (intervalo) clearInterval(intervalo);
    intervalo = null;
    unsubDashboard?.();
    unsubDashboard = null;
  });

  let avisosProximos = $state<{ id_ot: number; envio_en: string; clientes: number }[]>([]);

  async function cargar() {
    notificacionesApi.avisosProximos(token).then((a) => (avisosProximos = a)).catch(() => {});
    actualizando = true;
    // CU-33: la empresa la elige el ADMIN en el menu y viaja en cada peticion.
    await dashboardStore.cargarIndicadores(token);
    actualizando = false;
  }

  function horaCompletada(fecha: string) {
    return new Date(fecha).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
  }
</script>

<div class="space-y-6">
  <!-- Header -->
  <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
    <div>
      <h1 class="text-2xl font-bold text-gray-800">Dashboard</h1>
      <p class="text-sm text-gray-500 capitalize mt-0.5">{fechaFormateada}</p>
    </div>
    <div class="flex items-center gap-3">
      <button
        onclick={cargar}
        disabled={actualizando}
        class="flex items-center gap-1.5 cursor-pointer text-sm text-gray-600 hover:text-blue-600 border border-gray-300 hover:border-blue-400 px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50"
      >
        <span class:animate-spin={actualizando}>{@html ICONO_REFRESH}</span>
        Actualizar
      </button>
    </div>
  </div>

  {#if isLoading && !indicadores}
    <!-- Skeleton loaders -->
    <div class="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">
      {#each [1, 2, 3, 4, 5] as _}
        <div class="bg-white rounded-xl border p-6 animate-pulse">
          <div class="h-4 bg-gray-200 rounded w-2/3 mb-3"></div>
          <div class="h-8 bg-gray-200 rounded w-1/3 mb-2"></div>
          <div class="h-3 bg-gray-200 rounded w-1/2"></div>
        </div>
      {/each}
    </div>
    <div class="grid grid-cols-2 gap-4">
      {#each [1, 2] as _}
        <div class="bg-white rounded-xl border p-6 animate-pulse">
          <div class="h-4 bg-gray-200 rounded w-2/3 mb-3"></div>
          <div class="h-8 bg-gray-200 rounded w-1/3"></div>
        </div>
      {/each}
    </div>
  {:else if indicadores}
    <!-- Fila 1: 4 cards de OT y la de tickets (SC-242). Cinco columnas solo
         desde xl: con la barra lateral, en un notebook de 1024-1280 px los
         titulos no caben y se parten en dos lineas. -->
    <div class="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">
      <StatCard
        titulo="OT Pendientes"
        valor={indicadores.ot_por_estado.PENDIENTE}
        color="yellow"
        icono={ICONO_CLOCK}
        clickable={true}
        href="/admin/ot?estado=PENDIENTE"
      />
      <StatCard
        titulo="OT En Curso"
        valor={indicadores.ot_por_estado.EN_CURSO}
        color="blue"
        icono={ICONO_LIGHTNING}
        clickable={true}
        href="/admin/ot?estado=EN_CURSO"
      />
      <!-- Sin enlace a proposito: la tarjeta cuenta solo las de hoy y /ot lee el
           estado de la URL pero no filtra por dia, asi que el destino mostraria
           todas las COMPLETADA. Cuando /ot filtre por dia, enlazar al dia. -->
      <StatCard
        titulo="Completadas Hoy"
        valor={indicadores.ot_completadas_hoy}
        color="green"
        icono={ICONO_CHECK}
      />
      <StatCard
        titulo="OT Críticas"
        valor={indicadores.ot_criticas_activas}
        color="red"
        icono={ICONO_EXCLAM}
        clickable={true}
        href="/admin/ot?prioridad=CRITICA"
      />
      <!--
        SC-242: los tickets que esperan algo del jefe tecnico (ABIERTO y
        EN_PROGRESO), de cualquier origen. Los derivados no cuentan: ya estan
        arriba como OT. El enlace deja el panel filtrado por los mismos estados.
      -->
      <StatCard
        titulo="Tickets Abiertos"
        valor={tk.total}
        subtitulo={tk.sla_vencido > 0 ? `${tk.sla_vencido} con SLA vencido` : 'SLA al día'}
        color={tk.sla_vencido > 0 ? 'red' : tk.total > 0 ? 'orange' : 'gray'}
        icono={ICONO_TICKET}
        clickable={true}
        href="/admin/tickets?estado=ABIERTO,EN_PROGRESO"
      />
    </div>

    <!-- Fila 2: 4 cards secundarias -->
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      <StatCard
        titulo="Clientes Activos"
        valor={indicadores.total_clientes_activos}
        color="gray"
        icono={ICONO_USERS}
        clickable={true}
        href="/admin/clientes"
      />
      <StatCard
        titulo="Resueltas Remotamente"
        valor={indicadores.resueltas_remotamente_hoy}
        subtitulo="hoy"
        color="orange"
        icono={ICONO_DESKTOP}
      />
      <StatCard
        titulo="Reparación Recurrente"
        valor={indicadores.clientes_reparacion_recurrente}
        subtitulo="3+ en 30 días"
        color="red"
        icono={ICONO_EXCLAM}
        clickable={true}
        href="/admin/ot?tipo_ot=REPARACION"
      />
      <!--
        RF-37 pide este indicador "segun RF-09": OT en cliente ausente que
        llevan mas de 30 dias sin reagendarse. El enlace deja el listado ya
        filtrado por ese estado, que es adonde se va a mirar el detalle.
      -->
      <StatCard
        titulo="Sin Reagendar"
        valor={indicadores.ot_sin_reagendar_30_dias}
        subtitulo="+30 días ausente"
        color={indicadores.ot_sin_reagendar_30_dias > 0 ? 'red' : 'gray'}
        icono={ICONO_HOURGLASS}
        clickable={true}
        href="/admin/ot?estado=PENDIENTE_CLIENTE_AUSENTE"
      />
      <!-- MOD RF-37: cierres rechazados hoy, junto a los que esperan. -->
      <StatCard
        titulo="Cierres Rechazados"
        valor={indicadores.ot_rechazadas_hoy ?? 0}
        subtitulo="hoy"
        color={(indicadores.ot_rechazadas_hoy ?? 0) > 0 ? 'red' : 'gray'}
        icono={ICONO_EXCLAM}
      />
      <!-- MOD RF-04: lo que el jefe tecnico tiene que revisar. -->
      <StatCard
        titulo="Cierres por Aprobar"
        valor={indicadores.ot_por_estado.PENDIENTE_APROBACION ?? 0}
        subtitulo="esperan revisión"
        color={(indicadores.ot_por_estado.PENDIENTE_APROBACION ?? 0) > 0 ? 'orange' : 'gray'}
        icono={ICONO_CHECK}
        clickable={true}
        href="/admin/ot?estado=PENDIENTE_APROBACION"
      />
      <StatCard
        titulo="Tiempo Promedio Cierre"
        valor={indicadores.tiempo_promedio_cierre != null ? `${indicadores.tiempo_promedio_cierre.toFixed(1)} h` : '-'}
        subtitulo={indicadores.tiempo_promedio_cierre != null ? 'prom. por OT' : 'sin datos'}
        color="blue"
        icono={ICONO_HOURGLASS}
      />
    </div>

    <!-- CU-50: recordatorio de los avisos de mantencion que salen en 24 h. -->
    {#if avisosProximos.length}
      <div class="rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900 space-y-1">
        {#each avisosProximos as a (a.id_ot)}
          <p>
            Notificación programada para las {new Date(a.envio_en).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}
            · <a href={`/admin/ot/${a.id_ot}`} class="btn-texto">OT #{a.id_ot}</a> · {a.clientes} clientes
          </p>
        {/each}
      </div>
    {/if}

    <!-- Fila 3: Técnicos + Últimas completadas -->
    <div class="grid grid-cols-1 lg:grid-cols-5 gap-6">
      <div class="lg:col-span-3 bg-white rounded-xl shadow-sm border border-gray-100 p-6">
        <h3 class="text-base font-semibold text-gray-800 mb-4">Técnicos del día</h3>
        {#if indicadores.tecnicos.length === 0}
          <div class="flex flex-col items-center py-8 text-gray-400">
            <svg class="w-10 h-10 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
            </svg>
            <p class="text-sm">Sin técnicos activos hoy</p>
          </div>
        {:else}
          <div class="space-y-2">
            {#each indicadores.tecnicos as tec}
              <TecnicoCard tecnico={tec} />
            {/each}
          </div>
        {/if}
      </div>

      <div class="lg:col-span-2 bg-white rounded-xl shadow-sm border border-gray-100 p-6">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-base font-semibold text-gray-800">Últimas completadas</h3>
          <a href="/admin/ot?estado=COMPLETADA" class="btn-texto">
            Ver todas
          </a>
        </div>
        {#if indicadores.ultimas_completadas.length === 0}
          <p class="text-sm text-gray-400 py-4 text-center">Sin OT completadas hoy</p>
        {:else}
          <div class="space-y-3">
            {#each indicadores.ultimas_completadas as ot}
              <div class="flex items-start justify-between gap-2 pb-3 border-b border-gray-50 last:border-0 last:pb-0">
                <div class="min-w-0">
                  <p class="text-sm font-medium text-gray-800 truncate">
                    {ot.cliente?.nombre_completo ?? '-'}
                  </p>
                  <p class="text-xs text-gray-500 truncate">
                    {ot.tecnico?.nombre_completo ?? '-'}
                  </p>
                </div>
                <div class="text-right flex-shrink-0">
                  <span class="text-xs bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded font-medium">
                    {ot.tipo_ot}
                  </span>
                  <p class="text-xs text-gray-400 mt-0.5">{horaCompletada(ot.fecha_completada)}</p>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Barra de estado -->
  <div class="flex items-center justify-between text-xs text-gray-400 pt-2 border-t border-gray-100">
    <div class="flex items-center gap-2">
      <span class="w-2 h-2 rounded-full bg-green-500 animate-pulse inline-block"></span>
      Conectado en tiempo real
    </div>
    <span>Ultima actualizacion: {tiempoDesdeActualizacion()}</span>
  </div>
</div>
