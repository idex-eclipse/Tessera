<script lang="ts">
  import { ExtensionPoint, usePluginApi } from '../../../../plugin-sdk/src/svelte/index';
  import type { ExtensionRef } from '../../../../plugin-sdk/src/types';
  import { useCalibrations } from '../../data/use-calibrations.svelte.ts';
  import { normalizeConsoleLines } from '../../lib/parse.ts';
  import KlipperNotReady from '../../../shared/klippy-state/KlippyNotReady.svelte';
  import { useKlippyState } from '../../../shared/klippy-state/use-klippy-state.svelte.ts';
  import { calibrationControls, visualTabStep } from '../../actions.ts';

  import ShaperContent from './panels/Shaper/ShaperContent.svelte';
  import ProbeContent from './panels/Probe/ProbeContent.svelte';
  import HeatersContent from './panels/Heaters/HeatersContent.svelte';
  import MeshContent from './panels/Mesh/MeshContent.svelte';
  import ShaperHelp from './panels/Shaper/ShaperPanelHelp.svelte';
  import BeltsHelp from './panels/BeltsCompare/BeltsHelp.svelte';
  import ProbeHelp from './panels/Probe/ProbePanelHelp.svelte';
  import HeatersHelp from './panels/Heaters/HeatersPanelHelp.svelte';
  import MeshHelp from './panels/Mesh/MeshPanelHelp.svelte';

  let { params = {} }: { params?: Record<string, string> } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const store = useCalibrations(api);
  const klippy = useKlippyState(api);
  const controls = calibrationControls(api);
  const clickAction = controls.click;
  const contextAction = controls.contextmenu;

  type BuiltinTab = 'mesh' | 'probe' | 'shaper' | 'heaters';
  /** Встроенная вкладка или ref вкладки дополнения (точка tabs). */
  type Tab = BuiltinTab | string;
  let tab = $state<Tab>('mesh');

  // Точки расширения: tabs (append) — вкладки дополнений, shaper (alternative) —
  // замена содержимого Input Shaper (например Shake&Tune), выбор — ПКМ по вкладке.
  let extVersion = $state(0);
  $effect(() => api.extensions.onChange(() => extVersion++));
  let extTabs = $derived.by<ExtensionRef[]>(() => {
    void extVersion;
    return api.extensions.list('tabs');
  });
  let shaperAlternatives = $derived.by(() => {
    void extVersion;
    return api.extensions.resolve('shaper').options.length > 0;
  });

  // Seed галереи на уровне страницы: гейт shaper-таба зависит от png.
  // Инвалидация по filelist-событиям. Session-log shaper/belts — live через
  // notify_gcode_response (для отзывчивости UI); scanner в ядре ловит
  // fitted/recommended/busy через server.gcode_store поллинг (внешний детект).
  $effect(() => {
    void store.refreshShaperGallery();

    const offList = api.moonrakerFor(api.printer.id).onNotify('notify_filelist_changed', () => {
      void store.refreshShaperGallery();
    });

    // Live session-log для shaper/belts прогонов (наших собственных).
    // Scanner в ядре делает то же через gcode_store поллинг, но с задержкой 5с;
    // для UI-отзывчивости держим live-поток здесь.
    const offConsole = api.moonrakerFor(api.printer.id).onNotify('notify_gcode_response', (params) => {
      const state = store.shaperState;
      if (state.busy === '') return;

      for (const raw of normalizeConsoleLines(params)) {
        const line = raw.trim();
        if (!line) continue;

        if (state.busy.startsWith('belts')) {
          state.beltLog = [...state.beltLog.slice(-99), line];
          continue;
        }

        state.sessionLog = [...state.sessionLog.slice(-199), line];
      }
    });

    return () => {
      offList();
      offConsole();
    };
  });

  let galleryNotEmpty = $derived(Object.keys(store.shaperState.gallery).length > 0);
  // Гейт: команды ИЛИ уже сгенерированные графики (png в config-руте/shapers)
  let shaperAvailable = $derived(store.state.hasInputShaper || galleryNotEmpty || shaperAlternatives);
  let probeAvailable = $derived(
    store.state.hasProbe || store.state.hasEddy || store.state.hasBltouch ||
      store.state.probeSectionName !== null,
  );
  let heatersAvailable = $derived(store.state.heaters.length > 0);
  let meshAvailable = $derived(store.state.hasBedMesh);

  let tabs = $derived.by<Array<{ id: Tab; label: string }>>(() => [
    ...[
      { id: 'mesh', label: i18n.t('calibrations.section.mesh'), show: meshAvailable },
      { id: 'probe', label: i18n.t('calibrations.section.probe'), show: probeAvailable },
      { id: 'heaters', label: i18n.t('calibrations.section.heaters'), show: heatersAvailable },
      { id: 'shaper', label: i18n.t('calibrations.section.shaper'), show: shaperAvailable },
    ].filter((t) => t.show),
    ...extTabs.map((t) => ({ id: t.ref, label: t.title })),
  ]);

  // The keyboard controller reads the same live list as the rendered tabs, including extensions.
  const bindLeft = (element: HTMLElement) => controls.bind(element, {
    id: 'tab-left', enabled: () => tabs.length > 1,
    run: () => { tab = visualTabStep('left', tabs.map(t => t.id), tab) ?? tab; },
  });
  const bindRight = (element: HTMLElement) => controls.bind(element, {
    id: 'tab-right', enabled: () => tabs.length > 1,
    run: () => { tab = visualTabStep('right', tabs.map(t => t.id), tab) ?? tab; },
  });

  // deep-link ?section=…; belts уводит в shaper-таб; вкладка дополнения — ?section=<plugin>/<id>
  $effect(() => {
    const s = params.section;
    if (!s) return;
    const mapped: Tab = s === 'belts' ? 'shaper' : s;
    if (tabs.some((t) => t.id === mapped)) tab = mapped;
  });

  $effect(() => {
    if (!tabs.some((t) => t.id === tab)) tab = tabs[0]?.id ?? 'shaper';
  });

  $effect(() => { void tabs; void tab; api.actions.invalidate(); });

  let helpTitle = $derived.by(() => {
    if (tab === 'probe') return i18n.t('calibrations.section.probe');
    if (tab === 'heaters') return i18n.t('calibrations.section.heaters');
    if (tab === 'mesh') return i18n.t('calibrations.section.mesh');
    return i18n.t('calibrations.section.shaper');
  });
</script>

{#if !klippy.ready}
  <div class="card gate"><KlipperNotReady /></div>
{:else if tabs.length === 0}
  <div class="card"><p class="empty">{i18n.t('calibrations.empty')}</p></div>
{:else}
  <div class="card" use:bindLeft use:bindRight>
    <div class="tabrow">
      <div class="tabs" role="tablist">
        {#each tabs as t (t.id)}
          <button
            class="tab"
            class:active={tab === t.id}
            role="tab"
            aria-selected={tab === t.id}
            use:clickAction={{ id: ['mesh', 'probe', 'heaters', 'shaper'].includes(t.id) ? `tab-${t.id}` : 'select-page-tab',
              titleKey: 'calibrations.pageTitle',
              params: ['mesh', 'probe', 'heaters', 'shaper'].includes(t.id) ? undefined : () => ({ tab: t.id }),
              run: () => { tab = t.id; } }}
            use:contextAction={{ id: 'open-shaper-chooser', enabled: () => t.id === 'shaper' && shaperAlternatives,
              preventDefault: t.id === 'shaper' && shaperAlternatives,
              params: () => ({ tab: t.id }), run: (_ctx, _signal, element) => api.extensions.openChooser('shaper', element as HTMLElement) }}
          >
            {t.label}
          </button>
        {/each}
      </div>
    </div>

    <div class="body">
      {#if tab === 'shaper'}
        <ExtensionPoint point="shaper">
          {#snippet original()}
            <ShaperContent />
          {/snippet}
        </ExtensionPoint>
      {:else if tab === 'probe'}
        <ExtensionPoint point="panel-probe">
          {#snippet original()}<ProbeContent />{/snippet}
        </ExtensionPoint>
        <ExtensionPoint point="panels-probe" />
      {:else if tab === 'heaters'}
        <ExtensionPoint point="panel-heaters">
          {#snippet original()}<HeatersContent requestedHeater={params.heater ?? ''} />{/snippet}
        </ExtensionPoint>
        <ExtensionPoint point="panels-heaters" />
      {:else if tab === 'mesh'}
        <MeshContent />
      {:else}
        <ExtensionPoint point="tabs" only={tab} />
      {/if}
    </div>
  </div>
{/if}

<style>
  .card {
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-sm);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .card.gate { align-items: center; justify-content: center; padding: var(--space-xl); }
  .tabrow {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    padding: var(--space-xs) var(--space-sm) 0;
    border-bottom: 1px solid var(--border-color);
    flex-shrink: 0;
  }
  .tabs { display: flex; gap: 2px; flex: 1; min-width: 0; overflow-x: auto; }
  .tab {
    padding: var(--space-xs) var(--space-md);
    border: none;
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-sm);
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    cursor: pointer;
    white-space: nowrap;
  }
  .tab:hover { background: var(--bg-surface-hover); }
  .tab.active { background: var(--bg-surface-active); color: var(--accent); font-weight: 600; }
  .body {
    padding: var(--space-md);
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    min-height: 0;
  }
  .empty { color: var(--text-muted); text-align: center; padding: var(--space-lg); margin: 0; }
  /* container: панели внутри адаптируются по ширине страницы, а не окна (сайдбар и правая
     панель сужают область). Пороги — @container 720px (столбец) и 480px (компакт). */
  :global(mpu-calibrations-page) {
    display: flex; flex-direction: column; width: 100%; min-height: 100%;
    container-type: inline-size;
  }

  @container (max-width: 480px) {
    .body { padding: var(--space-sm); gap: var(--space-sm); }
    .tab { min-height: 40px; padding-inline: var(--space-sm); }
  }
</style>
