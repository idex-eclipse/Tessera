<script lang="ts">
  import { usePluginApi } from '../../../../plugin-sdk/src/svelte/index';
  import PickerSection from '../../../shared/PickerAccordion.svelte'
  import { calibrationControls } from '../../actions.ts';
  let { params = {} }: { params?: Record<string, string> } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const controls = calibrationControls(api);
  const clickAction = controls.click;
  const bindTrigger = (node: HTMLButtonElement, toggle: () => void) => {
    const mounted = controls.click(node, { id: 'toggle-chip-picker', run: toggle });
    return () => mounted.destroy();
  };

  let rootEl = $state<HTMLDivElement | null>(null);

  let placedIds = $derived.by<string[]>(() => {
    try {
      const raw = params.placed;
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });

  let items = $derived.by(() => {
    const placed = new Set(placedIds);
    if (placed.has('livez')) return [];
    return [{ id: 'livez', label: i18n.t('calibrations.liveZ.chipSection') }];
  });

  function pick(id: string): void {
    if (!rootEl) return;
    rootEl.dispatchEvent(
      new CustomEvent('mpu:chip-pick', {
        bubbles: true, composed: true, detail: { id },
      }),
    );
  }
</script>

<div class="picker-root" bind:this={rootEl}>
  {#if items.length === 0}
    <p class="picker-empty">{i18n.t('chipPickers.empty')}</p>
  {:else}
    <div class="picker-accs">
      <PickerSection title={i18n.t('calibrations.liveZ.chipSection')} count={items.length} {bindTrigger}>
        {#each items as it (it.id)}
          <button class="picker-item" use:clickAction={{ id: 'pick-livez-chip', params: () => ({ id: it.id }),
            run: () => pick(it.id) }}>
            <span class="picker-name">{it.label}</span>
          </button>
        {/each}
      </PickerSection>
    </div>
  {/if}
</div>

<style>
  .picker-root { display: flex; flex-direction: column; gap: var(--space-xs); }
  .picker-accs { display: flex; flex-direction: column; gap: var(--space-xs); }
  .picker-item {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-sm);
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--border-color); border-radius: var(--radius-sm);
    background: transparent; cursor: pointer; text-align: start; font-size: var(--font-size-sm);
    transition: background var(--transition-fast);
  }
  .picker-item:hover { background: var(--bg-surface-hover); }
  .picker-name { font-weight: 600; color: var(--text-primary); }
  .picker-empty {
    color: var(--text-muted); font-size: var(--font-size-sm);
    padding: var(--space-sm); text-align: center;
  }
</style>
