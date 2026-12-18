<script lang="ts">
  // SC-240: consumo mensual de materiales y equipos instalados. Es para que el
  // jefe tecnico decida cuanto comprar el mes siguiente: total del mes, lo que
  // usa en promedio una instalacion y el promedio de los meses anteriores.
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { goto } from '$app/navigation';
  import { authStore } from '$lib/stores/auth.store';
  import Alert from '$lib/components/Alert.svelte';
  import * as api from '$lib/api/reportes.api';

  let token = '';
  let mes = $state('');
  let consumo = $state<api.ConsumoMensual | null>(null);
  let cargando = $state(true);
  let error = $state('');

  async function cargar() {
    cargando = true;
    error = '';
    try {
      consumo = await api.consumoMensual(token, mes || undefined);
      mes = consumo.mes;
    } catch (e) {
      error = e instanceof Error ? e.message : 'Error al cargar el consumo mensual';
      consumo = null;
    } finally {
      cargando = false;
    }
  }

  onMount(() => {
    authStore.checkAuth();
    const estado = get(authStore);
    if (!estado.isAuthenticated) {
      goto('/login');
      return;
    }
    token = estado.token ?? '';
    cargar();
  });

  const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;
  const cifra = (n: number | null) => (n === null ? '—' : n.toLocaleString('es-CL', { maximumFractionDigits: 2 }));

  /** 'YYYY-MM' → 'diciembre de 2026'. Mediodia UTC cae dentro del mes en cualquier zona. */
  const nombreMes = (m: string) =>
    new Date(`${m}-15T12:00:00Z`).toLocaleDateString('es-CL', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  const tablas = $derived(
    consumo
      ? [
          {
            titulo: 'Materiales',
            columna: 'Material',
            filas: consumo.materiales,
            vacio: 'No se registraron materiales en el período.',
          },
          {
            titulo: 'Equipos instalados',
            columna: 'Equipo',
            filas: consumo.equipos,
            vacio: 'No se instalaron equipos en el período.',
          },
        ]
      : [],
  );
</script>

<div class="space-y-6">
  <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
    <div>
      <a href="/admin/reportes" class="btn-texto text-sm">← Volver a Reportes</a>
      <h1 class="text-2xl font-bold text-slate-800 mt-2">Consumo mensual de materiales</h1>
      <p class="text-sm text-slate-600">Lo que se usó en terreno en el mes y en promedio, para planificar la compra.</p>
    </div>
    <label class="text-xs font-medium text-slate-600">
      Mes
      <input
        type="month"
        bind:value={mes}
        onchange={cargar}
        class="block border rounded-lg px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
    </label>
  </div>

  {#if error}
    <Alert>{error}</Alert>
  {/if}

  {#if cargando}
    <p role="status" class="text-slate-500">Cargando consumo...</p>
  {:else if consumo}
    <div class="space-y-1 text-sm text-slate-700">
      <p>
        {plural(consumo.total_ot, 'OT cerrada', 'OT cerradas')} en {nombreMes(consumo.mes)},
        {plural(consumo.instalaciones, 'instalación', 'instalaciones')}.
        {#if consumo.pendientes_aprobacion > 0}
          <span class="text-amber-700">
            Incluye {plural(consumo.pendientes_aprobacion, 'cierre que espera aprobación', 'cierres que esperan aprobación')}.
          </span>
        {/if}
      </p>
      {#if consumo.en_curso}
        <!-- Sin esto, medio mes al lado de un promedio de meses completos se lee
             como una baja del consumo, y se compra de menos. -->
        <p class="text-amber-700">Mes en curso: el total llega hasta hoy.</p>
      {/if}
      <p class="text-slate-600">
        {#if consumo.meses_promedio > 0}
          Promedio mensual de {plural(consumo.meses_promedio, 'mes anterior', 'meses anteriores')} con datos.
        {:else}
          Aún no hay meses anteriores con datos para el promedio mensual.
        {/if}
        Las cantidades se muestran tal como las registró el técnico.
      </p>
    </div>

    {#each tablas as t (t.titulo)}
      <section class="space-y-2">
        <h2 class="font-semibold text-slate-800">{t.titulo}</h2>
        {#if t.filas.length === 0}
          <p class="rounded-xl border bg-white p-6 text-center text-slate-600">{t.vacio}</p>
        {:else}
          <div class="overflow-x-auto rounded-xl border bg-white shadow-sm">
            <table class="w-full text-sm">
              <caption class="sr-only">{t.titulo} de {nombreMes(consumo.mes)}</caption>
              <thead class="bg-slate-100 text-slate-600 uppercase tracking-wide text-xs">
                <tr>
                  <th scope="col" class="px-4 py-2 text-left font-semibold">{t.columna}</th>
                  <th scope="col" class="px-4 py-2 text-right font-semibold">Total del mes</th>
                  <th scope="col" class="px-4 py-2 text-right font-semibold">Promedio por instalación</th>
                  <th scope="col" class="px-4 py-2 text-right font-semibold">Promedio mensual</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                {#each t.filas as f (f.nombre)}
                  <tr>
                    <td class="px-4 py-2 text-slate-900">{f.nombre}</td>
                    <td class="px-4 py-2 text-right tabular-nums font-semibold">{cifra(f.total_mes)}</td>
                    <td class="px-4 py-2 text-right tabular-nums">{cifra(f.promedio_por_instalacion)}</td>
                    <td class="px-4 py-2 text-right tabular-nums">{cifra(f.promedio_mensual)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </section>
    {/each}
  {/if}
</div>
