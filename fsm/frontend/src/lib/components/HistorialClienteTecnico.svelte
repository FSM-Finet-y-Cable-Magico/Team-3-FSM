<script lang="ts">
  // SC-260: las ordenes anteriores del cliente, para el tecnico en terreno.
  // Cada orden se despliega en el mismo lugar: en el celular, cambiar de
  // pantalla y volver es justo lo que se quiere evitar. Los datos ya vienen
  // recortados del servidor; aca solo se muestran.
  import Spinner from '$lib/components/Spinner.svelte';
  import EstadoBadge from './EstadoBadge.svelte';
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { authStore } from '$lib/stores/auth.store';
  import { obtenerHistorialCliente, type OrdenHistorial, type EquipoHistorial } from '$lib/api/historial.api';
  import { urlMiniaturaEvidencia } from '$lib/utils/cloudinary';
  import { potenciaEnRango } from '$lib/utils/potencia';

  interface Props {
    id_cliente: number;
  }
  let { id_cliente }: Props = $props();

  let ordenes = $state<OrdenHistorial[]>([]);
  let cargando = $state(true);
  let error = $state('');
  let abierta = $state<number | null>(null);

  onMount(async () => {
    try {
      ordenes = await obtenerHistorialCliente(get(authStore).token ?? '', id_cliente);
    } catch (e) {
      error = e instanceof Error ? e.message : 'Error al cargar el historial del cliente';
    } finally {
      cargando = false;
    }
  });

  const TIPOS: Record<string, string> = {
    INSTALACION: 'Instalación',
    REPARACION: 'Reparación',
    BAJA: 'Baja',
    TRASLADO: 'Traslado',
    MANTENCION: 'Mantención',
  };
  const RESULTADOS: Record<string, string> = { RESUELTO: 'Resuelto', PARCIAL: 'Parcial', SIN_SOLUCION: 'Sin solución' };

  const tipo = (t: string) => TIPOS[t] ?? t;
  const fecha = (f: string | null) =>
    f
      ? new Date(f).toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Santiago' })
      : 'Sin fecha';
  // Las listas de equipos se recorren por posicion y no por numero de serie:
  // nada impide que un cierre traiga la misma serie dos veces, y una clave
  // repetida hace que Svelte lance un error y la hoja deje de responder.
  const equipo = (e: EquipoHistorial) =>
    [e.numero_serie, e.con_dano ? 'con daño' : null, e.diagnostico].filter(Boolean).join(' · ');

  /** La categoria que mas se repite entre las reparaciones, si aparece 2 o mas veces. */
  const fallaFrecuente = $derived.by(() => {
    const conteo = new Map<string, number>();
    for (const o of ordenes) {
      if (o.tipo_ot === 'REPARACION' && o.categoria_falla) conteo.set(o.categoria_falla, (conteo.get(o.categoria_falla) ?? 0) + 1);
    }
    const [top] = [...conteo].sort((a, b) => b[1] - a[1]);
    return top && top[1] >= 2 ? top[0] : null;
  });
</script>

{#if cargando}
  <div class="flex items-center gap-2 py-4 text-slate-400 text-sm">
    <Spinner class="h-4 w-4" />
    Cargando historial...
  </div>
{:else if error}
  <p class="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>
{:else if ordenes.length === 0}
  <p class="text-sm text-slate-500 text-center py-4">Este cliente no tiene órdenes anteriores.</p>
{:else}
  {#if fallaFrecuente}
    <p class="bg-orange-50 border border-orange-200 text-orange-800 px-3 py-2 rounded-xl mb-3 text-xs font-semibold">
      Falla frecuente: {fallaFrecuente}
    </p>
  {/if}

  <ul class="space-y-2">
    {#each ordenes as o (o.id_ot)}
      <li class="bg-slate-50 rounded-xl">
        <button
          type="button"
          class="w-full min-h-11 flex items-center justify-between gap-2 p-3 text-left"
          aria-expanded={abierta === o.id_ot}
          onclick={() => (abierta = abierta === o.id_ot ? null : o.id_ot)}
        >
          <span class="min-w-0">
            <span class="block text-sm font-medium text-slate-800">{fecha(o.fecha_completada)} · {tipo(o.tipo_ot)}</span>
            <span class="block text-xs text-slate-500">{o.tecnico ?? 'Sin técnico'}{o.categoria_falla ? ` · ${o.categoria_falla}` : ''}</span>
          </span>
          {#if o.estado === 'PENDIENTE_APROBACION'}
            <span class="text-xs font-medium text-amber-700 flex-shrink-0">Espera aprobación</span>
          {:else}
            <EstadoBadge estado={o.estado} size="sm" />
          {/if}
        </button>

        {#if abierta === o.id_ot}
          <dl class="px-3 pb-3 space-y-2 text-sm">
            {#if o.reparacion}
              <div>
                <dt class="text-xs text-slate-500">Falla reportada</dt>
                <dd class="text-slate-800">{o.reparacion.falla_reportada}</dd>
              </div>
              <div>
                <dt class="text-xs text-slate-500">Solución aplicada</dt>
                <dd class="text-slate-800">{o.reparacion.solucion_aplicada}</dd>
              </div>
              <div>
                <dt class="text-xs text-slate-500">Resultado</dt>
                <dd class="text-slate-800">{RESULTADOS[o.reparacion.resultado] ?? o.reparacion.resultado}</dd>
              </div>
            {/if}
            {#if o.resuelto_remotamente}
              <div>
                <dt class="sr-only">Forma de resolución</dt>
                <dd class="text-xs text-slate-600">Se resolvió a distancia.</dd>
              </div>
            {/if}
            {#if o.potencia_optica_dbm !== null}
              <div>
                <dt class="text-xs text-slate-500">Potencia medida</dt>
                <dd class={potenciaEnRango(o.potencia_optica_dbm) ? 'text-green-700' : 'text-red-600'}>
                  {o.potencia_optica_dbm.toLocaleString('es-CL')} dBm
                </dd>
              </div>
            {/if}
            {#if o.equipos_instalados.length}
              <div>
                <dt class="text-xs text-slate-500">Equipos instalados</dt>
                {#each o.equipos_instalados as e, i (i)}<dd class="text-slate-800 font-mono text-xs">{equipo(e)}</dd>{/each}
              </div>
            {/if}
            {#if o.equipos_retirados.length}
              <div>
                <dt class="text-xs text-slate-500">Equipos retirados</dt>
                {#each o.equipos_retirados as e, i (i)}<dd class="text-slate-800 font-mono text-xs">{equipo(e)}</dd>{/each}
              </div>
            {/if}
            {#if o.materiales.length}
              <div>
                <dt class="text-xs text-slate-500">Materiales</dt>
                {#each o.materiales as m, i (i)}<dd class="text-slate-800">{m.nombre} × {m.cantidad.toLocaleString('es-CL')}</dd>{/each}
              </div>
            {/if}
            {#if o.comentario}
              <div>
                <dt class="text-xs text-slate-500">Comentario del cierre</dt>
                <dd class="text-slate-800">{o.comentario}</dd>
              </div>
            {/if}
            {#if o.observaciones}
              <div>
                <dt class="text-xs text-slate-500">Observaciones de la OT</dt>
                <dd class="text-slate-800">{o.observaciones}</dd>
              </div>
            {/if}
            {#if o.fotos.length}
              <div>
                <dt class="text-xs text-slate-500">Fotos</dt>
                <dd class="flex flex-wrap gap-2 mt-1">
                  {#each o.fotos as f, i (i)}
                    <a href={f.url_cloudinary} target="_blank" rel="noopener noreferrer" class="block min-h-11 min-w-11">
                      <img src={urlMiniaturaEvidencia(f.url_cloudinary)} alt={`Foto ${i + 1} de la OT #${o.id_ot}`} class="h-16 w-16 rounded-lg object-cover" />
                    </a>
                  {/each}
                </dd>
              </div>
            {/if}
          </dl>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
