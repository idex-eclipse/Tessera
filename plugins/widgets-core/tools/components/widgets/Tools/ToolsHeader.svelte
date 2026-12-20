<script lang="ts">
  import { onDestroy } from 'svelte';
  import { ExtensionPoint, useWidget, useI18n } from '../../../../../../plugin-sdk/src/svelte/index';
  import Icon from '../../../../../shared/icons/Icon.svelte';
  import ConfirmDialog from '../../../../../shared/confirm-dialog.svelte';
  import HeaderHelp from '../../../../../shared/header-help/HeaderHelp.svelte';

  import { useKlippyState } from '../../../../../shared/klippy-state/use-klippy-state.svelte.ts';

  import { useToolhead } from '../../../data/use-toolhead.svelte.ts';
  import { isRtl } from '../../../../../shared/popover-align';
  import { executeToolsAction, invokeToolsAction, invokeToolsPrinterAction, toolsActionBridge } from '../../../actions';

  import '../../../../../shared/input/inputs.css';

  const api = useWidget();
  const i18n = useI18n();
  const store = useToolhead(api);
  const klippy = useKlippyState(api);
  const helpBridge = toolsActionBridge(api, { 'help-open': 'tools-help-open', 'help-close': 'tools-help-close' });
  const confirmBridge = toolsActionBridge(api, {
    'dialog-confirm': 'tools-force-move', 'dialog-cancel': 'tools-close-force-confirm',
  });

  let menuOpen = $state(false);
  let confirmFM = $state(false);
  let btnEl = $state<HTMLButtonElement | null>(null);
  let pos = $state<{ top: number; left?: number; right?: number }>({ top: 0, right: 0 });

  function toggleMenu(): void {
    if (!menuOpen && btnEl) {
      const r = btnEl.getBoundingClientRect();
      // меню выравнивается по краю кнопки со стороны конца (в RTL — по левому)
      pos = isRtl()
        ? { top: r.bottom + 4, left: Math.max(8, r.left) }
        : { top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) };
    }
    menuOpen = !menuOpen;
  }

  /** Restore a native setting control from the current printer after validation or a failed write. */
  async function saveValue(element: HTMLInputElement | HTMLSelectElement, key: string,
    current: () => string, extra: Record<string, string> = {}): Promise<void> {
    await invokeToolsPrinterAction(api, element, 'tools-set-setting',
      { key, value: element.value, ...extra });
    if (element.isConnected) element.value = current();
  }

  /** The browser changes a checkbox before Action validation, so reflect the stored value afterward. */
  async function saveCheck(element: HTMLInputElement, key: string,
    current: () => boolean, extra: Record<string, string> = {}): Promise<void> {
    await invokeToolsPrinterAction(api, element, 'tools-set-setting',
      { key, value: String(element.checked), ...extra });
    if (element.isConnected) element.checked = current();
  }

  /** Settings and confirmation belong to the original printer's mounted view. */
  const offPrinter = api.onPrinterChange(() => { menuOpen = false; confirmFM = false; });
  onDestroy(offPrinter);
  function onKey(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (menuOpen) {
      event.preventDefault();
      void invokeToolsAction(api, btnEl, 'tools-close-menu', () => { menuOpen = false; });
    }
  }
  $effect(() => {
    if (!menuOpen) return;
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
</script>

<!-- header-tools (replacement): the header bar; its menu below opens only from the original. Replace it together with widget-tools: the buttons drive the original body -->
<ExtensionPoint point="header-tools">
  {#snippet original()}
    <div class="hdr">
      <button
        class="fm-btn"
        class:active={store.forceMove}
        disabled={!klippy.ready}
        title={!klippy.ready ? i18n.t('common.klipperNotReady') : undefined}
        onclick={(event) => {
          if (store.forceMove) void invokeToolsPrinterAction(api, event.currentTarget,
            'tools-force-move', { value: 'false' });
          else void invokeToolsAction(api, event.currentTarget,
            'tools-open-force-confirm', () => { confirmFM = true; });
        }}
      >
        {i18n.t('widgets.tools.forceMove')}
      </button>

      <button
        class="fm-btn"
        disabled={!klippy.ready}
        title={!klippy.ready ? i18n.t('common.klipperNotReady') : undefined}
        onclick={(event) => { void invokeToolsPrinterAction(api, event.currentTarget, 'tools-motors-off'); }}
      >
        {i18n.t('widgets.tools.motorsOff')}
      </button>

      <button
        class="hdr-btn"
        class:active={menuOpen}
        bind:this={btnEl}
        onclick={(event) => { void invokeToolsAction(api, event.currentTarget, 'tools-toggle-menu', toggleMenu); }}
        title={i18n.t('widgets.tools.settings')}
      >
        <Icon name="settings" size={15} />
      </button>

      <HeaderHelp title={i18n.t('widgets.tools.help.Title')} actionBridge={helpBridge}>
        <h4>{i18n.t('widgets.tools.help.MoveTitle')}</h4>
        <p>{i18n.t('widgets.tools.help.MoveText')}</p>

        <h4>{i18n.t('widgets.tools.help.PositionTitle')}</h4>
        <p>{i18n.t('widgets.tools.help.PositionText')}</p>

        <h4>{i18n.t('widgets.tools.help.ToolsTitle')}</h4>
        <p>{i18n.t('widgets.tools.help.ToolsText')}</p>

        <h4>{i18n.t('widgets.tools.help.DirectTitle')}</h4>
        <p>{i18n.t('widgets.tools.help.DirectText')}</p>

        <h4>{i18n.t('widgets.tools.help.ForceMoveTitle')}</h4>
        <p class="warn">{i18n.t('widgets.tools.help.ForceMoveText')}</p>
      </HeaderHelp>
    </div>
  {/snippet}
</ExtensionPoint>

{#if menuOpen}
  <div class="menu-backdrop" onclick={(event) => { void invokeToolsAction(api, event.currentTarget,
    'tools-close-menu', () => { menuOpen = false; }); }} role="presentation"></div>

  <div
    class="menu"
    style:top="{pos.top}px"
    style:left={pos.left !== undefined ? `${pos.left}px` : undefined}
    style:right={pos.right !== undefined ? `${pos.right}px` : undefined}
  >
    <label class="menu-field">
      <span>{i18n.t('widgets.tools.controlType')}</span>
      <select
        value={store.ui.style}
        onchange={(e) => { void saveValue(e.currentTarget, 'style', () => store.ui.style); }}
      >
        <option value="cross">{i18n.t('widgets.tools.styleCross')}</option>
        <option value="rows">{i18n.t('widgets.tools.styleRows')}</option>
      </select>
    </label>

    {#if store.ui.style !== store.effectiveStyle}
      <p class="menu-hint">{i18n.t('widgets.tools.rowsNoFit')}</p>
    {/if}

    {#if store.effectiveStyle === 'cross'}
      <div class="menu-title">{i18n.t('widgets.tools.invert')}</div>
      <div class="invert-row">
        {#each (['x', 'y', 'z'] as const) as axis (axis)}
          <label class="menu-check">
            <input
              type="checkbox"
              checked={store.ui.invert[axis]}
              onchange={(e) => { void saveCheck(e.currentTarget, 'invert', () => store.ui.invert[axis], { axis }); }}
            />
            {axis.toUpperCase()}
          </label>
        {/each}
      </div>
    {/if}

    <div class="menu-title">{i18n.t('widgets.tools.steps')}</div>
    <div class="steps-grid">
      {#each store.ui.steps as s, i (i)}
        <label class="mpu-field step-field">
          <input
            class="mpu-input"
            type="number"
            min="0.001"
            step="any"
            value={s}
            onchange={(e) => { void saveValue(e.currentTarget, 'step', () => String(store.ui.steps[i]), { index: String(i) }); }}
          />
          <span class="mpu-field-unit">mm</span>
        </label>
      {/each}
    </div>

    <div class="menu-title">{i18n.t('widgets.tools.feeds')}</div>
    <label class="mpu-field feed-field">
      <span class="mpu-field-legend">{i18n.t('widgets.tools.feedXY')}</span>
      <input
        class="mpu-input"
        type="number"
        min="1"
        step="any"
        value={store.ui.feedXY}
        onchange={(e) => { void saveValue(e.currentTarget, 'feedXY', () => String(store.ui.feedXY)); }}
      />
      <span class="mpu-field-unit">mm/s</span>
    </label>
    <label class="mpu-field feed-field">
      <span class="mpu-field-legend">{i18n.t('widgets.tools.feedZ')}</span>
      <input
        class="mpu-input"
        type="number"
        min="0.1"
        step="any"
        value={store.ui.feedZ}
        onchange={(e) => { void saveValue(e.currentTarget, 'feedZ', () => String(store.ui.feedZ)); }}
      />
      <span class="mpu-field-unit">mm/s</span>
    </label>

    <div class="menu-title">{i18n.t('widgets.tools.directTitle')}</div>
    <label class="menu-check">
      <input
        type="checkbox"
        checked={store.ui.directMode}
        onchange={(e) => { void saveCheck(e.currentTarget, 'directMode', () => store.ui.directMode); }}
      />
      {i18n.t('widgets.tools.directMode')}
    </label>

    {#if store.ui.directMode}
      <label class="mpu-field direct-axis-field">
        <span class="mpu-field-legend">{i18n.t('widgets.tools.directAxis')}</span>
        <input
          class="mpu-input"
          type="text"
          maxlength="1"
          value={store.ui.directAxis}
          onchange={(e) => { void saveValue(e.currentTarget, 'directAxis', () => store.ui.directAxis); }}
        />
      </label>
      <p class="menu-hint">{i18n.t('widgets.tools.directHint')}</p>
    {/if}
  </div>
{/if}

<ConfirmDialog
  open={confirmFM}
  title={i18n.t('widgets.tools.forceMove')}
  message={i18n.t('widgets.tools.forceMoveWarn')}
  confirmLabel={i18n.t('widgets.tools.forceMove')}
  danger={true}
  onConfirm={(context, signal) => context && signal ? executeToolsAction(api, 'tools-force-move',
    { ...context, params: { ...context.params, value: 'true' } }, signal) : undefined}
  onClose={() => (confirmFM = false)}
  actionBridge={confirmBridge}
/>

<style>
  .hdr {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
  }

  .fm-btn {
    padding: 2px var(--space-sm);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-xs-plus);
    font-weight: 600;
    cursor: pointer;
  }

  .fm-btn:hover {
    background: var(--bg-surface-hover);
  }

  .fm-btn.active {
    border-color: var(--danger);
    background: color-mix(in srgb, var(--danger) 15%, transparent);
    color: var(--danger);
  }

  .hdr-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
  }

  .hdr-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .hdr-btn.active {
    background: var(--bg-surface-active);
    color: var(--accent);
  }

  .menu-backdrop {
    position: fixed;
    inset: 0;
    z-index: 460;
    background: transparent;
  }

  .menu {
    position: fixed;
    z-index: 461;
    width: 264px;
    max-height: calc(100vh - 24px);
    overflow-y: auto;
    padding: var(--space-sm);
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  .menu-field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    font-size: var(--font-size-sm);
    color: var(--text-secondary);
  }

  .menu-field select {
    padding: 2px var(--space-xs);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: var(--bg-surface);
    color: var(--text-primary);
    font-size: var(--font-size-sm);
  }

  .menu-title {
    font-size: var(--font-size-sm);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    color: var(--text-muted);
  }

  .menu-hint {
    margin: 0;
    font-size: var(--font-size-xs);
    line-height: 1.4;
    color: var(--text-muted);
  }

  .invert-row {
    display: flex;
    gap: var(--space-md);
    flex-wrap: wrap;
  }

  .menu-check {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    font-size: var(--font-size-sm);
    font-family: monospace;
    color: var(--text-primary);
    cursor: pointer;
  }

  .steps-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 4px;
  }

  .step-field {
    margin-top: 0;
    padding: 3px 6px;
  }

  .step-field .mpu-input {
    width: auto;
    flex: 1;
    min-width: 0;
    font-size: var(--font-size-sm);
  }

  .step-field .mpu-field-unit {
    font-size: var(--font-size-sm);
  }

  .feed-field {
    padding: 10px 8px 6px;
  }

  .feed-field .mpu-input {
    width: auto;
    flex: 1;
    min-width: 0;
  }

  .direct-axis-field .mpu-input {
    text-transform: uppercase;
    text-align: center;
    font-family: monospace;
    max-width: 56px;
  }
</style>
