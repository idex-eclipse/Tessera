<script lang="ts">
  import { onDestroy } from 'svelte';
  import { ExtensionPoint, useWidget, useI18n } from '../../../../../../plugin-sdk/src/svelte/index';

  import SectionAccordion from '../../../../../shared/accordion/SectionAccordion.svelte';
  import { useAccordionState } from '../../../../../shared/accordion/use-accordion-state.svelte.ts';
  import SliderField from '../../../../../shared/slider-field/SliderField.svelte';
  import SliderGrid from '../../../../../shared/slider-field/SliderGrid.svelte';
  import { SECTION_GAP, sectionsNeedAccordion, sliderColumns } from '../../../../../shared/slider-field/slider-layout';
  import { observeWidgetBox, type WidgetBox } from '../../../../../shared/responsive/observe-widget-box';
  import KlipperNotReady from '../../../../../shared/klippy-state/KlippyNotReady.svelte';
  import { useKlippyState } from '../../../../../shared/klippy-state/use-klippy-state.svelte.ts';
  import { useLimits } from '../../../data/use-limits.svelte.ts';
  import { createLimitCommitter, invokeLimitsAction, type LimitField } from '../../../actions';

  const api = useWidget();
  const i18n = useI18n();
  const store = useLimits(api);
  const klippy = useKlippyState(api);
  const sections = useAccordionState(api, 'limits.sections');

  let rootEl = $state<HTMLDivElement | null>(null);
  // Each slider commits through a printer Action; draft movement remains in SliderField.
  const committer = createLimitCommitter(
    api, () => rootEl, () => api.printer.id, () => klippy.ready && store.meta.ready,
  );
  onDestroy(() => committer.dispose());

  /** Route the accordion's local display state through its mounted view. */
  function toggle(section: 'speed' | 'corners', defaultOpen: boolean): void {
    void invokeLimitsAction(api, rootEl, 'limits-toggle-section', () => {
      sections.toggle(section, box.narrow, defaultOpen);
    });
  }

  /** Reset and slider commits share the same printer operation. */
  function commit(field: LimitField, value: number): void {
    committer.commit(field, value);
  }

  let limDef = $derived(store.meta.defaults);

  let box = $state<WidgetBox>({ width: 0, height: 0, narrow: false });
  let speedHeight = $state(0);
  let cornersHeight = $state(0);

  let columns = $derived(sliderColumns(box.width, box.narrow));
  let accordion = $derived(sectionsNeedAccordion([speedHeight, cornersHeight], SECTION_GAP, box.height));
</script>

<!-- widget-limits (replacement): the whole widget body, including the "Klipper not ready" and empty states (no header: this widget has none) -->
<ExtensionPoint point="widget-limits">
  {#snippet original()}
    {#if !klippy.ready}
      <KlipperNotReady />
    {:else}
      <div class="limits-box" bind:this={rootEl} use:observeWidgetBox={(b) => (box = b)}>
        <div class="limits">
          <SectionAccordion
            title={i18n.t('widgets.limits.groupSpeed')}
            {accordion}
            open={sections.isOpen('speed', box.narrow, true)}
            onToggle={() => toggle('speed', true)}
            bind:contentHeight={speedHeight}
          >
            <SliderGrid {columns}>
              <SliderField
                label={i18n.t('widgets.limits.velocity')}
                value={store.limits.velocity}
                min={1}
                max={Math.max(limDef.velocity, 1)}
                step={1}
                unit="mm/s"
                onCommit={(v) => commit('velocity', v)}
                onReset={() => commit('velocity', limDef.velocity)}
              />
              <SliderField
                label={i18n.t('widgets.limits.accel')}
                value={store.limits.accel}
                min={1}
                max={Math.max(limDef.accel, 1)}
                step={1}
                unit="mm/s²"
                onCommit={(v) => commit('accel', v)}
                onReset={() => commit('accel', limDef.accel)}
              />
            </SliderGrid>
          </SectionAccordion>

          <SectionAccordion
            title={i18n.t('widgets.limits.groupCorners')}
            {accordion}
            open={sections.isOpen('corners', box.narrow, false)}
            onToggle={() => toggle('corners', false)}
            bind:contentHeight={cornersHeight}
          >
            <SliderGrid {columns}>
              <SliderField
                label={i18n.t('widgets.limits.scv')}
                value={store.limits.scv}
                min={0}
                max={Math.max(limDef.scv, 0.1)}
                step={0.1}
                unit="mm/s"
                decimals={1}
                onCommit={(v) => commit('scv', v)}
                onReset={() => commit('scv', limDef.scv)}
              />
              <SliderField
                label={i18n.t('widgets.limits.mcr')}
                value={store.limits.mcr * 100}
                min={0}
                max={100}
                step={1}
                unit="%"
                onCommit={(v) => commit('mcr', v / 100)}
                onReset={() => commit('mcr', limDef.mcr)}
              />
            </SliderGrid>
          </SectionAccordion>
        </div>
      </div>
    {/if}
  {/snippet}
</ExtensionPoint>

<style>
  :global(mpu-widgets-limits) {
    display: block;
    height: 100%;
  }

  .limits-box {
    box-sizing: border-box;
    height: 100%;
    min-height: 0;
    padding: var(--space-xs);
  }

  .limits {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    height: 100%;
    overflow-y: auto;
    min-height: 0;
  }
</style>
