<script lang="ts">
  import { usePluginApi } from '../../../../../plugin-sdk/src/svelte/index';
  import { useFilament } from '../../data/use-filament.svelte';
  import PickerSection from '../../../../shared/PickerAccordion.svelte';
  import { filamentControls } from '../../actions';

  let { params = {} }: { params?: Record<string, string> } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const filament = useFilament(api);
  const controls = filamentControls(api);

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

  let groups = $derived.by(() => {
    const placed = new Set(placedIds);
    const avail = filament.sensors.filter((s) => !placed.has(s.id));
    return [
      { id: 'switch', title: i18n.t('widgets.filament.kindSwitch'), items: avail.filter((s) => s.kind === 'switch') },
      { id: 'motion', title: i18n.t('widgets.filament.kindMotion'), items: avail.filter((s) => s.kind === 'motion') },
      { id: 'hall', title: i18n.t('widgets.filament.kindHall'), items: avail.filter((s) => s.kind === 'hall') },
    ].filter((g) => g.items.length > 0);
  });

  // A removed or already placed sensor must stop being a selectable Action target.
  $effect(() => { void groups; api.actions.invalidate(); });

  /** Shared picker headings use the owning plugin's view action. */
  function bindSection(node: HTMLButtonElement, toggle: () => void): () => void {
    const binding = controls.button(node, { id: 'filament-toggle-picker-section', run: toggle });
    return () => binding.destroy();
  }

  function pick(id: string): void {
    if (!rootEl) return;
    rootEl.dispatchEvent(
      new CustomEvent('mpu:chip-pick', {
        bubbles: true,
        composed: true,
        detail: { id },
      }),
    );
  }
</script>

<div class="picker-root" bind:this={rootEl}>
  {#if groups.length === 0}
    <p class="picker-empty">{i18n.t('chipPickers.empty')}</p>
  {:else}
    <div class="picker-accs">
      {#each groups as g (g.id)}
        <PickerSection title={g.title} count={g.items.length} bindTrigger={bindSection}>
          {#each g.items as s (s.id)}
            <button class="picker-item" use:controls.button={{
              id: 'filament-pick-chip', params: { sensorId: s.id },
              enabled: context => filament.sensors.some(item => item.id === context.params.sensorId) && !placedIds.includes(context.params.sensorId ?? ''),
              run: context => pick(context.params.sensorId ?? ''),
            }}>
              <bdi class="picker-name">{s.name}</bdi>
            </button>
          {/each}
        </PickerSection>
      {/each}
    </div>
  {/if}
</div>

<style>
  .picker-root { display: flex; flex-direction: column; gap: var(--space-xs); }
  .picker-accs { display: flex; flex-direction: column; gap: var(--space-xs); }
  .picker-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: transparent;
    cursor: pointer;
    text-align: start;
    font-size: var(--font-size-sm);
    transition: background var(--transition-fast);
  }
  .picker-item:hover { background: var(--bg-surface-hover); }
  .picker-name { font-weight: 600; color: var(--text-primary); }
  .picker-empty {
    color: var(--text-muted);
    font-size: var(--font-size-sm);
    padding: var(--space-sm);
    text-align: center;
  }
</style>
