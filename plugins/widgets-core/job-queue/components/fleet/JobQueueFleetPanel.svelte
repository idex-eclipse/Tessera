<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { PluginApi } from '../../../../../plugin-sdk/src/types.ts';
  import { useWidget } from '../../../../../plugin-sdk/src/svelte/index';

  import { setFleetContribution } from '../../../fleet-contributions.ts';
  import FleetActionButton from '../../../../shared/fleet-action-button.svelte';
  import FleetDialog from '../../../../shared/fleet-dialog.svelte';
  import { jobQueueFleetTags } from '../../data/job-queue-fleet.ts';
  import { useJobQueue } from '../../data/use-job-queue.svelte.ts';
  import { jobQueueActionBridge } from '../../actions';
  import JobQueueContent from '../shared/JobQueueContent.svelte';

  /** Fleet parameters bind queue state and commands to the card's printer. */
  let {
    mpuApi,
    mpuParams,
    params,
  }: {
    mpuApi?: PluginApi;
    mpuParams?: Record<string, string>;
    params?: Record<string, string>;
  } = $props();

  const contextApi = useWidget();
  const api = mpuApi ?? contextApi;
  const printerId = (mpuParams ?? params)?.printerId ?? api.printer.id;
  const printerName = $derived(api.printers.find((printer) => printer.id === printerId)?.name ?? printerId);
  const queue = useJobQueue(api, printerId);
  const actionBridge = jobQueueActionBridge(api);
  const fleetSource = Symbol('job-queue');
  let open = $state(false);

  // Fleet keeps hidden panels mounted, so tags follow the card's printer even when its dialog is closed.
  $effect(() => {
    const tags = jobQueueFleetTags(queue.fresh, queue.available, queue.jobs, queue.state);
    setFleetContribution(api.fleet, printerId, fleetSource,
      tags.length > 0 ? { tags, searchText: '' } : null);
  });

  onDestroy(() => setFleetContribution(api.fleet, printerId, fleetSource, null));
</script>

<FleetActionButton label={api.i18n.t('widgets.jobQueue.title')} icon="rows" {actionBridge} onclick={() => (open = true)} />

<FleetDialog
  {open}
  size="medium"
  title={api.i18n.t('widgets.jobQueue.fleetDialogTitle', { name: printerName })}
  closeLabel={api.i18n.t('common.close')}
  {actionBridge}
  onClose={() => (open = false)}
>
  <div class="queue-dialog-body">
    <JobQueueContent {printerId} {api} />
  </div>
</FleetDialog>

<style>
  .queue-dialog-body {
    height: 100%;
    min-width: 0;
    min-height: 0;
    padding: var(--space-sm);
    overflow: hidden;
  }
</style>
