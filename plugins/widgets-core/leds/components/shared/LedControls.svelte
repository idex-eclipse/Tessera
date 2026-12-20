<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { PluginApi } from '../../../../../plugin-sdk/src/types';
  import '../../../../shared/input/inputs.css';
  import ColorPickerMenu from '../../../../shared/color-picker/ColorPickerMenu.svelte';
  import SliderField from '../../../../shared/slider-field/SliderField.svelte';
  import Icon from '../../../../shared/icons/Icon.svelte';
  import {
    OFF,
    brightnessOf,
    colorToCss,
    hexToRgbw,
    isLit,
    rgbwToHex,
    withBrightness,
    type LedItem,
    type Rgbw,
  } from '../../lib/led-data';
  import type { LedsStore } from '../../data/use-leds.svelte';
  import { createLedColorCommitter, executeLedsAction, ledsActionBridge, ledsControls } from '../../actions';

  let {
    store,
    api: providedApi,
    printerId,
    ready = true,
    item,
    selected = [],
    i18n,
    layer = 460,
    onDone = null,
    powerPreset = false,
  }: {
    store: LedsStore;
    api: PluginApi;
    printerId?: string;
    ready?: boolean;
    item: LedItem;
    /** выбранные пиксели (0-based); пусто = вся цепочка */
    selected?: number[];
    i18n: { t: (key: string, params?: Record<string, string | number>) => string };
    /** z-слой меню цвета (внутри поповера чипа — выше поповера) */
    layer?: number;
    /** после коммит-действий (пресет, шаблон) — например, закрыть поповер */
    onDone?: (() => void) | null;
    /** In chips, the first preset toggles the current selection instead of setting Off. */
    powerPreset?: boolean;
  } = $props();

  // The host gives a mounted LED control one stable owner API for its lifetime.
  // svelte-ignore state_referenced_locally
  const api = providedApi;
  let rootEl = $state<HTMLDivElement | null>(null);
  const controls = ledsControls(api);
  const actionBridge = ledsActionBridge(api);
  const committer = createLedColorCommitter(api, () => rootEl, () => printerId ?? api.printer.id);
  onDestroy(() => { if (pickTimer) clearTimeout(pickTimer); committer.dispose(); });

  // A changed LED list or readiness must invalidate mounted command controls.
  $effect(() => { void store.items; void store.templates; void ready; api.actions.invalidate(); });

  let indices = $derived(selected.length > 0 ? selected : null);
  let current = $derived<Rgbw>(store.colors[item.id]?.[selected[0] ?? 0] ?? OFF);
  // The picker edits RGB while its trigger previews the visible RGBW mix.
  let hex = $derived(brightnessOf(current) > 0.001 ? rgbwToHex(current) : null);
  let swatchColor = $derived(hex ? colorToCss(current) : null);
  /** The chip's power icon reflects only the selected pixels, or all when All is active. */
  let selectionLit = $derived.by(() => {
    const pixels = store.colors[item.id] ?? [];
    const targets = indices ?? pixels.map((_, i) => i);
    return targets.some((i) => isLit(pixels[i] ?? OFF));
  });

  const PRESETS: Array<{ key: string; color: (w: boolean) => Rgbw }> = [
    { key: 'off', color: () => OFF },
    { key: 'white', color: (w) => (w ? [0, 0, 0, 1] : [1, 1, 1, 0]) },
    { key: 'warm', color: () => [1, 0.55, 0.2, 0] },
    { key: 'red', color: () => [1, 0, 0, 0] },
    { key: 'green', color: () => [0, 1, 0, 0] },
    { key: 'blue', color: () => [0, 0, 1, 0] },
  ];

  function send(color: Rgbw, ledId = item.id, pixels = indices): void {
    if (!ready) return;
    committer.commit({ ledId, indices: JSON.stringify(pixels ?? []), color: JSON.stringify(color) });
  }

  // ColorPickerMenu зовёт onPick на каждом движении мыши — отправляем с задержкой
  let pickTimer: ReturnType<typeof setTimeout> | null = null;
  function onPick(value: string | null): void {
    if (pickTimer) clearTimeout(pickTimer);
    const ledId = item.id;
    const pixels = indices;
    const white = item.hasWhite ? current[3] : 0;
    const originPrinter = printerId ?? api.printer.id;
    pickTimer = setTimeout(() => {
      pickTimer = null;
      // The widget and chip follow the active tab; a delayed picker value must not retarget.
      if (originPrinter !== (printerId ?? api.printer.id)) return;
      if (value === null) {
        send(OFF, ledId, pixels);
        return;
      }
      const c = hexToRgbw(value, white);
      if (c) send(c, ledId, pixels);
    }, 150);
  }

  // --- шаблоны ---
  let assigned = $derived(store.assignedTemplate(item.id, indices));
  let tplName = $state('');
  let tplParams = $state<Record<string, string>>({});
  let tpl = $derived(store.templates.find((t) => t.name === tplName) ?? null);

  function chooseTemplate(name: string): void {
    tplName = name;
    tplParams = { ...(store.templates.find((t) => t.name === name)?.params ?? {}) };
  }

</script>

<div class="controls" bind:this={rootEl}>
  <div class="row presets" role="group" aria-label={i18n.t('widgets.leds.presets.title')}>
    {#each PRESETS as p (p.key)}
      {@const c = p.color(item.hasWhite)}
      {#if p.key === 'off' && powerPreset}
        <!-- Keep the chip popover open so the selected pixels can be switched back on. -->
        <button
          type="button"
          class="preset power-preset"
          class:on={selectionLit}
          title={i18n.t(selectionLit ? 'widgets.leds.turnOff' : 'widgets.leds.turnOn')}
          aria-label={i18n.t(selectionLit ? 'widgets.leds.turnOff' : 'widgets.leds.turnOn')}
          use:controls.button={{
            id: 'leds-toggle-selection', params: { ledId: item.id, indices: JSON.stringify(indices ?? []) },
            enabled: context => ready && store.items.some(entry => entry.id === context.params.ledId),
            run: (context, signal) => executeLedsAction(api, context, signal, 'toggle-selection'),
          }}
        >
          <Icon name="kind-power" size={16} />
        </button>
      {:else}
        <button
          type="button"
          class="preset"
          title={i18n.t(`widgets.leds.presets.${p.key}`)}
          use:controls.button={{
            id: 'leds-set-color', params: { ledId: item.id, indices: JSON.stringify(indices ?? []), color: JSON.stringify(c) },
            enabled: context => ready && store.items.some(entry => entry.id === context.params.ledId),
            run: async (context, signal) => {
              await executeLedsAction(api, context, signal, 'set-color');
              if (!signal.aborted) onDone?.();
            },
          }}
        >
          <span class="dot" class:off={p.key === 'off'} style:--c={colorToCss(c)}></span>
        </button>
      {/if}
    {/each}
    <span class="spacer"></span>
    <ColorPickerMenu value={hex} {swatchColor} {i18n} {layer} {onPick} {actionBridge} />
  </div>

  <SliderField
    label={i18n.t('widgets.leds.brightness')}
    value={Math.round(brightnessOf(current) * 100)}
    min={0}
    max={100}
    step={1}
    unit="%"
    onCommit={(v) => send(withBrightness(current, v / 100, item.hasWhite))}
    onReset={() => send(OFF)}
  />

  {#if item.hasWhite}
    <SliderField
      label={i18n.t('widgets.leds.white')}
      value={Math.round(current[3] * 100)}
      min={0}
      max={100}
      step={1}
      unit="%"
      onCommit={(v) => send([current[0], current[1], current[2], v / 100])}
      onReset={() => send([current[0], current[1], current[2], 0])}
    />
  {/if}

  {#if store.visibleTemplates.length > 0 || assigned}
    <div class="tpl">
      <div class="tpl-head">
        <span class="tpl-title">{i18n.t('widgets.leds.template')}</span>
        {#if assigned}
          <span class="tpl-active" title={i18n.t('widgets.leds.templateFromUiNote')}>
            {i18n.t('widgets.leds.templateFromUi', { name: assigned })}
          </span>
        {/if}
      </div>

      <select
        class="mpu-input"
        value={tplName}
        use:controls.change={{
          id: 'leds-select-template',
          run: context => chooseTemplate(context.params.value ?? ''),
        }}
      >
        <option value="">{i18n.t('widgets.leds.noTemplate')}</option>
        {#each store.visibleTemplates as t (t.name)}
          <option value={t.name}>{t.name}</option>
        {/each}
      </select>

      {#if tpl}
        {#each Object.keys(tplParams) as key (key)}
          <label class="param">
            <span class="param-name" dir="ltr">param_{key}</span>
            <input
              class="mpu-input"
              dir="ltr"
              spellcheck="false"
              value={tplParams[key]}
              oninput={(e) => (tplParams = { ...tplParams, [key]: (e.currentTarget as HTMLInputElement).value })}
            />
          </label>
        {/each}
      {/if}

      <div class="row">
        <button class="btn primary" use:controls.button={{
          id: 'leds-set-template',
          params: { ledId: item.id, indices: JSON.stringify(indices ?? []), templateName: tplName, templateParams: JSON.stringify(tplParams) },
          enabled: () => ready && !!tpl && store.items.some(entry => entry.id === item.id),
          run: async (context, signal) => {
            await executeLedsAction(api, context, signal, 'set-template');
            if (!signal.aborted) onDone?.();
          },
        }}>
          {i18n.t('widgets.leds.applyTemplate')}
        </button>
        <button class="btn" use:controls.button={{
          id: 'leds-set-template',
          params: { ledId: item.id, indices: JSON.stringify(indices ?? []), templateName: '', templateParams: '{}' },
          enabled: () => ready && store.items.some(entry => entry.id === item.id),
          run: (context, signal) => executeLedsAction(api, context, signal, 'set-template'),
        }}>{i18n.t('widgets.leds.clearTemplate')}</button>
      </div>
    </div>
  {/if}
</div>

<style>
  .controls {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    min-width: 0;
  }

  .row {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
  }
  .spacer { flex: 1; }

  .preset {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: transparent;
    cursor: pointer;
    transition: background var(--transition-fast);
  }
  .preset:hover { background: var(--bg-surface-hover); }
  .preset:focus-visible { outline: 2px solid var(--accent-ring); outline-offset: 2px; }

  .power-preset { color: var(--text-secondary); }
  .power-preset.on {
    color: var(--accent);
    border-color: var(--accent);
    background: var(--accent-subtle-strong);
  }

  .dot {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--c);
    border: 1px solid var(--border-color);
  }
  .dot.off { background: var(--bg-surface); }

  .tpl {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    padding-top: var(--space-xs);
    border-top: 1px solid var(--border-color);
  }
  .tpl-head {
    display: flex;
    align-items: baseline;
    gap: var(--space-sm);
    min-width: 0;
  }
  .tpl-title {
    font-size: var(--font-size-sm);
    font-weight: 600;
    color: var(--text-secondary);
  }
  .tpl-active {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--font-size-sm);
    color: var(--accent);
  }

  .param {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
    align-items: center;
    gap: var(--space-xs);
  }
  .param-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, monospace;
    font-size: var(--font-size-sm);
    color: var(--text-muted);
  }

  .btn {
    flex: 1;
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: var(--bg-surface-hover-no-override);
    color: var(--text-primary);
    font-size: var(--font-size-sm);
    cursor: pointer;
    transition: background var(--transition-fast);
  }
  .btn:hover:not(:disabled) { background: var(--bg-surface-active); }
  .btn:disabled { opacity: 0.5; cursor: default; }
  .btn.primary {
    background: var(--accent-subtle-strong);
    border-color: var(--accent);
    color: var(--accent);
    font-weight: 600;
  }
</style>
