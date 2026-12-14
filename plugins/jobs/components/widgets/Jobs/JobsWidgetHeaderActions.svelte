<script lang="ts">
  import { usePluginApi } from '../../../../../plugin-sdk/src/svelte/index';
  import FileTableHeaderActions from '../../../../shared/file-table/FileTableHeaderActions.svelte';
  import { jobsActionBridge } from '../../../actions.ts';

  const api = usePluginApi();
  const actionBridge = jobsActionBridge(api);
</script>

{#key api.printer.id}
  <!-- The separate widget header must follow the same printer as its table. -->
  <FileTableHeaderActions scope="widget:gcodes" mode="gcode" root="gcodes" showAdd printerId={api.printer.id} {actionBridge} />
{/key}
