<script lang="ts">
  import { onMount } from 'svelte';
  import type { PluginApi } from '../../../../../plugin-sdk/src/types';
  import { useCameras, type CamerasStore } from '../../data/use-cameras.svelte';

  let { api, onReady }: { api: PluginApi; onReady: (store: CamerasStore) => void } = $props();
  // The fixture API is fixed for this mount so the hook can register lifecycle cleanup.
  // svelte-ignore state_referenced_locally
  const store = useCameras(api);

  // The test receives a live component-owned store after its lifecycle hooks exist.
  onMount(() => onReady(store));
</script>
