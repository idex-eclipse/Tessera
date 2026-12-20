<script lang="ts">
  import type { Snippet } from 'svelte';

  // Keep the slider children mounted without browser-only section measurement.
  let { children }: { children: Snippet } = $props();
</script>

{@render children()}
