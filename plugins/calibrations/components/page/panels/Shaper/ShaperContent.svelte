<script lang="ts">
  import Loader from '../../../../../shared/loader/Loader.svelte';
  import { ExtensionPoint, usePluginApi } from '../../../../../../plugin-sdk/src/svelte/index';
  import { watchSettings } from '../../../../../shared/settings/watch-settings';
  import '../../../../../shared/responsive/card-table.css';
  import { useCalibrations } from '../../../../data/use-calibrations.svelte.ts';
  import { gcode, runGcode, runGcodeLines, shaperRunLines } from '../../../../lib/commands.ts';
  import { calibrationControls } from '../../../../actions.ts';
  import {
    resetShaperState,
    refreshGallery,
    takeBaseline,
    diffArtifacts,
    gallerySorted,
    releasePreview,
  } from '../../../../state/shaper-state.svelte.ts';
  import BeltsContent from '../BeltsCompare/BeltsContent.svelte';
  import ShaperHelp from './ShaperPanelHelp.svelte';
  import BeltsHelp from '../BeltsCompare/BeltsHelp.svelte';
  import GraphsContent from '../ShaperGraph/GraphsContent.svelte';
  import GraphsHelp from '../ShaperGraph/GraphsPanelHelp.svelte';
  import HeaderHelp from '../../../../../shared/header-help/HeaderHelp.svelte';
  import ConfirmDialog from '../../../../../shared/confirm-dialog.svelte';
  import Icon from '../../../../../shared/icons/Icon.svelte';

  const api = usePluginApi();
  const i18n = api.i18n;
  const store = useCalibrations(api);
  const controls = calibrationControls(api);
  const clickAction = controls.click;
  const changeAction = controls.change;
  const inputAction = controls.input;
  let rootEl = $state<HTMLDivElement | null>(null);
  const helpTrigger = (id: string) => (node: HTMLButtonElement, toggle: () => void) => {
    const mounted = controls.click(node, { id, run: toggle });
    return () => mounted.destroy();
  };
  const helpShaper = helpTrigger('toggle-shaper-help');
  const helpBelts = helpTrigger('toggle-belts-help');
  const helpGraphs = helpTrigger('toggle-graphs-help');

  const DEFAULT_CMD: Record<'X' | 'Y', string> = {
    X: 'generate_x_shaper_graph',
    Y: 'generate_y_shaper_graph',
  };
  const DEFAULT_BELTS_CMD = 'generate_belts_graph';

  let saveOpen = $state(false);
  let shaperMenuOpen = $state(false);
  let beltsMenuOpen = $state(false);
  
  // ref для автопрокрутки session-log
  let sessionLogEl = $state<HTMLPreElement | null>(null);

  type SelAction = 'test' | 'calib' | 'pipe';
  let selected = $state<SelAction>('test');

  // settings-поля обеих панелей читаются здесь (меню шапок пишут туда же)
  $effect(() => {
    const readSettings = () => {
      store.shaperState.cmd.X = api.settingsFor(api.printer.id).get<string>('shaperCmdX') ?? DEFAULT_CMD.X;
      store.shaperState.cmd.Y = api.settingsFor(api.printer.id).get<string>('shaperCmdY') ?? DEFAULT_CMD.Y;
      store.shaperState.kinematics = api.settingsFor(api.printer.id).get<'auto' | 'corexy' | 'delta'>('beltsKinematics') ?? 'auto';
      store.shaperState.beltsCmd = api.settingsFor(api.printer.id).get<string>('beltsCmd') ?? DEFAULT_BELTS_CMD;
      store.shaperState.beltsForceShow = api.settingsFor(api.printer.id).get<boolean>('beltsForceShow') ?? false;
    };
    readSettings();
    // watchSettings re-binds to the new printer and re-reads on every switch, so the printer
    // handler below only has to reset the run state (settings fields are deliberately kept).
    const offSettings = watchSettings(api, readSettings);
    const offPrinter = api.onPrinterChange(() => {
      resetShaperState(store.shaperState);
      // Resolve after the switch so the refresh cannot target the previous printer.
      void refreshGallery(store.shaperState, api.moonrakerFor(api.printer.id));
    });
    void refreshGallery(store.shaperState, api.moonrakerFor(api.printer.id));
    return () => {
      offSettings();
      offPrinter();
      releasePreview(store.shaperState);
    };
  });

  // закрытие меню по клику вне и по Esc
  $effect(() => {
    function onClick(e: MouseEvent) {
      const t = e.target as HTMLElement;
      if (!t.closest('[data-menu="shaper"]')) shaperMenuOpen = false;
      if (!t.closest('[data-menu="belts"]')) beltsMenuOpen = false;
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        shaperMenuOpen = false;
        beltsMenuOpen = false;
      }
    }
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey);
    };
  });

  $effect(() => {
    void store.shaperState.sessionLog.length;
    if (sessionLogEl) {
      sessionLogEl.scrollTop = sessionLogEl.scrollHeight;
    }
  });

  let isPrinting = $derived(
    store.state.printState === 'printing' || store.state.printState === 'paused',
  );
  let notHomed = $derived(store.state.homedAxes !== 'xyz');
  let items = $derived(gallerySorted(store.shaperState));
  let axes = $derived.by<('X' | 'Y')[]>(() => store.shaperState.axis === 'XY' ? ['X', 'Y'] : [store.shaperState.axis]);

  let detectedKinematics = $derived(store.state.kinematics);
  let beltsVisible = $derived.by(() => {
    const k = store.shaperState.kinematics !== 'auto' ? store.shaperState.kinematics : detectedKinematics;
    return k === 'corexy' || k === 'delta' || store.shaperState.beltsForceShow;
  });

  // --- writers для меню шапок ---
  function setCmd(axis: 'X' | 'Y', v: string): void {
    store.shaperState.cmd[axis] = v;
    api.settingsFor(api.printer.id).set(axis === 'X' ? 'shaperCmdX' : 'shaperCmdY', v);
  }
  function setBeltsForceShow(on: boolean): void {
    store.shaperState.beltsForceShow = on;
    api.settingsFor(api.printer.id).set('beltsForceShow', on);
  }
  function setKinematics(v: 'auto' | 'corexy' | 'delta'): void {
    store.shaperState.kinematics = v;
    api.settingsFor(api.printer.id).set('beltsKinematics', v);
  }
  function setBeltsCmd(v: string): void {
    store.shaperState.beltsCmd = v;
    api.settingsFor(api.printer.id).set('beltsCmd', v);
  }

  // --- композеры строк ---
  /** Share documented frequency bounds between resonance tests and calibration. */
  function frequencyOptions(): { freqStart?: number; freqEnd?: number; hzPerSec?: number } {
    const opts: { freqStart?: number; freqEnd?: number; hzPerSec?: number } = {};
    const fs = Number(store.shaperState.freqStart);
    const fe = Number(store.shaperState.freqEnd);
    const hz = Number(store.shaperState.hzPerSec);
    if (store.shaperState.freqStart.trim() !== '' && Number.isFinite(fs)) opts.freqStart = fs;
    if (store.shaperState.freqEnd.trim() !== '' && Number.isFinite(fe)) opts.freqEnd = fe;
    if (store.shaperState.hzPerSec.trim() !== '' && Number.isFinite(hz)) opts.hzPerSec = hz;
    return opts;
  }

  function testScript(axis: 'X' | 'Y'): string {
    return gcode.testResonances(axis, frequencyOptions());
  }

  function calibrateScript(axis: 'X' | 'Y'): string {
    return gcode.shaperCalibrate(axis, frequencyOptions());
  }

  /** The preview and Run must read the same sequence, including every pause. */
  let lines = $derived.by<string[]>(() => {
    return shaperRunLines(selected, axes, testScript, calibrateScript, {
      X: store.shaperState.cmd.X || DEFAULT_CMD.X,
      Y: store.shaperState.cmd.Y || DEFAULT_CMD.Y,
    });
  });

  function beginRun(key: string): void {
    store.shaperState.busy = key;
    store.shaperState.runDone = false;
    store.shaperState.sessionLog = [];
    store.shaperState.fitted = [];
    store.shaperState.recommended = null;
    store.shaperState.lastArtifacts = [];
  }

  async function run(printerId: string, signal: AbortSignal): Promise<void> {
    if (store.shaperState.busy !== '' || isPrinting || notHomed) return;

    // Capture commands and printer before awaiting so the run stays on its starting printer.
    const commands = [...lines];
    const handle = api.moonrakerFor(printerId);
    beginRun(selected);
    if (selected === 'pipe') takeBaseline(store.shaperState);
    try {
      await runGcodeLines(handle, commands, signal);
      if (!signal.aborted && selected === 'pipe' && api.printer.id === printerId) {
        await refreshGallery(store.shaperState, handle);
        store.shaperState.lastArtifacts = diffArtifacts(store.shaperState);
      }
    } catch (e) {
      console.error('[calibrations] run failed:', e);
    } finally {
      store.shaperState.busy = '';
      store.shaperState.runDone = true;
    }
  }

  async function applyRecommended(printerId: string): Promise<void> {
    const rec = store.shaperState.recommended;
    // A combined run has two recommendations; the shared summary cannot identify both.
    if (!rec || store.shaperState.busy !== '' || store.shaperState.axis === 'XY') return;
    store.shaperState.busy = 'apply';
    try {
      await runGcode(
        api.moonrakerFor(printerId),
        gcode.setInputShaper({
          [`SHAPER_TYPE_${store.shaperState.axis}`]: rec.name,
          [`SHAPER_FREQ_${store.shaperState.axis}`]: rec.freq,
        }),
      );
    } catch (e) {
      console.error('[calibrations] SET_INPUT_SHAPER failed:', e);
    } finally {
      store.shaperState.busy = '';
    }
  }

  /** Home all axes before resonance measurements, as in the Shake&Tune panel. */
  async function park(printerId: string): Promise<void> {
    if (store.shaperState.busy !== '' || isPrinting) return;
    const handle = api.moonrakerFor(printerId);
    store.shaperState.busy = 'park';
    try {
      await runGcode(handle, 'G28');
    } catch (e) {
      console.error('[calibrations] G28 failed:', e);
    } finally {
      store.shaperState.busy = '';
    }
  }

  async function confirmSave(printerId: string): Promise<void> {
    saveOpen = false;
    store.shaperState.busy = 'save';
    try { await runGcode(api.moonrakerFor(printerId), gcode.saveConfig()); }
    finally { store.shaperState.busy = ''; }
  }
  const bindConfirm = (element: HTMLElement) => controls.bind(element, {
    id: 'confirm-save-config', target: 'printer', titleKey: 'calibrations.saveConfig',
    enabled: () => saveOpen && store.shaperState.busy === '' && !isPrinting,
    run: ctx => confirmSave(ctx.printerId!),
  });
  const bindClose = (element: HTMLElement) => controls.bind(element, {
    id: 'close-save-config', run: () => { saveOpen = false; },
  });
  function invoke(id: string): void { if (rootEl) void api.actions.view(rootEl).invoke(id); }
</script>

<div class="stack" bind:this={rootEl} use:bindConfirm use:bindClose>
  <!-- ============ Панель Shapers ============ -->
  <ExtensionPoint point="panel-shaper">
  {#snippet original()}
  <section class="panel">
    <header class="panel-header">
      <span class="panel-title">{i18n.t('calibrations.section.shaper')}</span>
      <div class="header-actions">
        <div class="menu-wrap" data-menu="shaper">
          <button
            class="icon-btn"
            use:clickAction={{ id: 'toggle-shaper-settings', stopPropagation: true,
              run: () => { shaperMenuOpen = !shaperMenuOpen; } }}
            title={i18n.t('calibrations.shaper.settings')}
            aria-label={i18n.t('calibrations.shaper.settings')}
          >
            <Icon name="settings" size={14} />
          </button>
          {#if shaperMenuOpen}
            <div class="menu" role="menu">
              <label class="menu-item">
                <span class="menu-label">{i18n.t('calibrations.shaper.shellCmd')} X</span>
                <select
                  class="select"
                  value={store.shaperState.cmd.X}
                  use:changeAction={{ id: 'set-shaper-command-x', target: 'printer',
                    eventParams: event => ({ value: (event.currentTarget as HTMLSelectElement).value }),
                    run: ctx => setCmd('X', (ctx.params.value ?? '')) }}
                >
                  {#if !store.state.shellCommands.includes(store.shaperState.cmd.X)}
                    <option value={store.shaperState.cmd.X}>{store.shaperState.cmd.X}</option>
                  {/if}
                  {#each store.state.shellCommands as c (c)}
                    <option value={c}>{c}</option>
                  {/each}
                </select>
              </label>

              <label class="menu-item">
                <span class="menu-label">{i18n.t('calibrations.shaper.shellCmd')} Y</span>
                <select
                  class="select"
                  value={store.shaperState.cmd.Y}
                  use:changeAction={{ id: 'set-shaper-command-y', target: 'printer',
                    eventParams: event => ({ value: (event.currentTarget as HTMLSelectElement).value }),
                    run: ctx => setCmd('Y', (ctx.params.value ?? '')) }}
                >
                  {#if !store.state.shellCommands.includes(store.shaperState.cmd.Y)}
                    <option value={store.shaperState.cmd.Y}>{store.shaperState.cmd.Y}</option>
                  {/if}
                  {#each store.state.shellCommands as c (c)}
                    <option value={c}>{c}</option>
                  {/each}
                </select>
              </label>

              <div class="menu-sep"></div>

              <label class="menu-item menu-switch">
                <input
                  type="checkbox"
                  checked={store.shaperState.beltsForceShow}
                  use:changeAction={{ id: 'set-belts-force-show', target: 'printer',
                    eventParams: event => ({ value: String((event.currentTarget as HTMLInputElement).checked) }),
                    run: ctx => setBeltsForceShow((ctx.params.value ?? '') === 'true') }}
                />
                <span>{i18n.t('calibrations.belts.forceShow')}</span>
              </label>
            </div>
          {/if}
        </div>

        <HeaderHelp title={i18n.t('calibrations.section.shaper')} bindTrigger={helpShaper}>
          <ShaperHelp />
        </HeaderHelp>
      </div>
    </header>

    <div class="panel-body">
      <!-- параметры команд (кормят превью) -->
      <div class="row controls">
        <label class="field">
          <span class="label">{i18n.t('calibrations.shaper.axis')}</span>
          <select class="select" value={store.shaperState.axis} disabled={store.shaperState.busy !== ''}
            use:changeAction={{ id: 'set-shaper-axis', eventParams: event => ({ value: (event.currentTarget as HTMLSelectElement).value }),
              run: ctx => { const value = ctx.params.value;
                if (value === 'X' || value === 'Y' || value === 'XY') store.shaperState.axis = value; } }}>
            <option value="X">X</option>
            <option value="Y">Y</option>
            <option value="XY">X + Y</option>
          </select>
        </label>
        <label class="field">
          <span class="label">{i18n.t('calibrations.shaper.freqStart')}</span>
          <input class="input" type="number" step="0.1" placeholder="5" value={store.shaperState.freqStart} disabled={store.shaperState.busy !== ''}
            use:inputAction={{ id: 'set-shaper-freq-start', eventParams: event => ({ value: (event.currentTarget as HTMLInputElement).value }),
              run: ctx => { store.shaperState.freqStart = (ctx.params.value ?? ''); } }} />
        </label>
        <label class="field">
          <span class="label">{i18n.t('calibrations.shaper.freqEnd')}</span>
          <input class="input" type="number" step="0.1" placeholder="133.3" value={store.shaperState.freqEnd} disabled={store.shaperState.busy !== ''}
            use:inputAction={{ id: 'set-shaper-freq-end', eventParams: event => ({ value: (event.currentTarget as HTMLInputElement).value }),
              run: ctx => { store.shaperState.freqEnd = (ctx.params.value ?? ''); } }} />
        </label>
        <label class="field">
          <span class="label">{i18n.t('calibrations.shaper.hzPerSec')}</span>
          <input class="input" type="number" step="0.1" placeholder="1" value={store.shaperState.hzPerSec} disabled={store.shaperState.busy !== ''}
            use:inputAction={{ id: 'set-shaper-hz-per-sec', eventParams: event => ({ value: (event.currentTarget as HTMLInputElement).value }),
              run: ctx => { store.shaperState.hzPerSec = (ctx.params.value ?? ''); } }} />
        </label>
      </div>

      {#if notHomed}
        <p class="hint warn">{i18n.t('calibrations.shaper.notHomedHint')}</p>
      {/if}

      <!-- селектор действия -->
      <div class="sel-row">
        <button class="sel-btn" class:active={selected === 'test'} disabled={store.shaperState.busy !== ''}
          use:clickAction={{ id: 'select-shaper-run', params: () => ({ mode: 'test' }), run: () => { selected = 'test'; } }}>
          {i18n.t('calibrations.shaper.test')}
        </button>
        <button class="sel-btn" class:active={selected === 'calib'} disabled={store.shaperState.busy !== ''}
          use:clickAction={{ id: 'select-shaper-run', params: () => ({ mode: 'calib' }), run: () => { selected = 'calib'; } }}>
          {i18n.t('calibrations.shaper.calibrate')}
        </button>
        <button class="sel-btn" class:active={selected === 'pipe'} disabled={store.shaperState.busy !== ''}
          use:clickAction={{ id: 'select-shaper-run', params: () => ({ mode: 'pipe' }), run: () => { selected = 'pipe'; } }}>
          {i18n.t('calibrations.shaper.testAndGraph')}
        </button>
      </div>

      <!-- единая панель отправки -->
      <div class="send-block">
        <code class="gcode mono" title={lines.join('\n')}>
          {#if lines.length === 1}
            {lines[0]}
          {:else}
            {#each lines as l, i (i)}<span class="gline">{i + 1}. {l}</span>{/each}
          {/if}
        </code>
        <div class="btn-row">
          <button class="btn" disabled={store.shaperState.busy !== '' || isPrinting}
            use:clickAction={{ id: 'home-shaper-axes', target: 'printer', titleKey: 'calibrations.shaper.park',
              enabled: () => store.shaperState.busy === '' && !isPrinting, run: ctx => park(ctx.printerId!) }}>
            {i18n.t('calibrations.shaper.park')}
          </button>
          <button class="btn primary" disabled={store.shaperState.busy !== '' || isPrinting || notHomed}
            use:clickAction={{ id: 'run-shaper', target: 'printer', titleKey: 'calibrations.run',
              enabled: () => store.shaperState.busy === '' && !isPrinting && !notHomed,
              run: (ctx, signal) => run(ctx.printerId!, signal) }}>
            {#if store.shaperState.busy !== ''}
              <Loader size="sm" inline text="" /> {i18n.t('calibrations.running')}
            {:else}
              <Icon name="play" size={14} /> {i18n.t('calibrations.run')}
            {/if}
          </button>
        </div>
      </div>

      <!-- live-чипы -->
      {#if store.shaperState.fitted.length > 0 || store.shaperState.recommended}
        <div class="chips">
          {#each store.shaperState.fitted as f (`${f.name}-${f.freq}`)}
            <span class="chip mono">{f.name} {f.freq.toFixed(1)}Hz</span>
          {/each}
          {#if store.shaperState.recommended}
            <span class="chip accent mono">
              {i18n.t('calibrations.shaper.recommended')}: {store.shaperState.recommended.name} @ {store.shaperState.recommended.freq.toFixed(1)}Hz
            </span>
          {/if}
        </div>
      {/if}

      <!-- итоги прогона -->
      {#if store.shaperState.runDone}
        {#if store.shaperState.fitted.length > 0}
          <table class="table card-table">
            <thead>
              <tr>
                <th>{i18n.t('calibrations.shaper.table.shaper')}</th>
                <th>{i18n.t('calibrations.shaper.table.freq')}</th>
                <th>{i18n.t('calibrations.shaper.table.vib')}</th>
                <th>{i18n.t('calibrations.shaper.table.smooth')}</th>
              </tr>
            </thead>
            <tbody>
              {#each store.shaperState.fitted as f (`row-${f.name}-${f.freq}`)}
                <tr class:rec={store.shaperState.recommended?.name === f.name}>
                  <td data-label={i18n.t('calibrations.shaper.table.shaper')}>{f.name}</td>
                  <td class="mono" data-label={i18n.t('calibrations.shaper.table.freq')}>{f.freq.toFixed(1)}</td>
                  <td class="mono" data-label={i18n.t('calibrations.shaper.table.vib')}>{f.vib.toFixed(1)}%</td>
                  <td class="mono" data-label={i18n.t('calibrations.shaper.table.smooth')}>{f.smooth.toFixed(3)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}

        <div class="row btn-row">
          <button class="btn" disabled={!store.shaperState.recommended || store.shaperState.busy !== '' || store.shaperState.axis === 'XY'}
            use:clickAction={{ id: 'apply-shaper-recommendation', target: 'printer', titleKey: 'calibrations.shaper.apply',
              enabled: () => Boolean(store.shaperState.recommended) && store.shaperState.busy === '' && store.shaperState.axis !== 'XY',
              run: ctx => applyRecommended(ctx.printerId!) }}>
            {i18n.t('calibrations.shaper.apply')}
          </button>
          <button class="btn primary" disabled={store.shaperState.busy !== '' || isPrinting}
            use:clickAction={{ id: 'open-save-config', enabled: () => store.shaperState.busy === '' && !isPrinting,
              run: () => { saveOpen = true; } }}>
            <Icon name="save" size={14} />
            {i18n.t('calibrations.saveConfig')}
          </button>
          {#if !store.shaperState.recommended}
            <span class="chip warn-chip">{i18n.t('calibrations.shaper.verboseHint')}</span>
          {/if}
        </div>
      {/if}

      <!-- session-log -->
      {#if store.shaperState.sessionLog.length > 0}
        <div class="log">
          <span class="label">{i18n.t('calibrations.shaper.sessionLog')}</span>
          <pre bind:this={sessionLogEl}>
            {#each store.shaperState.sessionLog as line (line)}
              <span class:err={line.startsWith('!!')}>{line}</span>
            {/each}
          </pre>
        </div>
      {/if}
    </div>
  </section>
  {/snippet}
  </ExtensionPoint>

  <!-- ============ Панель Belts (авто по кинематике) ============ -->
  {#if beltsVisible}
    <ExtensionPoint point="panel-belts">
    {#snippet original()}
    <section class="panel">
      <header class="panel-header">
        <span class="panel-title">{i18n.t('calibrations.belts.title')}</span>
        <div class="header-actions">
          <div class="menu-wrap" data-menu="belts">
            <button
              class="icon-btn"
              use:clickAction={{ id: 'toggle-belts-settings', stopPropagation: true,
                run: () => { beltsMenuOpen = !beltsMenuOpen; } }}
              title={i18n.t('calibrations.shaper.settings')}
              aria-label={i18n.t('calibrations.shaper.settings')}
            >
              <Icon name="settings" size={14} />
            </button>
            {#if beltsMenuOpen}
              <div class="menu" role="menu">
                <label class="menu-item">
                  <span class="menu-label">{i18n.t('calibrations.belts.kinematics')}</span>
                  <select
                    class="select"
                    value={store.shaperState.kinematics}
                    use:changeAction={{ id: 'set-belts-kinematics', target: 'printer',
                      eventParams: event => ({ value: (event.currentTarget as HTMLSelectElement).value }),
                      run: ctx => { const value = ctx.params.value;
                        if (value === 'auto' || value === 'corexy' || value === 'delta') setKinematics(value); } }}
                  >
                    <option value="auto">{i18n.t('calibrations.belts.auto')}</option>
                    <option value="corexy">CoreXY</option>
                    <option value="delta">Delta</option>
                  </select>
                </label>

                <label class="menu-item">
                  <span class="menu-label">{i18n.t('calibrations.belts.cmd')}</span>
                  <select
                    class="select"
                    value={store.shaperState.beltsCmd}
                    use:changeAction={{ id: 'set-belts-command', target: 'printer',
                      eventParams: event => ({ value: (event.currentTarget as HTMLSelectElement).value }),
                      run: ctx => setBeltsCmd((ctx.params.value ?? '')) }}
                  >
                    {#if !store.state.shellCommands.includes(store.shaperState.beltsCmd)}
                      <option value={store.shaperState.beltsCmd}>{store.shaperState.beltsCmd}</option>
                    {/if}
                    {#each store.state.shellCommands as c (c)}
                      <option value={c}>{c}</option>
                    {/each}
                  </select>
                </label>
              </div>
            {/if}
          </div>

          <HeaderHelp title={i18n.t('calibrations.belts.title')} bindTrigger={helpBelts}>
            <BeltsHelp />
          </HeaderHelp>
        </div>
      </header>

      <div class="panel-body">
        <BeltsContent />
      </div>
    </section>
    {/snippet}
    </ExtensionPoint>
  {/if}

  <!-- ============ Панель Graphs ============ -->
  <ExtensionPoint point="panel-graphs">
  {#snippet original()}
  <section class="panel">
    <header class="panel-header">
      <span class="panel-title">{i18n.t('calibrations.graphs.title')}</span>
      <div class="header-actions">
        <button
          class="icon-btn"
          use:clickAction={{ id: 'refresh-shaper-gallery', target: 'printer', titleKey: 'calibrations.shaper.refreshGallery',
            run: ctx => refreshGallery(store.shaperState, api.moonrakerFor(ctx.printerId!)) }}
          title={i18n.t('calibrations.shaper.refreshGallery')}
        >
          <Icon name="refresh" size={14} />
        </button>
        <HeaderHelp title={i18n.t('calibrations.graphs.title')} bindTrigger={helpGraphs}>
          <GraphsHelp />
        </HeaderHelp>
      </div>
    </header>

    <div class="panel-body">
      <GraphsContent />
    </div>
  </section>
  {/snippet}
  </ExtensionPoint>

  <ExtensionPoint point="panels-shaper" />
</div>

{#if saveOpen}
  <ConfirmDialog
    open={saveOpen}
    title={i18n.t('calibrations.shaper.saveConfirmTitle')}
    message={i18n.t('calibrations.shaper.saveConfirmText')}
    confirmLabel={i18n.t('calibrations.shaper.saveConfig')}
    danger={true}
    onConfirm={() => invoke('confirm-save-config')}
    onClose={() => invoke('close-save-config')}
  />
{/if}

<style>
  .stack { display: flex; flex-direction: column; gap: var(--space-md); }

  .panel {
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-sm);
    overflow: hidden;
    display: flex; flex-direction: column;
  }
  .panel-header {
    display: flex; align-items: center; gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
    border-bottom: 1px solid var(--border-color);
  }
  .panel-title {
    flex: 1; min-width: 0;
    font-size: var(--font-size-md); font-weight: 600; color: var(--text-primary);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .header-actions { display: flex; align-items: center; gap: var(--space-xs); flex-shrink: 0; }
  .panel-body {
    padding: var(--space-md);
    display: flex; flex-direction: column; gap: var(--space-sm);
  }

  .row { display: flex; align-items: center; gap: var(--space-sm); flex-wrap: wrap; }
  .controls { align-items: flex-end; }
  .field { display: flex; flex-direction: column; gap: 2px; }
  .label { font-size: var(--font-size-sm); color: var(--text-secondary); }
  .select, .input {
    background: var(--bg-surface); color: var(--text-primary);
    border: 1px solid var(--border-color); border-radius: var(--radius-sm);
    font-size: var(--font-size-sm); padding: var(--space-xs) var(--space-sm);
  }
  .input { width: min(92px, 100%); }
  .hint { margin: 0; color: var(--text-muted); font-size: var(--font-size-sm); }
  .hint.warn { color: var(--warning); }

  .sel-row { display: flex; gap: var(--space-xs); flex-wrap: wrap; }
  .sel-btn {
    display: inline-flex; align-items: center; gap: var(--space-xs);
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--border-color); border-radius: var(--radius-sm);
    background: transparent; color: var(--text-secondary);
    font-size: var(--font-size-sm); cursor: pointer;
  }
  .sel-btn:hover:not(:disabled) { background: var(--bg-surface-hover); }
  .sel-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .sel-btn.active { background: var(--bg-surface-active); color: var(--accent); border-color: var(--accent); }

  .send-block { display: flex; flex-direction: column; gap: var(--space-xs); }
  .gcode {
    display: block;
    direction: ltr; text-align: start;
    padding: var(--space-xs) var(--space-sm);
    background: var(--bg-surface-hover-no-override);
    border: 1px dashed var(--border-color);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
    color: var(--text-secondary);
    white-space: pre-wrap;
    word-break: break-all;
    user-select: text;
  }
  .gline { display: block; }

  .btn-row { gap: var(--space-xs); }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: var(--space-xs);
    padding: var(--space-xs) var(--space-md); border: 1px solid var(--border-color);
    border-radius: var(--radius-sm); background: var(--bg-surface-hover);
    color: var(--text-primary); font-size: var(--font-size-sm); cursor: pointer;
  }
  .btn:hover:not(:disabled) { background: var(--bg-surface-active); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }

  .chips { display: flex; gap: var(--space-xs); flex-wrap: wrap; }
  .chip {
    padding: 1px 8px; border-radius: 999px; background: var(--bg-surface-hover);
    border: 1px solid var(--border-color); font-size: var(--font-size-sm); color: var(--text-secondary);
  }
  .chip.accent { border-color: var(--accent); color: var(--accent); font-weight: 600; }
  .chip.warn-chip { border-color: var(--warning); color: var(--warning); }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

  .table { width: 100%; border-collapse: collapse; font-size: var(--font-size-sm); }
  .table th, .table td {
    padding: var(--space-xs) var(--space-sm); text-align: start;
    border-bottom: 1px solid var(--border-color);
  }
  .table th { color: var(--text-muted); font-weight: 500; font-size: var(--font-size-sm); text-transform: uppercase; letter-spacing: 0.04em; }
  .table tr.rec td { color: var(--accent); font-weight: 600; }

  .log { display: flex; flex-direction: column; gap: var(--space-xs); }
  .log pre {
    margin: 0; direction: ltr; text-align: start; max-height: 160px; overflow-y: auto; padding: var(--space-sm);
    background: var(--bg-surface-hover); border: 1px solid var(--border-color);
    border-radius: var(--radius-sm); font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: var(--font-size-sm); color: var(--text-secondary); white-space: pre-wrap; word-break: break-word;
  }
  .log pre .err { color: var(--danger); }

  .icon-btn {
    display: flex; align-items: center; justify-content: center;
    width: 28px; height: 28px; border: none; border-radius: var(--radius-sm);
    background: transparent; color: var(--text-muted); cursor: pointer;
  }
  .icon-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }

  .menu-wrap { position: relative; }
  .menu {
    position: absolute; top: calc(100% + 4px); inset-inline-end: 0; z-index: 10;
    min-width: min(260px, calc(100cqw - 32px)); max-width: calc(100cqw - 32px); padding: var(--space-xs);
    background: var(--bg-surface); border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md, 0 4px 12px rgba(0, 0, 0, 0.15));
    display: flex; flex-direction: column; gap: 2px;
  }
  .menu-item {
    display: flex; align-items: center; gap: var(--space-sm);
    padding: var(--space-xs) var(--space-sm); border-radius: var(--radius-sm);
    font-size: var(--font-size-sm); color: var(--text-primary);
  }
  .menu-item:hover { background: var(--bg-surface-hover); }
  .menu-item .menu-label {
    flex: 1; min-width: 0; color: var(--text-secondary);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .menu-item .select { width: auto; min-width: 140px; max-width: 220px; }

  .menu-sep { height: 1px; background: var(--border-color); margin: 4px 0; }
  .menu-item.menu-switch { cursor: pointer; }
  .menu-item.menu-switch input { cursor: pointer; }


  /* сенсорный указатель (а не узкое окно): зона нажатия ≥ 36px */
  @media (pointer: coarse) {
    .icon-btn { width: 36px; height: 36px; }
  }
</style>
