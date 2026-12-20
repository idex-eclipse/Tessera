<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { ActionContext, ActionResult } from '../../../../../plugin-sdk/src/types';
  import { usePluginApi } from '../../../../../plugin-sdk/src/svelte/index';
  import { useMacros } from '../../data/use-macros.svelte';
  import { useKlippyState } from '../../../../shared/klippy-state/use-klippy-state.svelte';
  import KlippyNotReadyChip from '../../../../shared/klippy-state/KlippyNotReady.svelte';
  import ConfirmDialog from '../../../../shared/confirm-dialog.svelte';
  import MacroParamsMenu from '../shared/MacroParamsMenu.svelte';
  import Icon from '../../../../shared/icons/Icon.svelte';
  import { placeChipPopover } from '../../../../shared/popover-align';
  import { executeMacroRun, invokeMacrosAction, macrosActionBridge } from '../../actions';

  let { params = {} }: { params?: Record<string, string> } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const macros = useMacros(api);
  const klippy = useKlippyState(api);
  const paramsBridge = macrosActionBridge(api, {
    'params-submit': 'macros-submit-params', 'params-close': 'macros-close-params',
  });
  const runDialogBridge = macrosActionBridge(api, {
    'dialog-confirm': 'macros-run', 'dialog-cancel': 'macros-cancel-run-confirm',
  });

  let macroName = $derived(params.chipId ?? '');
  let editMode = $derived(params.edit === '1');
  let customLabel = $derived(params.chipLabel);

  let item = $derived(macros.itemOf(macroName));
  let known = $derived(macros.liveNames.includes(macroName));
  let macroParams = $derived(macros.paramsByMacro[macroName] ?? []);
  let hasParams = $derived(macroParams.length > 0);

  let label = $derived(customLabel || item.alias || macroName);
  let stripeColor = $derived(item.color ?? 'var(--accent)');

  let nameParts = $derived(label.split(/([_-])/));

  let missing = $derived(klippy.state === 'ready' && !known);

  let printState = $state<string>('idle');
  $effect(() => {
    printState = 'idle'; // новый принтер — состояние неизвестно, пока не придёт начальное
    // immediate: иначе после F5 посреди печати чип считался бы доступным до смены состояния
    return api.moonrakerFor(api.printer.id).subscribe(
      { print_stats: ['state'] },
      (delta: any) => {
        const s = delta?.print_stats?.state;
        if (typeof s === 'string') printState = s;
      },
      { immediate: true },
    );
  });
  let isPrinting = $derived(printState === 'printing' || printState === 'paused');
  /** A known macro cannot run while Klippy is not ready for commands. */
  let disabled = $derived(editMode || missing || isPrinting || klippy.state !== 'ready');

  // Chip availability changes with Klippy, print state and the live macro list.
  $effect(() => { void disabled; void known; void hasParams; api.actions.invalidate(); });

  let chipEl = $state<HTMLDivElement | null>(null);
  let popoverOpen = $state(false);
  let popoverStyle = $state('');

  let paramsMenuOpen = $state(false);
  let paramsAnchor = $state<{ left: number; right: number; top: number; bottom: number } | null>(null);

  function openChip(): void {
    if (disabled) return;
    const rect = chipEl?.getBoundingClientRect();
    if (!rect) return;

    if (hasParams) {
      paramsAnchor = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      paramsMenuOpen = true;
    } else {
      popoverStyle = placeChipPopover(rect, { width: 220, height: 180 });
      popoverOpen = true;
    }
  }

  function closePopover(): void { popoverOpen = false; }

  /** Pointer and local Enter/Space activate the chip through its mounted view. */
  function activateChip(): void {
    void invokeMacrosAction(api, chipEl, 'macros-open-chip', openChip, { name: macroName },
      () => !disabled);
  }

  $effect(() => {
    // Discard pending input if this chip can no longer run on the current printer.
    if (disabled) closePending();
  });

  $effect(() => {
    if (!popoverOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      void invokeMacrosAction(api, chipEl, 'macros-close-chip', closePopover);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  let confirmOpen = $state(false);
  let pendingValues: Record<string, string> | null = null;

  async function requestRun(values: Record<string, string>): Promise<void> {
    if (disabled) return;
    if (item.confirm) {
      await invokeMacrosAction(api, chipEl, 'macros-open-run-confirm', () => {
        pendingValues = { ...values };
        confirmOpen = true;
        paramsMenuOpen = false;
      }, { name: macroName }, () => !disabled);
      return;
    }
    await doRun(values);
  }

  /** Keep menus open when Moonraker or a guard rejects a run. */
  async function doRun(values: Record<string, string>): Promise<ActionResult> {
    const result = await invokeMacrosAction(api, chipEl, 'macros-run',
      (context, signal) => executeMacroRun(api, context, signal),
      { name: macroName, values: JSON.stringify(values), validate: String(hasParams) }, () => !disabled && known);
    if (result === 'done') closePending();
    return result;
  }

  function closePending(): void {
    pendingValues = null;
    confirmOpen = false;
    paramsMenuOpen = false;
    popoverOpen = false;
  }

  /** Confirm on the dialog Action's printer and dismiss only after a successful request. */
  async function onConfirmRun(context?: ActionContext | null, signal?: AbortSignal | null): Promise<void> {
    if (!context || !signal || disabled || !known) return;
    await executeMacroRun(api, {
      ...context, params: { ...context.params, name: macroName,
        values: JSON.stringify(pendingValues ?? {}), validate: String(hasParams) },
    }, signal);
    if (!signal.aborted) closePending();
  }

  const offPrinter = api.onPrinterChange(() => closePending());
  onDestroy(offPrinter);
</script>

<div class="chip-root">
  <div
    class="chip"
    class:missing
    class:interactive={!disabled}
    bind:this={chipEl}
    onclick={activateChip}
    role="button"
    aria-disabled={disabled}
    tabindex={disabled ? -1 : 0}
    onkeydown={(e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
        e.preventDefault();
        activateChip();
      }
    }}
  >
    {#if klippy.state !== 'ready'}
      <KlippyNotReadyChip />
    {:else}
      <span class="stripe" style:background={stripeColor}></span>
      <span class="body">
        <span class="top">
          <span class="category">{i18n.t('widgets.macros.chipSection')}</span>
        </span>
        <span class="bottom">
          <span class="kind" class:active={popoverOpen === true || paramsMenuOpen === true}><Icon name="kind-macro" size={40} /></span>
          <span class="name" title={macroName}>
            {#each nameParts as seg, i (i)}
              {seg}{#if i < nameParts.length - 1}<wbr />{/if}
            {/each}
          </span>
        </span>
      </span>
    {/if}
  </div>

  {#if popoverOpen && known && !hasParams && klippy.state === 'ready'}
    <div class="chip-popover-backdrop" onclick={(e) => { void invokeMacrosAction(api, e.currentTarget, 'macros-close-chip', closePopover); }} role="presentation"></div>
    <div class="chip-popover" style={popoverStyle}>
      <div class="pop-title">{macroName}</div>
      <button class="pop-btn primary" onclick={() => requestRun({})}>
        {i18n.t('widgets.macros.run')}
      </button>
    </div>
  {/if}

  {#if paramsMenuOpen && paramsAnchor && klippy.state === 'ready'}
    <MacroParamsMenu
      name={macroName}
      params={macroParams}
      anchor={paramsAnchor}
      onRun={(values) => {
        void requestRun(values);
      }}
      onClose={() => { paramsMenuOpen = false; }}
      actionBridge={paramsBridge}
    />
  {/if}
</div>

{#if confirmOpen && klippy.state === 'ready'}
  <ConfirmDialog
    open={confirmOpen}
    title={i18n.t('widgets.macros.confirmTitle')}
    message={i18n.t('widgets.macros.confirmRun', { name: macroName })}
    confirmLabel={i18n.t('widgets.macros.run')}
    danger={false}
    onConfirm={onConfirmRun}
    onClose={() => { confirmOpen = false; pendingValues = null; }}
    closeOnConfirm={false}
    actionBridge={runDialogBridge}
  />
{/if}

<style>
  .chip-root { position: relative; height: 100%; }

  .chip {
    position: relative;
    display: flex;
    align-items: stretch;
    height: 100%;
    min-width: 104px;
    max-width: 240px;
    padding: 4px 10px 6px 12px;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    overflow: hidden;
    transition:
      background var(--transition-fast),
      border-color var(--transition-fast),
      box-shadow var(--transition-fast);
  }
  .stripe { position: absolute; inset-inline-start: 0; top: 0; bottom: 0; width: 3px; }

  .body {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }

  .top { display: flex; align-items: baseline; gap: 6px; min-width: 0; font-weight: 600; }
  .category {
    font-size: var(--font-size-lg);
    color: var(--accent);
    white-space: nowrap;
  }

  .bottom { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .kind { display: flex; line-height: 0; color: var(--text-muted); opacity: 0.55; flex-shrink: 0; }
  .kind.active {
    color: var(--accent)  
  }
  .name {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: var(--font-size-md);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.15;
    word-break: break-word;
  }

  .chip.interactive { cursor: pointer; }
  .chip.interactive:hover {
    box-shadow: var(--shadow-sm);
    border-color: color-mix(in srgb, var(--accent) 45%, var(--border-color));
  }
  .chip.interactive:active { transform: translateY(1px); }

  .chip.missing { border-style: dashed; }
  .chip.missing .name { color: var(--text-muted); }

  .chip-popover-backdrop { position: fixed; inset: 0; z-index: 1000; }
  .chip-popover {
    position: fixed;
    z-index: 1001;
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
    padding: var(--space-sm);
    min-width: 200px;
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  .pop-title {
    font-family: ui-monospace, monospace;
    font-size: var(--font-size-sm);
    font-weight: 600;
    color: var(--text-primary);
    padding: 0 var(--space-xs);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pop-btn {
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: var(--bg-surface-hover);
    color: var(--text-primary);
    font-size: var(--font-size-sm);
    cursor: pointer;
    text-align: start;
  }
  .pop-btn:hover { background: var(--bg-surface-active); }
  .pop-btn.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
  }
  .pop-btn.primary:hover { filter: brightness(1.1); }
</style>
