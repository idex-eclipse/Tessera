<script lang="ts">
  import { usePluginApi } from '../../../../../../plugin-sdk/src/svelte/index';
  import { useCalibrations } from '../../../../data/use-calibrations.svelte.ts';
  import { refreshGallery } from '../../../../state/shaper-state.svelte.ts';
  import { calibrationControls } from '../../../../actions.ts';
  import { watchSettings } from '../../../../../shared/settings/watch-settings';
  import Icon from '../../../../../shared/icons/Icon.svelte';

  const api = usePluginApi();
  const i18n = api.i18n;
  const store = useCalibrations(api);
  const controls = calibrationControls(api);
  const clickAction = controls.click;
  const changeAction = controls.change;

  // The legacy single-axis toolbar cannot edit both graph commands at once.
  let activeAxis = $derived(store.shaperState.axis === 'XY' ? 'X' : store.shaperState.axis);

  const DEFAULT_CMD: Record<'X' | 'Y', string> = {
    X: 'generate_x_shaper_graph',
    Y: 'generate_y_shaper_graph',
  };

  function readSettings(): void {
    store.shaperState.cmd.X = api.settingsFor(api.printer.id).get<string>('shaperCmdX') ?? DEFAULT_CMD.X;
    store.shaperState.cmd.Y = api.settingsFor(api.printer.id).get<string>('shaperCmdY') ?? DEFAULT_CMD.Y;
    store.shaperState.beltsEnabled = api.settingsFor(api.printer.id).get<boolean>('beltsEnabled') ?? false;
  }

  $effect(() => {
    readSettings();
    // The settings subscription must move with the active printer.
    return watchSettings(api, readSettings);
  });

  function setCmd(v: string): void {
    if (store.shaperState.axis === 'XY') return;
    store.shaperState.cmd[store.shaperState.axis] = v;
    api.settingsFor(api.printer.id).set(store.shaperState.axis === 'X' ? 'shaperCmdX' : 'shaperCmdY', v);
  }

  function toggleBelts(on: boolean): void {
    store.shaperState.beltsEnabled = on;
    api.settingsFor(api.printer.id).set('beltsEnabled', on);
  }
</script>

<div class="toolbar">
  <label class="cmd-select">
    <span class="lbl">{i18n.t('calibrations.shaper.shellCmd')} {store.shaperState.axis}</span>
    <select class="select" value={store.shaperState.cmd[activeAxis]} disabled={store.shaperState.axis === 'XY'}
      use:changeAction={{ id: 'set-legacy-shaper-command', target: 'printer',
        eventParams: event => ({ value: (event.currentTarget as HTMLSelectElement).value }),
        run: ctx => setCmd((ctx.params.value ?? '')) }}>
      {#if !store.state.shellCommands.includes(store.shaperState.cmd[activeAxis])}
        <option value={store.shaperState.cmd[activeAxis]}>{store.shaperState.cmd[activeAxis]}</option>
      {/if}
      {#each store.state.shellCommands as c (c)}
        <option value={c}>{c}</option>
      {/each}
    </select>
  </label>

  <button class="icon-btn" title={i18n.t('calibrations.shaper.refreshGallery')}
    use:clickAction={{ id: 'refresh-shaper-gallery', target: 'printer', titleKey: 'calibrations.shaper.refreshGallery',
      run: ctx => refreshGallery(store.shaperState, api.moonrakerFor(ctx.printerId!)) }}>
    <Icon name="refresh" size={14} />
  </button>

  <span class="spacer"></span>

  <label class="switch" title={i18n.t('calibrations.belts.enableHint')}>
    <input type="checkbox" checked={store.shaperState.beltsEnabled}
      use:changeAction={{ id: 'toggle-legacy-belts', target: 'printer',
        eventParams: event => ({ value: String((event.currentTarget as HTMLInputElement).checked) }),
        run: ctx => toggleBelts((ctx.params.value ?? '') === 'true') }} />
    <span>{i18n.t('calibrations.belts.short')}</span>
  </label>
</div>

<style>
  .toolbar { display: flex; align-items: center; gap: var(--space-sm); flex-wrap: wrap; }
  .cmd-select { display: flex; align-items: center; gap: var(--space-xs); }
  .lbl { font-size: var(--font-size-sm); color: var(--text-muted); white-space: nowrap; }
  .select {
    background: var(--bg-surface);
    color: var(--text-primary);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
    padding: 2px var(--space-xs);
    max-width: 220px;
  }
  .icon-btn {
    display: flex; align-items: center; justify-content: center;
    width: 28px; height: 28px; border: none; border-radius: var(--radius-sm);
    background: transparent; color: var(--text-muted); cursor: pointer;
  }
  .icon-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .spacer { flex: 1; }
  .switch {
    display: flex; align-items: center; gap: var(--space-xs);
    font-size: var(--font-size-sm); color: var(--text-secondary); cursor: pointer;
  }
  .switch input { cursor: pointer; }

  /* сенсорный указатель (а не узкое окно): зона нажатия ≥ 36px */
  @media (pointer: coarse) {
    .icon-btn { width: 36px; height: 36px; }
  }
</style>
