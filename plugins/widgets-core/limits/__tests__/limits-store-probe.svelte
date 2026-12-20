<script lang="ts">
  import type { PluginApi } from '../../../../plugin-sdk/src/types';
  import { useLimits, type LimitsStore } from '../data/use-limits.svelte';

  let { api, onStore }: { api: PluginApi; onStore: (store: LimitsStore) => void } = $props();
  // Hold the printer core for this test just as the real widget does.
  // svelte-ignore state_referenced_locally
  const store = useLimits(api);
  // svelte-ignore state_referenced_locally
  onStore(store);
</script>
