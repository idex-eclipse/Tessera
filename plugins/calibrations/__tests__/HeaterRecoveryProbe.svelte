<script lang="ts">
  import type { PluginApi } from '../../../plugin-sdk/src/types';
  import { useHeaterMonitor } from '../data/use-heater.svelte';

  let { api, printerId }: { api: PluginApi; printerId: string } = $props();

  // A mounted consumer exercises the keeper and the real Svelte update path.
  // These test props are intentionally fixed for the mounted probe's lifetime.
  // svelte-ignore state_referenced_locally
  const monitor = useHeaterMonitor(api, printerId);
  monitor.setHeater('extruder');
</script>

<span data-testid="heater-recovery">{monitor.sensors[0]?.temperature ?? 'missing'}</span>
