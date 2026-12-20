<script lang="ts">
  import { usePluginApi } from '../../../../plugin-sdk/src/svelte/index';

  import FileTable from '../../../shared/file-table/FileTable.svelte';
  import { createFileOps, type FileRef } from '../../../shared/file-table/file-ops.ts';
  import { useKlippyState } from '../../../shared/klippy-state/use-klippy-state.svelte.ts';
  import ThreeMFInspector from '../../../shared/3mf-parser/3Mf-Inspector.svelte';
  import { openThreeMF } from '../../../shared/3mf-parser/parser.ts';
  import type { ThreeMFHandle } from '../../../shared/3mf-parser/types.ts';

  import { is3mf, jobsCustomAction, jobsMenuItems } from '../../lib/jobs-menu.ts';
  import { uploadThreeMFPlate } from '../../../shared/3mf-parser/three-mf-upload.ts';
  import { acquireJobsModal } from '../../state/page-ui-state.svelte.ts';
  import { jobsActionBridge } from '../../actions.ts';
  import { runUiAction } from '../../../shared/action-controls';

  /** Reusable Jobs browser keeps its mounting printer until its parent remounts it. */
  let {
    scope,
    printerId,
    inspectPath,
    showHeaderTitle = true,
    embedded = false,
    inspectorOnly = false,
  }: {
    scope: string;
    printerId?: string;
    inspectPath?: string;
    showHeaderTitle?: boolean;
    embedded?: boolean;
    /** A deep-link inspector can outlive a replaced Jobs page table. */
    inspectorOnly?: boolean;
  } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  // A mounted browser keeps one printer even if the active tab changes mid-operation.
  const pinnedPrinterId = printerId ?? api.printer.id;
  const ops = createFileOps(api, pinnedPrinterId);
  const klippy = useKlippyState(api, pinnedPrinterId);
  const actionBridge = jobsActionBridge(api);
  let browserEl = $state<HTMLElement | null>(null);

  function reasonOf(error: unknown): string | null {
    const reasonKey = (error as { rejection?: { reasonKey?: string } } | null)?.rejection?.reasonKey;
    return reasonKey ? i18n.t(reasonKey) : null;
  }

  let printing = $state(false);
  $effect(() => {
    const target = pinnedPrinterId;
    if (!target) return;
    return api.moonrakerFor(target).subscribe(
      { print_stats: ['state'] },
      (data: unknown) => {
        const state = (data as { print_stats?: { state?: unknown } } | null)?.print_stats?.state;
        if (typeof state === 'string') printing = state === 'printing' || state === 'paused';
      },
      { immediate: true },
    );
  });

  let inspectorHandle = $state<ThreeMFHandle | null>(null);
  let inspectorOpen = $state(false);
  let inspectorBusy = $state(false);
  let inspectorError = $state('');

  // The counter preserves the parent fleet lock while the nested inspector opens and closes.
  $effect(() => {
    if (!inspectorOpen) return;
    return acquireJobsModal();
  });

  async function handleThreeMF(file: File, signal?: AbortSignal | null): Promise<void> {
    inspectorError = '';
    try {
      const handle = await openThreeMF(file);
      if (signal?.aborted) return;
      inspectorHandle = handle;
      inspectorOpen = true;
    } catch {
      if (!signal?.aborted) inspectorError = i18n.t('jobs.uploadPrint.parseFailed');
    }
  }

  async function openThreeMFFromPrinter(ref: FileRef, signal?: AbortSignal | null): Promise<void> {
    inspectorError = '';
    try {
      const blob = await ops.readBlob(ref);
      if (signal?.aborted) return;
      const name = ref.path.split('/').pop() ?? 'project.3mf';
      await handleThreeMF(new File([blob], name, { type: 'application/octet-stream' }), signal);
    } catch {
      if (!signal?.aborted) inspectorError = i18n.t('jobs.uploadPrint.downloadFailed');
    }
  }

  let inspectHandled = '';
  $effect(() => {
    const path = inspectPath;
    if (!path || path === inspectHandled || !is3mf(path)) return;
    inspectHandled = path;
    void openThreeMFFromPrinter({ root: 'gcodes', path, isDir: false });
  });

  /** Upload plate G-code first, then route print through guarded Moonraker requests. */
  async function uploadPlate(plateId: number, print: boolean, signal?: AbortSignal | null): Promise<void> {
    const handle = inspectorHandle;
    if (!handle || inspectorBusy || signal?.aborted || (print && !canPrint)) return;
    const plate = handle.inspection.plates.find((candidate) => candidate.id === plateId);
    if (!plate?.gcodePath) return;

    inspectorBusy = true;
    inspectorError = '';
    // The extraction helper updates this before its guarded print request.
    const progress: { stage: 'upload' | 'start' } = { stage: 'upload' };
    try {
      const completed = await uploadThreeMFPlate(handle, plateId, print, ops, signal, () => { progress.stage = 'start'; });
      if (!completed) return;
      inspectorOpen = false;
      inspectorHandle = null;
    } catch (error) {
      if (!signal?.aborted) inspectorError = progress.stage === 'start'
        ? (reasonOf(error) ?? i18n.t('jobs.uploadPrint.startFailed'))
        : i18n.t('jobs.uploadPrint.uploadFailed');
    } finally {
      inspectorBusy = false;
    }
  }

  async function handleAction(id: string, ref: FileRef, signal?: AbortSignal | null): Promise<void> {
    if (signal?.aborted) return;
    if (id === 'print' && is3mf(ref.path)) {
      await openThreeMFFromPrinter(ref, signal);
      return;
    }
    await jobsCustomAction(api, ops, id, ref, klippy.ready, pinnedPrinterId);
  }

  let canPrint = $derived(klippy.ready && !printing);
  let printHint = $derived(
    !klippy.ready
      ? i18n.t('common.klipperNotReady')
      : printing
        ? i18n.t('jobs.uploadPrint.busyPrinting')
        : '',
  );
</script>

<div class="jobs-browser" class:inspector-only={inspectorOnly} bind:this={browserEl}>
  {#if !inspectorOnly}
    <FileTable
      root="gcodes"
      {scope}
      mode="gcode"
      showAdd
      title={i18n.t('jobs.title')}
      {showHeaderTitle}
      {embedded}
      printerId={pinnedPrinterId}
      {actionBridge}
      menuItems={(ref, isDir) => jobsMenuItems(i18n, ref, isDir, klippy.ready)}
      onAction={handleAction}
      onThreeMF={handleThreeMF}
    />
  {/if}

  <ThreeMFInspector
    open={inspectorOpen}
    handle={inspectorHandle}
    busy={inspectorBusy}
    {canPrint}
    {printHint}
    t={i18n.t}
    {actionBridge}
    onClose={() => {
      inspectorOpen = false;
      inspectorHandle = null;
    }}
    onUpload={(plateId, signal) => uploadPlate(plateId, false, signal)}
    onUploadAndPrint={(plateId, signal) => uploadPlate(plateId, true, signal)}
  />

  {#if inspectorError}
    <div class="error-toast" role="alert">
      <span>{inspectorError}</span>
      <button class="error-close" type="button" onclick={() => runUiAction(actionBridge, browserEl, 'tmf-error-close', () => { inspectorError = ''; })} aria-label={i18n.t('common.close')}>×</button>
    </div>
  {/if}
</div>

<style>
  .jobs-browser {
    height: 100%;
    min-width: 0;
    min-height: 0;
  }
  /* The deep-link inspector is fixed-position and must not consume page height. */
  .inspector-only { height: 0; }
  .error-toast {
    position: fixed;
    z-index: 400;
    inset-block-start: var(--space-md);
    inset-inline: var(--space-md);
    max-width: 560px;
    margin-inline: auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-md);
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--danger);
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    box-shadow: var(--shadow-lg);
    color: var(--danger);
    font-size: var(--font-size-sm);
  }
  .error-close {
    min-width: 44px;
    min-height: 44px;
    border: 0;
    background: transparent;
    color: inherit;
    font-size: var(--font-size-lg);
    cursor: pointer;
  }
</style>
