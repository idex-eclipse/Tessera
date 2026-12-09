<script lang="ts">
  import { untrack } from 'svelte';
  import { useI18n } from '../../../../../plugin-sdk/src/svelte/index';
  import { cameraFailuresFor } from '../../data/camera-availability.svelte.ts';

  let {
    mpuParams,
    params,
  }: {
    mpuParams?: Record<string, string>;
    params?: Record<string, string>;
  } = $props();

  const i18n = useI18n();
  // The host fixes the target printer for this extension mount.
  // svelte-ignore state_referenced_locally
  const printerId = (mpuParams ?? params)?.printerId ?? '';
  let root = $state<HTMLDivElement | null>(null);
  let failures = $derived(cameraFailuresFor(printerId));

  // System receives only the aggregate; this contribution owns camera names.
  $effect(() => {
    const element = root;
    if (!element) return;
    const count = failures.length;
    // The synchronous System listener reads its own reactive report map; do not
    // accidentally subscribe this effect to that map and create a report loop.
    untrack(() => element.dispatchEvent(new CustomEvent('mpu:fleet-health-report', {
      bubbles: true,
      composed: true,
      detail: count > 0 ? { severity: 'warn', count } : { severity: 'none', count: 0 },
    })));
  });
</script>

<div bind:this={root}>
  {#if failures.length > 0}
    <section class="camera-health">
      <h4>{i18n.t('widgets.camera.title')}</h4>
      <ul>
        {#each failures as camera (camera.uid || camera.name)}
          <li><bdi>{camera.name}</bdi><span>{i18n.t('fleet.camera.streamUnavailable')}</span></li>
        {/each}
      </ul>
    </section>
  {/if}
</div>

<style>
  :global(mpu-core-widgets-fleet-camera-health) { display: block; min-width: 0; }
  .camera-health { min-width: 0; border-block-start: 1px solid var(--border-color); padding-block-start: var(--space-sm); }
  h4 { margin: 0 0 var(--space-xs); color: var(--text-primary); font-size: var(--font-size-sm); }
  ul { display: flex; flex-direction: column; gap: var(--space-xs); margin: 0; padding: 0; list-style: none; }
  /* Names and translations wrap inside the narrow Health popover in either direction. */
  li { display: flex; flex-wrap: wrap; gap: var(--space-xs); min-width: 0; font-size: var(--font-size-xs); }
  bdi { color: var(--text-primary); font-weight: 600; overflow-wrap: anywhere; }
  li span { color: var(--warning); overflow-wrap: anywhere; }
</style>
