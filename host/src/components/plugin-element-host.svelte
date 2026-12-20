<script lang="ts">
  import { untrack } from 'svelte';
  import type { MpuParams, PluginApi } from '../../../plugin-sdk/src/types';

  import { mountActionSurface } from '../core/action-registry.svelte';

  /** Custom Element поверхности: хост инжектит api и params свойствами. */
  type MpuElement = HTMLElement & { api: PluginApi; params: MpuParams };

  let {
    tag,
    api,
    params = {},
    fill = true,
    actionPrinterId,
  }: {
    tag: string;
    api: PluginApi;
    params?: MpuParams;
    fill?: boolean;
    /** Explicit host-owned target for per-printer surfaces. */
    actionPrinterId?: string;
  } = $props();

  let hostEl: HTMLDivElement | null = null;
  let current: MpuElement | null = null;

  function syncDataset(el: HTMLElement, p: MpuParams): void {
    for (const [key, value] of Object.entries(p)) {
      el.dataset[key] = String(value);
    }
  }

  let release: (() => void) | undefined;
  let mountedParams: MpuParams = {};

  /** Custom elements currently read params at mount, so only changed values require a new instance. */
  function sameParams(next: MpuParams): boolean {
    const keys = Object.keys(next);
    return keys.length === Object.keys(mountedParams).length &&
      keys.every(key => next[key] === mountedParams[key]);
  }

  function cleanup(): void {
    release?.();
    current?.remove();
    current = null;
  }

  function mountEl(): void {
    cleanup();
    if (!hostEl) return;

    if (!tag || !customElements.get(tag)) {
      hostEl.innerHTML = `<div class="plugin-error">Element not registered: ${tag || '(empty)'}</div>`;
      return;
    }

    // Исключение в конструкторе/connectedCallback чужого CE не должно ронять хост
    try {
      current = document.createElement(tag) as MpuElement;
      current.api = api;
      // The next effect remounts on changed values; object identity alone must not discard a dialog.
      const initialParams = untrack(() => params);
      mountedParams = { ...initialParams };
      current.params = initialParams;
      syncDataset(current, initialParams);
      release = mountActionSurface(api, current, () => actionPrinterId);
      hostEl.appendChild(current);
    } catch (error) {
      console.error(`[plugin-element-host] <${tag}> failed to mount`, error);
      cleanup();
      hostEl.innerHTML = `<div class="plugin-error">Element failed: ${tag}</div>`;
    }
  }

  $effect(() => {
    void hostEl;
    void tag;
    void api;
    untrack(mountEl);
    return cleanup;
  });

  $effect(() => {
    const next = params;
    if (current && !sameParams(next)) untrack(mountEl);
  });
</script>

<div class="host" class:fill bind:this={hostEl}></div>

<style>
  .host { min-height: 0; }
  .host.fill { height: 100%; }
  .host :global(.plugin-error) {
    padding: var(--space-md);
    color: var(--danger);
    font-size: var(--font-size-sm);
  }
</style>
