<script lang="ts">
  import { ExtensionPoint, usePluginApi } from '../../../../plugin-sdk/src/svelte/index';

  import GCodeViewer from '../shared/GCodeViewer.svelte';
  import { ensureParsed, getEntry, reloadParsed } from '../../data/gcode-store.svelte';

  import { usePrintProgress } from '../../data/use-print-progress.svelte';
  import { segmentAtOffset } from '../../lib/parse-gcode';

  import { untrack } from 'svelte';

  import { isCleared, unclear, clearPreview } from '../../state/preview-ui-state.svelte';
  import { previewControls, previewHelpButton } from '../../actions';
  import Icon from '../../../shared/icons/Icon.svelte';
  import Loader from '../../../shared/loader/Loader.svelte';
  import HeaderHelp from '../../../shared/header-help/HeaderHelp.svelte';

  const api = usePluginApi();
  const controls = previewControls(api);
  const bindHelp = previewHelpButton(api);
  const i18n = api.i18n;
  let { params = {} }: { params?: Record<string, string> } = $props();
  const progress = usePrintProgress(api);
  let printFile = $derived(progress.filename);
  let cleared = $derived(isCleared(api, 'page'));
  let path = $derived(
    !cleared && params.file
      ? params.file
      : !cleared && printFile
        ? `gcodes/${printFile}`
        : '',
  );
  let fileName = $derived(path.split('/').pop() ?? '');
  let entry = $derived(getEntry(api, path));

  let relViewed = $derived(path.startsWith('gcodes/') ? path.slice(7) : path);

  let progressSeg = $derived(
    entry?.status === 'ok' && progress.printing && progress.filename === relViewed
      ? segmentAtOffset(entry.parsed, progress.filePosition)
      : null,
  );

  $effect(() => {
    if (params.file) unclear(api, 'page');
  });

  // Новая печать (смена файла в print_stats) снимает «Очистить»; при открытии страницы
  // уже очищенное состояние сохраняется (сравниваем только со вторым и далее значениями).
  let lastPrintFile = untrack(() => printFile);
  $effect(() => {
    const fn = printFile;
    if (fn === lastPrintFile) return;
    lastPrintFile = fn;
    if (fn) untrack(() => unclear(api, 'page'));
  });

  // Keep the page controller mounted while parsing or displaying an error, so Reload remains available.
  const panel = { controls: {
    'clear-preview': { enabled: () => Boolean(path), run: (ctx: { printerId: string | null }) => clearPreview(api, 'page', ctx.printerId!) },
    'reload-preview': { enabled: () => Boolean(path), run: (ctx: { printerId: string | null }) => reloadParsed(api, path, ctx.printerId!) },
  } };

  $effect(() => { void path; api.actions.invalidate(); });

  $effect(() => {
    ensureParsed(api, path);
  });
</script>

<!-- page (replacement): the whole page content -->
<ExtensionPoint point="page">
  {#snippet original()}
    <div class="preview-page" use:controls.bind={panel}>
      <div class="preview-card">
        <div class="page-header">
          <span class="page-title">{i18n.t('gcodePreview.title')}</span>
          {#if fileName}
            <bdi class="file-name">{fileName}</bdi>
            <button
              class="clear-btn"
              title={i18n.t('gcodePreview.clear')}
              aria-label={i18n.t('gcodePreview.clear')}
              use:controls.button={{ id: 'clear-preview' }}
            >
              <Icon name="x" size={14} />
            </button>
          {/if}
          <HeaderHelp title={i18n.t('gcodePreview.help.Title')} bindTrigger={bindHelp}>
            <h4>{i18n.t('gcodePreview.help.FollowTitle')}</h4>
            <p>{i18n.t('gcodePreview.help.FollowText')}</p>

            <h4>{i18n.t('gcodePreview.help.LayersTitle')}</h4>
            <p>{i18n.t('gcodePreview.help.LayersText')}</p>

            <h4>{i18n.t('gcodePreview.help.ColorsTitle')}</h4>
            <p>{i18n.t('gcodePreview.help.ColorsText')}</p>

            <h4>{i18n.t('gcodePreview.help.ExcludeTitle')}</h4>
            <p>{i18n.t('gcodePreview.help.ExcludeText')}</p>
          </HeaderHelp>
        </div>

        <div class="preview-body">
          {#if !path}
            <p class="empty">{i18n.t('gcodePreview.noFile')}</p>
            <p class="empty-hint">{i18n.t('gcodePreview.noFileHint')}</p>
          {:else if !entry || entry.status === 'loading'}
            <Loader size="lg" block text={i18n.t('gcodePreview.loading')} />
          {:else if entry.status === 'error'}
            <p class="error">{entry.message}</p>
          {:else}
            <GCodeViewer parsed={entry.parsed} progressSeg={progressSeg} />
          {/if}
        </div>
      </div>
    </div>
  {/snippet}
</ExtensionPoint>

<style>
  .preview-page { height: 100%; }
  .preview-card { display: flex; flex-direction: column; height: 100%; background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: var(--radius-md); box-shadow: var(--shadow-sm); overflow: hidden; }
  .preview-card .page-header { margin-bottom: 0; }
  .file-name { direction: ltr; unicode-bidi: isolate; color: var(--text-muted); font-family: monospace; font-size: var(--font-size-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .preview-body { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: var(--space-md); }
  .empty { color: var(--text-muted); text-align: center; padding: var(--space-lg); }
  .empty-hint { color: var(--text-muted); font-size: var(--font-size-sm); text-align: center; }
  .error { color: var(--danger); }

  .clear-btn {
    margin-inline-start: auto;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    flex-shrink: 0;
  }

  .clear-btn:hover { background: var(--bg-surface-hover); color: var(--danger); }
</style>
