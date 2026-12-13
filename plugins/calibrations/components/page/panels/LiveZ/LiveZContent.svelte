<script lang="ts">
  import { usePluginApi } from '../../../../../../plugin-sdk/src/svelte/index';
  import { useCalibrations } from '../../../../data/use-calibrations.svelte.ts';
  import { gcode, runGcode } from '../../../../lib/commands.ts';
  import { calibrationControls } from '../../../../actions.ts';
  import ConfirmDialog from '../../../../../shared/confirm-dialog.svelte';
  import Icon from '../../../../../shared/icons/Icon.svelte';

  const api = usePluginApi();
  const i18n = api.i18n;
  const store = useCalibrations(api);
  const controls = calibrationControls(api);
  const clickAction = controls.click;
  let rootEl = $state<HTMLDivElement | null>(null);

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

<div class="livez" bind:this={rootEl} use:bindConfirm use:bindClose>
  <div class="rows">
    <div class="vrow">
      <span class="vlabel">{i18n.t('calibrations.liveZ.probeOffset')}</span>
      <span class="vvalue mono">{refOffset === null ? '—' : refOffset.toFixed(3)}</span>
    </div>
    <div class="vrow">
      <span class="vlabel">{i18n.t('calibrations.liveZ.offsetDelta')}</span>
      <span class="vvalue mono" class:active={delta !== 0}>{fmtSigned(delta)}</span>
    </div>
    {#if !zHomed}
      <p class="hint">{i18n.t('calibrations.liveZ.notHomed')}</p>
    {/if}
  </div>

  <div class="controls">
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
        <button class="btn primary" disabled={busy !== '' || isPrinting}
          use:clickAction={{ id: 'open-save-config', enabled: () => busy === '' && !isPrinting,
            run: () => { saveOpen = true; } }}>
          {i18n.t('calibrations.saveConfig')}
        </button>
      {/if}
    </div>
  </div>
</div>

{#if saveOpen}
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
  .livez {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--space-md);
    align-items: start;
  }

  .rows { display: flex; flex-direction: column; gap: var(--space-xs); min-width: 0; }
  .vrow { display: flex; align-items: baseline; gap: var(--space-sm); }
  .vlabel { color: var(--text-secondary); font-size: var(--font-size-sm); white-space: nowrap; }
  .vvalue { font-size: var(--font-size-md); font-weight: 600; color: var(--text-primary); }
  .vvalue.active { color: var(--accent); }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .hint { margin: 0; color: var(--warning); font-size: var(--font-size-sm); }

  .controls { display: flex; flex-direction: column; gap: var(--space-xs); }
  .cluster {
    display: grid;
    grid-template-columns: auto auto;
    gap: var(--space-xs);
    align-items: stretch;
  }
  .steps {
    display: grid;
    grid-template-columns: repeat(2, minmax(56px, auto));
    gap: var(--space-xs);
  }
  .ud { display: flex; flex-direction: column; gap: var(--space-xs); }
  .cell {
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-family: monospace;
    font-size: var(--font-size-sm);
    cursor: pointer;
    transition: background var(--transition-fast);
  }
  .cell:hover:not(:disabled) { background: var(--bg-surface-hover); }
  .cell:disabled { opacity: 0.5; cursor: not-allowed; }
  .cell.active { background: var(--bg-surface-active); color: var(--accent); border-color: var(--accent); }
  .chev { display: flex; align-items: center; justify-content: center; flex: 1; }

  .saves { display: flex; flex-direction: column; gap: var(--space-xs); }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-xs);
    padding: var(--space-xs) var(--space-md);
    border: 1px solid var(--accent);
    border-radius: var(--radius-sm);
    background: var(--accent);
    color: var(--accent-text);
    font-size: var(--font-size-sm);
    cursor: pointer;
    width: 100%;
  }
  .btn:hover:not(:disabled) { background: var(--bg-surface-active); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); font-weight: 600; }

  @container (max-width: 480px) {
    .livez { grid-template-columns: 1fr; }
  }
</style>
