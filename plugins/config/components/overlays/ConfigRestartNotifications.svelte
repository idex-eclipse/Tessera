<script lang="ts">
  import { onMount } from 'svelte';
  import { usePluginApi } from '../../../../plugin-sdk/src/svelte/index';
  import { configRestartMonitor, type RestartAttempt } from '../../../shared/file-table/config-restart-monitor';
  import { buildConfigFleetIndex } from '../../lib/fleet-index';
  import { notifyConfigRestartFailure } from '../../notifications';
  import { editorSession } from '../../state/editor-session.svelte';

  const api = usePluginApi();
  let printerIds = $state<string[]>([]);
  let restartStates = $state<Record<string, { attempt: RestartAttempt | null; needed: boolean }>>({});

  /** Keep listener updates printer-scoped, including when another printer tab is active. */
  function setRestartState(id: string, patch: Partial<{ attempt: RestartAttempt | null; needed: boolean }>): void {
    restartStates = { ...restartStates, [id]: { attempt: null, needed: false, ...restartStates[id], ...patch } };
  }

  // The overlay stays mounted while Fleet is closed, so Config tags are ready when it opens.
  $effect(() => {
    for (const id of printerIds) {
      const state = restartStates[id];
      const entry = buildConfigFleetIndex(editorSession(id), state?.attempt ?? null, state?.needed ?? false);
      if (entry.tags.length) api.fleet.publish(id, entry);
      else api.fleet.retract(id);
    }
  });

  /** A persistent overlay observes restored checks even when Config is not the current page. */
  onMount(() => {
    const subscriptions = new Map<string, Array<() => void>>();

    function attach(printers: Array<{ id: string }>): void {
      const active = new Set(printers.map((printer) => printer.id));
      for (const [id, unsubs] of subscriptions) {
        if (active.has(id)) continue;
        for (const unsub of unsubs) unsub();
        subscriptions.delete(id);
        api.fleet.retract(id);
      }
      for (const printer of printers) {
        if (subscriptions.has(printer.id)) continue;
        const monitor = configRestartMonitor(printer.id, api.moonrakerFor(printer.id));
        subscriptions.set(printer.id, [
          monitor.subscribe((attempt) => {
            setRestartState(printer.id, { attempt });
            notifyConfigRestartFailure(api, printer.id, attempt);
          }),
          monitor.subscribeRestartNeeded((needed) => setRestartState(printer.id, { needed })),
        ]);
      }
      printerIds = printers.map((printer) => printer.id);
    }

    attach(api.printers);
    const offPrinters = api.onPrintersChange(attach);
    return () => {
      offPrinters();
      for (const [id, unsubs] of subscriptions) {
        for (const unsub of unsubs) unsub();
        api.fleet.retract(id);
      }
    };
  });
</script>

<!-- The overlay provides lifecycle only; the host notification center owns visible chrome. -->
