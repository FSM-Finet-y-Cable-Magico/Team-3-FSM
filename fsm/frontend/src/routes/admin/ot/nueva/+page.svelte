<script lang="ts">
  import Alert from '$lib/components/Alert.svelte';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { authStore } from '$lib/stores/auth.store';
  import * as ordenesApi from '$lib/api/ordenes.api';
  import * as clientesApi from '$lib/api/clientes.api';
  import RutInput from '$lib/components/RutInput.svelte';
  import SelectorPuerto from '$lib/components/SelectorPuerto.svelte';
  import SemaforoRiesgo from '$lib/components/SemaforoRiesgo.svelte';
  import { formatearRut } from '$lib/utils/rut';

  let token = $state('');

  // 1: buscar cliente, 2: confirmar que es el correcto, 3: datos de la OT.
  let paso = $state(1);

  // Por telefono el cliente suele dar su nombre y no su RUT: se ofrecen ambos.
  let modoBusqueda = $state<'rut' | 'nombre'>('rut');

  let rutCliente = $state('');
  let rutValido = $state(false);
  let buscando = $state(false);
  let busquedaError = $state('');
  let clienteEncontrado: clientesApi.ClienteConHistorial | null = $state(null);

  // Busqueda por nombre: usa el listado de clientes (ver ClienteListado).
  type ClienteResultado = clientesApi.ClienteListado;
  const LIMITE_RESULTADOS = 10;
  const MIN_CARACTERES_NOMBRE = 3;
  let nombreBusqueda = $state('');
  let resultadosNombre = $state<ClienteResultado[]>([]);
  let totalResultados = $state(0);
  let buscandoNombre = $state(false);
  let nombreBuscado = $state(false);
  let seleccionandoId = $state<number | null>(null);
  // Descarta respuestas que llegan despues de una busqueda mas nueva.
  let busquedaNombreId = 0;
  let temporizadorNombre: ReturnType<typeof setTimeout> | undefined;

  let tecnicos = $state<ordenesApi.Tecnico[]>([]);
  let tipoOT = $state('');
  let prioridad = $state('MEDIA');
  let idTecnico = $state('');
  let bloqueDia = $state('');
  let bloqueMes = $state('');
  let bloqueAnio = $state('');
  let bloqueHora = $state('');
  let observaciones = $state('');

  function buildBloqueHorario(): string | undefined {
    if (!bloqueDia || !bloqueMes || !bloqueAnio || !bloqueHora) return undefined;
    const dd = String(bloqueDia).padStart(2, '0');
    const mm = String(bloqueMes).padStart(2, '0');
    const yyyy = String(bloqueAnio);
    const off = new Date().getTimezoneOffset();
    const sign = off <= 0 ? '+' : '-';
    const oh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
    const om = String(Math.abs(off) % 60).padStart(2, '0');
    const iso = `${yyyy}-${mm}-${dd}T${bloqueHora}:00${sign}${oh}:${om}`;
    const d = new Date(iso);
    return isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  let creando = $state(false);
  let crearError = $state('');

  // CU-35: lista roja. Por RUT bloquea la instalacion; por direccion advierte.
  let rol = $state('');
  let listaRoja = $state<{ vetado: { motivo: string } | null; mensaje: string | null; advertencia: string | null } | null>(null);
  let justificacion = $state('');
  // CU-20: puerto reservado para la instalacion.
  let idPuerto = $state<number | null>(null);

  onMount(() => {
    authStore.checkAuth();
    const state = get(authStore);

    if (!state.isAuthenticated) {
      goto('/login');
      return;
    }
    if (!['ADMIN', 'JEFE_TECNICO'].includes(state.usuario?.rol ?? '')) {
      goto('/admin/dashboard');
      return;
    }

    token = state.token ?? '';
    rol = state.usuario?.rol ?? '';
    cargarTecnicos();
  });

  async function cargarTecnicos() {
    try {
      tecnicos = await ordenesApi.listarTecnicos(token);
    } catch {
      // no critical
    }
  }

  function handleRutChange({ rut, valido }: { rut: string; valido: boolean }) {
    rutCliente = rut;
    rutValido = valido;
  }

  /** Trae la ficha completa y la lista roja, y pasa a la confirmacion. */
  async function cargarFicha(rut: string) {
    const ficha = await clientesApi.buscarPorRut(token, rut);
    const dir = ficha.cliente.direccion_principal;
    listaRoja = await clientesApi
      .verificarListaRoja(token, {
        rut: ficha.cliente.rut,
        direccion_completa: dir?.direccion_completa,
        comuna: dir?.comuna,
      })
      .catch(() => null);
    clienteEncontrado = ficha;
    justificacion = '';
    paso = 2;
  }

  async function buscarCliente() {
    if (!rutValido || !rutCliente) {
      busquedaError = 'Ingrese un RUT válido';
      return;
    }
    buscando = true;
    busquedaError = '';
    clienteEncontrado = null;
    try {
      await cargarFicha(rutCliente);
    } catch (err) {
      busquedaError = err instanceof Error ? err.message : 'Cliente no encontrado';
    } finally {
      buscando = false;
    }
  }

  // Busca mientras se escribe, con una pausa para no consultar en cada tecla.
  function alEscribirNombre(evento: Event) {
    // Del evento y no del bind: no depende del orden en que corren los dos.
    nombreBusqueda = (evento.currentTarget as HTMLInputElement).value;
    clearTimeout(temporizadorNombre);
    if (nombreBusqueda.trim().length < MIN_CARACTERES_NOMBRE) {
      busquedaNombreId++;
      resultadosNombre = [];
      totalResultados = 0;
      nombreBuscado = false;
      buscandoNombre = false;
      return;
    }
    temporizadorNombre = setTimeout(buscarPorNombre, 350);
  }

  function alPresionarEnterNombre(evento: KeyboardEvent) {
    if (evento.key !== 'Enter') return;
    clearTimeout(temporizadorNombre);
    buscarPorNombre();
  }

  async function buscarPorNombre() {
    const nombre = nombreBusqueda.trim();
    if (nombre.length < MIN_CARACTERES_NOMBRE) {
      busquedaError = `Ingrese al menos ${MIN_CARACTERES_NOMBRE} letras del nombre`;
      return;
    }
    const id = ++busquedaNombreId;
    buscandoNombre = true;
    busquedaError = '';
    try {
      const res = await clientesApi.listarClientes(token, 1, LIMITE_RESULTADOS, { nombre });
      if (id !== busquedaNombreId) return;
      resultadosNombre = res.data;
      totalResultados = res.total;
      nombreBuscado = true;
    } catch (err) {
      if (id !== busquedaNombreId) return;
      busquedaError = err instanceof Error ? err.message : 'Error al buscar clientes';
    } finally {
      if (id === busquedaNombreId) buscandoNombre = false;
    }
  }

  async function seleccionarCliente(c: ClienteResultado) {
    if (!c.rut || seleccionandoId !== null) return;
    seleccionandoId = c.id_cliente;
    busquedaError = '';
    try {
      await cargarFicha(c.rut);
    } catch (err) {
      busquedaError = err instanceof Error ? err.message : 'No se pudo cargar el cliente';
    } finally {
      seleccionandoId = null;
    }
  }

  function cambiarModo(modo: 'rut' | 'nombre') {
    modoBusqueda = modo;
    busquedaError = '';
  }

  /** "No es este cliente": vuelve a la busqueda. Por nombre conserva los resultados. */
  function volverPaso1() {
    paso = 1;
    clienteEncontrado = null;
    listaRoja = null;
    crearError = '';
    if (modoBusqueda === 'rut') {
      rutCliente = '';
      rutValido = false;
    }
  }

  function volverPaso2() {
    paso = 2;
    crearError = '';
  }

  function fecha(valor: string | null | undefined) {
    return valor ? new Date(valor).toLocaleDateString('es-CL') : '—';
  }

  const pesos = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 });

  const estadoClase: Record<string, string> = {
    ACTIVO: 'bg-green-100 text-green-800',
    SUSPENDIDO: 'bg-yellow-100 text-yellow-800',
    CORTADO: 'bg-red-100 text-red-800',
    BAJA: 'bg-gray-100 text-gray-600',
    PENDIENTE: 'bg-blue-100 text-blue-800',
  };
  const claseEstado = (estado: string) => estadoClase[estado] ?? 'bg-gray-100 text-gray-600';

  const pasos = [
    { n: 1, texto: 'Buscar cliente' },
    { n: 2, texto: 'Confirmar cliente' },
    { n: 3, texto: 'Datos de la OT' },
  ];

  const vetado = $derived.by(() => Boolean(listaRoja?.vetado ?? clienteEncontrado?.cliente.es_conflictivo));
  // Solo la instalacion se bloquea. El ADMIN la destraba con una justificacion
  // de al menos 20 caracteres (CU-35, excepcion 1); el resto no puede.
  const bloqueadoPorConflictivo = $derived.by(() => {
    if (!vetado || tipoOT !== 'INSTALACION') return false;
    return rol !== 'ADMIN' || justificacion.trim().length < 20;
  });

  async function crearOT() {
    if (!clienteEncontrado || !tipoOT) {
      crearError = 'Seleccione tipo de OT';
      return;
    }
    if (bloqueadoPorConflictivo) return;

    creando = true;
    crearError = '';
    try {
      const nueva = await ordenesApi.crearOT(token, {
        // Del cliente confirmado: si se busco por nombre, rutCliente esta vacio.
        rut_cliente: clienteEncontrado.cliente.rut,
        tipo_ot: tipoOT,
        prioridad,
        id_tecnico: idTecnico ? +idTecnico : undefined,
        bloque_horario: buildBloqueHorario(),
        observaciones: observaciones || undefined,
        ...(vetado && tipoOT === 'INSTALACION' && { justificacion_lista_roja: justificacion.trim() }),
        ...(tipoOT === 'INSTALACION' && idPuerto && { id_puerto: idPuerto }),
      });
      goto(`/admin/ot/${nueva.id_ot}`);
    } catch (err) {
      crearError = err instanceof Error ? err.message : 'Error al crear OT';
    } finally {
      creando = false;
    }
  }
</script>

<div class="max-w-2xl mx-auto">
  <div class="flex items-center gap-3 mb-6">
    <button onclick={() => goto('/admin/ot')} class="btn-texto text-lg text-slate-400 hover:text-slate-600">&larr;</button>
    <h2 class="text-2xl font-bold text-gray-800">Nueva Orden de Trabajo</h2>
  </div>

  <ol class="flex items-center gap-2 mb-6">
    {#each pasos as p, i}
      {#if i > 0}
        <li aria-hidden="true" class="flex-1 h-px mx-2 {paso >= p.n ? 'bg-blue-300' : 'bg-gray-200'}"></li>
      {/if}
      <li class="flex items-center gap-2" aria-current={paso === p.n ? 'step' : undefined}>
        <span
          class="w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold
          {paso >= p.n ? 'bg-blue-600 text-white' : 'bg-gray-200 text-gray-500'}"
        >{p.n}</span>
        <span class="text-sm whitespace-nowrap {paso === p.n ? 'font-medium text-blue-700' : 'text-gray-500'}">{p.texto}</span>
      </li>
    {/each}
  </ol>

  {#if paso === 1}
    <div class="bg-white rounded-xl shadow p-6">
      <div role="tablist" aria-label="Buscar cliente por" class="inline-flex rounded-lg bg-gray-100 p-1 mb-5">
        <button
          role="tab"
          aria-selected={modoBusqueda === 'rut'}
          onclick={() => cambiarModo('rut')}
          class="px-4 py-1.5 rounded-md text-sm font-medium transition-colors
          {modoBusqueda === 'rut' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}"
        >Por RUT</button>
        <button
          role="tab"
          aria-selected={modoBusqueda === 'nombre'}
          onclick={() => cambiarModo('nombre')}
          class="px-4 py-1.5 rounded-md text-sm font-medium transition-colors
          {modoBusqueda === 'nombre' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}"
        >Por nombre</button>
      </div>

      {#if modoBusqueda === 'rut'}
        <div class="flex items-end gap-4">
          <div class="flex-1">
            <RutInput onchange={handleRutChange} etiqueta="RUT del cliente" />
          </div>
          <button
            onclick={buscarCliente}
            disabled={buscando}
            class="btn btn-primario"
          >
            {buscando ? 'Buscando...' : 'Buscar'}
          </button>
        </div>
      {:else}
        <label for="buscar-nombre" class="block text-sm font-medium text-gray-700 mb-1">Nombre del cliente</label>
        <div class="flex items-end gap-4">
          <input
            id="buscar-nombre"
            type="search"
            autocomplete="off"
            bind:value={nombreBusqueda}
            oninput={alEscribirNombre}
            onkeydown={alPresionarEnterNombre}
            placeholder="Ej: Juan Pérez"
            class="flex-1 px-3 py-2 border border-gray-300 rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
          <button
            onclick={buscarPorNombre}
            disabled={buscandoNombre}
            class="btn btn-primario"
          >
            {buscandoNombre ? 'Buscando...' : 'Buscar'}
          </button>
        </div>
        <p class="text-xs text-gray-400 mt-1">Escriba al menos {MIN_CARACTERES_NOMBRE} letras; basta con parte del nombre o apellido.</p>

        {#if nombreBuscado}
          {#if resultadosNombre.length === 0}
            <p class="text-sm text-gray-500 mt-4">No se encontraron clientes con ese nombre.</p>
          {:else}
            <ul class="mt-4 divide-y divide-gray-100 border border-gray-200 rounded-lg overflow-hidden">
              {#each resultadosNombre as c (c.id_cliente)}
                {@const dir = c.direcciones?.[0]}
                <li>
                  <button
                    onclick={() => seleccionarCliente(c)}
                    disabled={!c.rut || seleccionandoId !== null}
                    class="w-full text-left px-4 py-3 flex items-center justify-between gap-3 hover:bg-blue-50 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
                  >
                    <div class="min-w-0">
                      <p class="text-sm font-medium text-gray-800 truncate">{c.nombre_completo}</p>
                      <p class="text-xs text-gray-500 truncate">
                        <span class="font-mono">{c.rut ? formatearRut(c.rut) : 'Sin RUT'}</span>
                        {#if dir}· {dir.direccion_completa}{dir.comuna ? `, ${dir.comuna}` : ''}{/if}
                      </p>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                      {#if c.es_conflictivo}
                        <span class="px-2 py-0.5 rounded-full text-xs font-bold bg-red-100 text-red-700">CONFLICTIVO</span>
                      {/if}
                      <span class="px-2 py-0.5 rounded-full text-xs font-medium {claseEstado(c.estado)}">{c.estado}</span>
                      <span class="text-sm text-blue-600">
                        {seleccionandoId === c.id_cliente ? 'Cargando...' : c.rut ? 'Seleccionar →' : ''}
                      </span>
                    </div>
                  </button>
                </li>
              {/each}
            </ul>
            {#if totalResultados > resultadosNombre.length}
              <p class="text-xs text-gray-500 mt-2">
                Mostrando {resultadosNombre.length} de {totalResultados}. Escriba el nombre más completo para acotar.
              </p>
            {/if}
          {/if}
        {/if}
      {/if}

      {#if busquedaError}
        <p class="text-red-500 text-sm mt-3">{busquedaError}</p>
      {/if}
    </div>
  {/if}

  {#if paso === 2 && clienteEncontrado}
    {@const c = clienteEncontrado.cliente}
    {@const alerta = clienteEncontrado.alerta_reparaciones_30_dias}
    <div class="space-y-4">
      <div class="bg-white rounded-xl shadow p-6">
        <div class="flex items-start justify-between gap-3 mb-1">
          <div>
            <p class="text-xs font-medium uppercase tracking-wide text-gray-400">Confirme que es el cliente correcto</p>
            <h3 class="text-lg font-semibold text-gray-800 mt-1">{c.nombre_completo}</h3>
            <p class="text-sm font-mono text-gray-500">{formatearRut(c.rut)}</p>
          </div>
          <div class="flex flex-col items-end gap-2">
            <span class="px-2 py-0.5 rounded-full text-xs font-medium {claseEstado(c.estado)}">{c.estado}</span>
            <SemaforoRiesgo nivel={c.nivel_riesgo ?? (c.es_conflictivo ? 'ROJO' : 'VERDE')} />
          </div>
        </div>

        {#if vetado}
          <Alert class="mt-3 text-sm rounded-lg">
            {listaRoja?.mensaje ?? 'Este cliente está en la lista roja.'}
          </Alert>
        {:else if listaRoja?.advertencia}
          <div role="status" class="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {listaRoja.advertencia}
          </div>
        {/if}

        {#if alerta?.activa}
          <div role="status" class="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {alerta.total_reparaciones_30_dias} reparaciones en los últimos 30 días.
          </div>
        {/if}

        <dl class="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 mt-5">
          <div class="sm:col-span-2">
            <dt class="text-xs text-gray-500 uppercase">Dirección</dt>
            <dd class="text-sm text-gray-800">
              {#if c.direccion_principal}
                {c.direccion_principal.direccion_completa}{c.direccion_principal.comuna ? `, ${c.direccion_principal.comuna}` : ''}{c.direccion_principal.ciudad ? `, ${c.direccion_principal.ciudad}` : ''}
              {:else}
                <span class="text-gray-400">Sin dirección registrada</span>
              {/if}
            </dd>
          </div>
          <div>
            <dt class="text-xs text-gray-500 uppercase">Teléfono</dt>
            <dd class="text-sm text-gray-800">{c.telefono || '—'}</dd>
          </div>
          <div>
            <dt class="text-xs text-gray-500 uppercase">Email</dt>
            <dd class="text-sm text-gray-800 break-all">{c.email || '—'}</dd>
          </div>
          <div>
            <dt class="text-xs text-gray-500 uppercase">Zona</dt>
            <dd class="text-sm text-gray-800">{c.zona?.nombre ?? '—'}</dd>
          </div>
          <div>
            <dt class="text-xs text-gray-500 uppercase">Equipo instalado</dt>
            <dd class="text-sm text-gray-800">
              {c.unidad_instalada ? `${c.unidad_instalada.modelo} · S/N ${c.unidad_instalada.numero_serie}` : '—'}
            </dd>
          </div>
          <div class="sm:col-span-2">
            <dt class="text-xs text-gray-500 uppercase">Plan contratado</dt>
            <dd class="text-sm text-gray-800">
              {#if c.contratos_activos?.length}
                {#each c.contratos_activos as ct}
                  <p>
                    {ct.plan?.nombre_comercial ?? 'Plan sin nombre'}
                    {#if ct.plan?.velocidad_mbps}· {ct.plan.velocidad_mbps} Mbps{/if}
                    {#if ct.plan}· {pesos.format(ct.plan.precio_mensual)}/mes{/if}
                    <span class="text-gray-400">(desde {fecha(ct.fecha_inicio)})</span>
                  </p>
                {/each}
              {:else}
                <span class="text-gray-400">Sin contrato activo</span>
              {/if}
            </dd>
          </div>
        </dl>

        {#if clienteEncontrado.historial_ot.length}
          <div class="mt-5">
            <p class="text-xs text-gray-500 uppercase mb-2">Últimas órdenes de trabajo</p>
            <ul class="divide-y divide-gray-100 border border-gray-200 rounded-lg text-sm">
              {#each clienteEncontrado.historial_ot.slice(0, 5) as ot (ot.id_ot)}
                <li class="px-3 py-2 flex items-center justify-between gap-3">
                  <span class="text-gray-700">#{ot.id_ot} · {ot.tipo_ot}</span>
                  <span class="text-gray-500 text-xs">{ot.estado} · {fecha(ot.fecha_creacion)}</span>
                </li>
              {/each}
            </ul>
          </div>
        {/if}

        <div class="flex gap-3 mt-6">
          <button onclick={volverPaso1} class="btn btn-secundario text-sm">No es este cliente</button>
          <button onclick={() => (paso = 3)} class="flex-1 btn btn-primario text-sm">Confirmar y continuar</button>
        </div>
      </div>
    </div>
  {/if}

  {#if paso === 3 && clienteEncontrado}
    <div class="space-y-4">
      <div class="bg-white rounded-xl shadow p-5">
        <div class="flex items-start justify-between">
          <div>
            <h3 class="font-semibold text-gray-800">{clienteEncontrado.cliente.nombre_completo}</h3>
            <p class="text-sm font-mono text-gray-500">{formatearRut(clienteEncontrado.cliente.rut)}</p>
            <p class="text-sm text-gray-500 mt-1">
              {clienteEncontrado.cliente.direccion_principal?.direccion_completa ?? 'Sin dirección'},
              {clienteEncontrado.cliente.direccion_principal?.comuna ?? ''}
            </p>
          </div>
          {#if vetado}
            <span class="px-2 py-1 rounded-full text-xs font-bold bg-red-100 text-red-700">CONFLICTIVO</span>
          {/if}
        </div>

        {#if vetado}
          <Alert class="mt-3 text-sm rounded-lg">
            {listaRoja?.mensaje ?? 'Este cliente está en la lista roja.'}
          </Alert>
        {:else if listaRoja?.advertencia}
          <div role="status" class="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {listaRoja.advertencia}
          </div>
        {/if}
      </div>

      <div class="bg-white rounded-xl shadow p-6">
        <h3 class="font-semibold text-gray-700 mb-5">Datos de la OT</h3>
        <div class="space-y-4">
          <div>
            <label for="tipo-ot" class="block text-sm font-medium text-gray-700 mb-1">Tipo de OT *</label>
            <select
              id="tipo-ot"
              bind:value={tipoOT}
              class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">Seleccione tipo</option>
              <option>INSTALACION</option>
              <option>REPARACION</option>
              <option>REEMPLAZO</option>
              <option>PREVENTIVO</option>
              <option>BAJA</option>
            </select>
          </div>

          <div>
            <label for="prioridad-ot" class="block text-sm font-medium text-gray-700 mb-1">Prioridad</label>
            <select
              id="prioridad-ot"
              bind:value={prioridad}
              class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option>CRITICA</option>
              <option>ALTA</option>
              <option>MEDIA</option>
              <option>BAJA</option>
            </select>
          </div>

          <div>
            <label for="tecnico-ot" class="block text-sm font-medium text-gray-700 mb-1">
              Técnico asignado <span class="text-gray-400 text-xs">(opcional — si no se asigna queda PENDIENTE)</span>
            </label>
            <select
              id="tecnico-ot"
              bind:value={idTecnico}
              class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">Sin asignar</option>
              {#each tecnicos as t}
                <option value={t.id_usuario}>
                  {t.nombre_completo} ({t.ot_activas_hoy} OT activas hoy)
                </option>
              {/each}
            </select>
          </div>

          <fieldset>
            <legend class="block text-sm font-medium text-gray-700 mb-2">
              Bloque horario <span class="text-gray-400 text-xs">(opcional)</span>
            </legend>
            <div class="flex items-center gap-1 flex-wrap">
              <input
                type="number" min="1" max="31"
                bind:value={bloqueDia}
                aria-label="Día"
                placeholder="DD"
                class="w-14 border rounded-lg px-2 py-2 text-sm text-center text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span class="text-gray-400 font-medium">/</span>
              <input
                type="number" min="1" max="12"
                bind:value={bloqueMes}
                aria-label="Mes"
                placeholder="MM"
                class="w-14 border rounded-lg px-2 py-2 text-sm text-center text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span class="text-gray-400 font-medium">/</span>
              <input
                type="number" min="2024" max="2099"
                bind:value={bloqueAnio}
                aria-label="Año"
                placeholder="AAAA"
                class="w-20 border rounded-lg px-2 py-2 text-sm text-center text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span class="text-gray-400 text-xs ml-1">a las</span>
              <input
                type="time"
                bind:value={bloqueHora}
                aria-label="Hora"
                class="border rounded-lg px-2 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </fieldset>

          <div>
            <label for="observaciones-ot" class="block text-sm font-medium text-gray-700 mb-1">
              Observaciones <span class="text-gray-400 text-xs">(opcional, máx. 1000 chars)</span>
            </label>
            <textarea
              id="observaciones-ot"
              bind:value={observaciones}
              maxlength={1000}
              rows={3}
              class="w-full border rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
            ></textarea>
          </div>
        </div>

        {#if tipoOT === 'INSTALACION'}
          <div class="mt-4">
            <SelectorPuerto {token} onelegir={(id) => (idPuerto = id)} />
          </div>
        {/if}

        {#if vetado && tipoOT === 'INSTALACION'}
          {#if rol === 'ADMIN'}
            <div class="mt-4">
              <label for="justificacion-lista-roja" class="block text-sm font-medium text-gray-700 mb-1">
                Justificación para anular el bloqueo
              </label>
              <textarea
                id="justificacion-lista-roja"
                bind:value={justificacion}
                rows={2}
                maxlength={500}
                class="w-full border rounded-lg px-3 py-2 text-sm resize-none"
              ></textarea>
              <p class="text-xs text-gray-500 mt-1">Mínimo 20 caracteres. Queda registrada en la auditoría.</p>
            </div>
          {:else}
            <p class="mt-4 text-sm text-red-700">Solo el administrador puede anular un bloqueo por lista roja.</p>
          {/if}
        {/if}

        {#if crearError}
          <Alert class="mt-4 rounded-lg text-sm">
            {crearError}
          </Alert>
        {/if}

        <div class="flex gap-3 mt-6">
          <button
            onclick={volverPaso2}
            class="btn btn-secundario text-sm"
          >
            Volver
          </button>
          <button
            onclick={crearOT}
            disabled={creando || !tipoOT || bloqueadoPorConflictivo}
            class="flex-1 btn btn-primario text-sm"
          >
            {creando ? 'Creando...' : 'Crear OT'}
          </button>
        </div>
      </div>
    </div>
  {/if}
</div>
