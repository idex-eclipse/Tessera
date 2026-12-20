<script lang="ts">
  import type { Snippet } from 'svelte';

  // Keep the widget's controls mounted without browser-only section measurement.
  let { children, onToggle, contentHeight = $bindable(0) }: {
    children: Snippet; onToggle: () => void; contentHeight?: number;
  } = $props();
</script>

<button class="section-head" onclick={onToggle}>Toggle</button>
{@render children()}
