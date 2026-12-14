<script lang="ts">
  import { onMount } from 'svelte';
  import type { MoonrakerProxyHandle, PluginApi } from '../../../../plugin-sdk/src/types.ts';
  import { useWidget } from '../../../../plugin-sdk/src/svelte/index';

  import FleetActionButton from '../../../shared/fleet-action-button.svelte';
  import FleetDialog from '../../../shared/fleet-dialog.svelte';
  import HistoryStats from '../page/HistoryStats.svelte';
  import { buildHistoryFleetIndex } from '../../lib/fleet-index.ts';
  import { historyActionBridge } from '../../actions.ts';

  /** The host injects the card printer so opening another card never uses the active tab. */
  let {
    mpuApi,
    mpuParams,
    params,
  }: {
    mpuApi?: PluginApi;
    mpuParams?: Record<string, string>;
    params?: Record<string, string>;
  } = $props();

  const api = mpuApi ?? useWidget();
  const actionBridge = historyActionBridge(api);
  const printerId = (mpuParams ?? params)?.printerId ?? api.printer.id;
  const printerName = $derived(api.printers.find((printer) => printer.id === printerId)?.name ?? printerId);
  let open = $state(false);

  // Fleet keeps hidden panels mounted, so this printer's tag stays current while filtering.
  onMount(() => {
    let handle: MoonrakerProxyHandle;
    try {
      handle = api.moonrakerFor(printerId);
    } catch {
      api.fleet.retract(printerId);
      return;
    }

    let loadSeq = 0;
    /** Read only enough descending history pages to find the latest finished print. */
    async function load(): Promise<void> {
      const seq = ++loadSeq;
      let start = 0;
      try {
        while (true) {
          const response = await handle.request<{ jobs?: Array<{ status?: unknown }> }>('server.history.list', {
            limit: 2,
            start,
            order: 'desc',
          });
          if (seq !== loadSeq) return;
          const jobs = Array.isArray(response?.jobs) ? response.jobs : [];
          const entry = buildHistoryFleetIndex(jobs);
          if (entry) {
            api.fleet.publish(printerId, entry);
            return;
          }
          if (jobs.length < 2) {
            api.fleet.retract(printerId);
            return;
          }
          start += jobs.length;
        }
      } catch {
        // A failed refresh cannot justify retaining a possibly stale outcome tag.
        if (seq === loadSeq) api.fleet.retract(printerId);
      }
    }

    const offHistory = handle.onNotify('notify_history_changed', () => void load());
    const offConnection = handle.onConnectionStatusChange((state) => {
      if (state === 'open') void load();
      else {
        loadSeq++;
        api.fleet.retract(printerId);
      }
    });
    if (handle.readyState === 'open') void load();

    return () => {
      loadSeq++;
      offHistory();
      offConnection();
      api.fleet.retract(printerId);
    };
  });
</script>

<!-- The shared button and dialog preserve touch targets, focus handling, and narrow-screen sizing. -->
<FleetActionButton label={api.i18n.t('stats.combinedTitle')} icon="activity" onclick={() => (open = true)}
  {actionBridge} actionId="fleet-open-stats" />

<FleetDialog
  {open}
  title={api.i18n.t('history.fleetDialogTitle', { name: printerName })}
  closeLabel={api.i18n.t('common.close')}
  onClose={() => (open = false)}
  {actionBridge}
>
  <HistoryStats {printerId} {actionBridge} />
</FleetDialog>
