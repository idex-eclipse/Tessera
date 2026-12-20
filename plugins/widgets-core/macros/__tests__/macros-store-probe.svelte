<script lang="ts">
  import type { PluginApi } from '../../../../plugin-sdk/src/types';
  import { useMacros, type MacrosStore } from '../data/use-macros.svelte';

  let { api, printerId, onStore }: { api: PluginApi; printerId: string; onStore: (store: MacrosStore) => void } = $props();
  // Hold the printer's warm core while command tests await live macro discovery.
  // svelte-ignore state_referenced_locally
  const store = useMacros(api, printerId);
  // svelte-ignore state_referenced_locally
  onStore(store);
</script>
