<script lang="ts">
  import { usePluginApi } from '../../../../plugin-sdk/src/svelte/index';
  import { useCalibrations } from '../../data/use-calibrations.svelte';
  import { gcode, runGcode } from '../../lib/commands.ts';
  import { calibrationControls } from '../../actions.ts';
  import { useKlippyState } from '../../../shared/klippy-state/use-klippy-state.svelte';
  import KlippyNotReadyChip from '../../../shared/klippy-state/KlippyNotReady.svelte';
  import ConfirmDialog from '../../../shared/confirm-dialog.svelte';
  import Icon from '../../../shared/icons/Icon.svelte';
  import { placeChipPopover } from '../../../shared/popover-align.ts';

  let { params = {} }: { params?: Record<string, string> } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const store = useCalibrations(api);
  const klippy = useKlippyState(api);
  const controls = calibrationControls(api);
  const clickAction = controls.click;
  let rootEl = $state<HTMLDivElement | null>(null);

  let editMode = $derived(params.edit === '1');

  const STEPS = [0.05, 0.025, 0.01, 0.005];
  let step = $state(0.01);
  let busy = $state('');
  let saveOpen = $state(false);

  let refOffset = $derived.by(() => {
    const z = store.state.zOffsets;
    return z.probe ?? z.bltouch ?? z.endstop;
  });

  let delta = $derived(store.state.zOffsetLive ?? 0);
  let zHomed = $derived(store.state.homedAxes.includes('z'));
  let isPrinting = $derived(
    store.state.printState === 'printing' || store.state.printState === 'paused',
  );

  $effect(() => {
    if (store.state.loaded && store.livezState.baseline === null && refOffset != null) {
      store.setLivezBaselineFromRef(refOffset);
    }
  });

  let pendingSave = $derived(store.livezState.hasUnsavedApply);

  let missing = $derived(klippy.state === 'ready' && refOffset == null);
  /** A stored Z offset cannot authorize adjustment while Klippy is unavailable. */
  let disabled = $derived(editMode || klippy.state !== 'ready');

  const POPOVER_WIDTH = 240;
  let chipEl = $state<HTMLDivElement | null>(null);
  let popoverOpen = $state(false);
  let popoverStyle = $state('');

  function openPopover(): void {
    if (disabled) return;
    const rect = chipEl?.getBoundingClientRect();
    if (rect) {
      // Поповер растёт от начала строки: вправо в LTR, влево в RTL — проверяем нужный край.
      popoverStyle = placeChipPopover(rect, { width: POPOVER_WIDTH, height: 260 });
    }
    popoverOpen = true;
  }
  function closePopover(): void { popoverOpen = false; }

  $effect(() => {
    // Close both stages of the save flow if Klippy loses readiness.
    if (klippy.state !== 'ready') {
      popoverOpen = false;
      saveOpen = false;
    }
  });

  function fmtSigned(v: number): string {
    return `${v < 0 ? '-' : '+'}${Math.abs(v).toFixed(3)}`;
  }

  async function execSave(key: string, script: string, printerId: string): Promise<void> {
    if (busy !== '') return;
    busy = key;
    try {
      await runGcode(api.moonrakerFor(printerId), script);
    } finally {
      busy = '';
    }
  }

  // adjust сбрасывает hasUnsavedApply (новый adjust делает предыдущий apply устаревшим)
  function adjust(dir: 1 | -1, printerId: string): Promise<void> {
    store.resetLivezApply();
    return runGcode(api.moonrakerFor(printerId), gcode.setZAdjust(dir * step, zHomed));
  }

  async function saveOffset(printerId: string): Promise<void> {
    const d = delta;
    await execSave('apply', gcode.zOffsetApplyProbe(), printerId);
    if (api.printer.id === printerId) store.applyLivezOffset(d);
  }

  async function confirmSaveConfig(printerId: string): Promise<void> {
    saveOpen = false;
    await execSave('save', gcode.saveConfig(), printerId);
    if (api.printer.id === printerId) store.resetLivezState();
  }
  const bindConfirm = (element: HTMLElement) => controls.bind(element, {
    id: 'confirm-save-config', target: 'printer', titleKey: 'calibrations.saveConfig',
    enabled: () => saveOpen && busy === '' && !isPrinting,
    run: ctx => confirmSaveConfig(ctx.printerId!),
  });
  const bindClose = (element: HTMLElement) => controls.bind(element, {
    id: 'close-save-config', run: () => { saveOpen = false; },
  });
  function invoke(id: string): void { if (rootEl) void api.actions.view(rootEl).invoke(id); }
</script>

<div class="chip-root" bind:this={rootEl} use:bindConfirm use:bindClose>
  <div
    class="chip"
    class:interactive={!disabled}
    bind:this={chipEl}
    use:clickAction={{ id: 'open-livez-popover', enabled: () => !disabled, run: openPopover }}
    role="button"
    aria-disabled={disabled}
    tabindex={disabled ? -1 : 0}
    onkeydown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !disabled) { e.preventDefault(); void api.actions.view(e.currentTarget).invoke('open-livez-popover'); } }}
  >
    {#if klippy.state !== 'ready'}
      <KlippyNotReadyChip />
    {:else}
      <span class="stripe"></span>
      <span class="body">
        <span class="top">
          <span class="label">{i18n.t('calibrations.liveZ.chipSection')}</span>
          {#if refOffset != null}<span class="badge">{refOffset.toFixed(3)}</span>{/if}
        </span>
        <span class="bottom">
          <span class="kind" class:active={popoverOpen}><Icon name="kind-tuning" size={40} /></span>
          <span class="value">{fmtSigned(delta)}</span>
        </span>
      </span>
    {/if}
  </div>

  {#if popoverOpen && !missing && klippy.state === 'ready'}
    <div class="chip-popover-backdrop" use:clickAction={{ id: 'close-livez-popover', run: closePopover }} role="presentation"></div>
    <div class="chip-popover" style={popoverStyle}>
      <div class="cluster">
        <div class="steps">
          {#each STEPS as s (s)}
            <button class="cell" class:active={step === s}
              use:clickAction={{ id: 'select-livez-step', params: () => ({ step: String(s) }), run: () => { step = s; } }}>{s}</button>
          {/each}
        </div>
        <div class="ud">
          <button class="cell chev" use:clickAction={{ id: 'adjust-livez-up', target: 'printer',
            run: ctx => adjust(1, ctx.printerId!) }} title="+{step} mm">
            <Icon name="chevron-up" size={16} />
          </button>
          <button class="cell chev" use:clickAction={{ id: 'adjust-livez-down', target: 'printer',
            run: ctx => adjust(-1, ctx.printerId!) }} title="−{step} mm">
            <Icon name="chevron-down" size={16} />
          </button>
        </div>
      </div>

      <div class="saves">
        <button
          class="btn"
          disabled={busy !== ''}
          use:clickAction={{ id: 'apply-livez-offset', target: 'printer', titleKey: 'calibrations.liveZ.saveOffset',
            enabled: () => busy === '', run: ctx => saveOffset(ctx.printerId!) }}
          title={i18n.t('calibrations.liveZ.saveOffsetHint')}
        >
          {i18n.t('calibrations.liveZ.saveOffset')}
        </button>
        {#if pendingSave}
          <button
            class="btn primary"
            disabled={busy !== '' || isPrinting}
            use:clickAction={{ id: 'open-save-config', enabled: () => busy === '' && !isPrinting,
              run: () => { saveOpen = true; } }}
          >
            {i18n.t('calibrations.saveConfig')}
          </button>
        {/if}
      </div>
    </div>
  {/if}
</div>

{#if saveOpen && klippy.state === 'ready'}
  <ConfirmDialog
    open={saveOpen}
    title={i18n.t('calibrations.liveZ.saveConfirmTitle')}
    message={i18n.t('calibrations.liveZ.saveConfirmText')}
    confirmLabel={i18n.t('calibrations.liveZ.saveConfig')}
    danger={true}
    onConfirm={() => invoke('confirm-save-config')}
    onClose={() => invoke('close-save-config')}
  />
{/if}

<style>
  .chip-root { position: relative; height: 100%; }
  .chip {
    position: relative; display: flex; height: 100%;
    min-width: 104px; max-width: 240px;
    padding-block: 4px 6px; padding-inline: 12px 10px;
    border: 1px solid var(--border-color); border-radius: var(--radius-md);
    background: var(--bg-surface); overflow: hidden;
    transition: background var(--transition-fast), border-color var(--transition-fast), box-shadow var(--transition-fast);
  }
  .stripe { position: absolute; inset-inline-start: 0; top: 0; bottom: 0; width: 3px; background: var(--accent); }

  .body { display: flex; flex-direction: column; justify-content: space-between; gap: 2px; min-width: 0; flex: 1; }
  .top { display: flex; align-items: baseline; gap: 6px; min-width: 0; font-weight: 600; }
  .label { font-size: var(--font-size-lg); color: var(--accent); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
  .badge { font-family: ui-monospace, monospace; font-size: var(--font-size-sm); color: var(--text-muted); flex-shrink: 0; }

  .bottom { display: flex; align-items: center; gap: 6px; }
  .kind { display: flex; line-height: 0; color: var(--text-muted); opacity: 0.55; flex-shrink: 0; }
  .kind.active { color: var(--accent); }
  .value {
    margin-inline-start: auto; flex-shrink: 0;
    font-family: ui-monospace, monospace; font-size: var(--font-size-lg); font-weight: 700;
    color: var(--text-primary); font-variant-numeric: tabular-nums; line-height: 1;
  }

  .chip.interactive { cursor: pointer; }
  .chip.interactive:hover { box-shadow: var(--shadow-sm); border-color: color-mix(in srgb, var(--accent) 45%, var(--border-color)); }
  .chip.interactive:active { transform: translateY(1px); }

  .chip-popover-backdrop { position: fixed; inset: 0; z-index: 1000; }
  .chip-popover {
    position: fixed; z-index: 1001;
    background: var(--bg-surface); border: 1px solid var(--border-color);
    border-radius: var(--radius-md); box-shadow: var(--shadow-md);
    padding: var(--space-sm);
    display: flex; flex-direction: column; gap: var(--space-xs);
  }

  .cluster { display: grid; grid-template-columns: auto auto; gap: var(--space-xs); align-items: stretch; }
  .steps { display: grid; grid-template-columns: repeat(2, minmax(56px, auto)); gap: var(--space-xs); }
  .ud { display: flex; flex-direction: column; gap: var(--space-xs); }
  .cell {
    padding: var(--space-xs);
    border: 1px solid var(--border-color); border-radius: var(--radius-sm);
    background: transparent; color: var(--text-secondary);
    font-family: monospace; font-size: var(--font-size-sm); cursor: pointer;
    transition: background var(--transition-fast);
  }
  .cell:hover:not(:disabled) { background: var(--bg-surface-hover); }
  .cell:disabled { opacity: 0.5; cursor: not-allowed; }
  .cell.active { background: var(--bg-surface-active); color: var(--accent); border-color: var(--accent); }
  .chev { display: flex; align-items: center; justify-content: center; flex: 1; }

  .saves { display: flex; flex-direction: column; gap: var(--space-xs); }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: var(--space-xs);
    padding: var(--space-xs) var(--space-md);
    border: 1px solid var(--border-color); border-radius: var(--radius-sm);
    background: var(--bg-surface-hover); color: var(--text-primary);
    font-size: var(--font-size-sm); cursor: pointer; width: 100%;
  }
  .btn:hover:not(:disabled) { background: var(--bg-surface-active); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); font-weight: 600; }
</style>
