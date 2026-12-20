<script lang="ts">
  import KlipperErrorHelp from '../../../shared/klipper-errors/KlipperErrorHelp.svelte';
  import { usePluginApi } from '../../../../plugin-sdk/src/svelte/index';
  import { systemActionBridge } from '../../actions';

  let { params = {} }: { params?: Record<string, string> } = $props();
  const actionBridge = systemActionBridge(usePluginApi());
</script>

<!-- The notification host owns placement; this element owns the action and its popover. -->
<KlipperErrorHelp hintId={params.hintId ?? null} compact {actionBridge} />
