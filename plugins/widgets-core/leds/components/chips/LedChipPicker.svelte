<script lang="ts">
  import { usePluginApi } from '../../../../../plugin-sdk/src/svelte/index';
  import { useLeds } from '../../data/use-leds.svelte';
  import { LED_KINDS } from '../../lib/led-data';
  import PickerSection from '../../../../shared/PickerAccordion.svelte';
  import { ledsControls } from '../../actions';

  let { params = {} }: { params?: Record<string, string> } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const leds = useLeds(api);
  const controls = ledsControls(api);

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
    const avail = leds.items.filter((it) => !placed.has(it.id));
    return LED_KINDS.map((kind) => ({
      id: kind,
      title: i18n.t(`widgets.leds.kinds.${kind}`),
      items: avail.filter((it) => it.kind === kind),
    })).filter((g) => g.items.length > 0);
  });

  // Removed or already placed LEDs must stop being selectable without remounting the picker.
  $effect(() => { void groups; api.actions.invalidate(); });

  /** Shared picker headings still belong to this plugin's mounted view. */
  function bindSection(node: HTMLButtonElement, toggle: () => void): () => void {
    const binding = controls.button(node, { id: 'leds-toggle-picker-section', run: toggle });
    return () => binding.destroy();
  }

  function pick(id: string): void {
    const origin = rootEl;
    if (!origin) return;
    origin.dispatchEvent(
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
          {#each g.items as it (it.id)}
            <button class="picker-item" use:controls.button={{
              id: 'leds-pick-chip', params: { ledId: it.id },
              enabled: context => leds.items.some(entry => entry.id === context.params.ledId) && !placedIds.includes(context.params.ledId ?? ''),
              run: context => pick(context.params.ledId ?? ''),
            }}>
              <span class="picker-name">{it.label}</span>
              <span class="picker-kind" dir="ltr">{it.count > 1 ? `× ${it.count}` : it.kind}</span>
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
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-sm);
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--border-color); border-radius: var(--radius-sm);
    background: transparent; cursor: pointer; text-align: start; font-size: var(--font-size-sm);
    transition: background var(--transition-fast);
  }
  .picker-item:hover { background: var(--bg-surface-hover); }
  .picker-name { font-weight: 600; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .picker-kind { font-family: monospace; font-size: var(--font-size-sm); color: var(--text-muted); flex-shrink: 0; }
  .picker-empty { color: var(--text-muted); font-size: var(--font-size-sm); padding: var(--space-sm); text-align: center; }
</style>
