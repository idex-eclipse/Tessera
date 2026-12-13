<script lang="ts">
  import { usePluginApi } from '../../../../../../plugin-sdk/src/svelte/index';
  import { useCalibrations } from '../../../../data/use-calibrations.svelte.ts';
  import { gallerySorted, loadPreview } from '../../../../state/shaper-state.svelte.ts';
  import { calibrationControls } from '../../../../actions.ts';

  const api = usePluginApi();
  const i18n = api.i18n;
  const store = useCalibrations(api);
  const clickAction = calibrationControls(api).click;

  let items = $derived(gallerySorted(store.shaperState));
  // артефакты последнего прогона ЛЮБОЙ панели (shaper pipe / belts pipe)
  let newSet = $derived(new Set([...store.shaperState.lastArtifacts, ...store.shaperState.beltArtifacts]));

  function fmtTime(modified: number): string {
    return new Date(modified * 1000).toLocaleString();
  }
</script>

<div class="graphs">
  {#if !store.shaperState.galleryLoaded}
    <p class="hint">…</p>
  {:else if items.length === 0}
    <p class="hint">{i18n.t('calibrations.shaper.galleryEmpty')}</p>
  {:else}
    <div class="gallery">
      {#each items as it (it.path)}
        <button
          class="g-item"
          class:active={store.shaperState.selected === it.path}
          class:artifact={newSet.has(it.path)}
          use:clickAction={{ id: 'select-shaper-graph', target: 'printer', titleKey: 'calibrations.shaper.gallery',
            params: () => ({ path: it.path }), enabled: () => items.some(item => item.path === it.path),
            run: ctx => loadPreview(store.shaperState, api.moonrakerFor(ctx.printerId!), it.path) }}
          title={fmtTime(it.modified)}
        >
          <span class="g-name">{it.path.split('/').pop()}</span>
          <span class="g-meta">
            {#if it.tag}<span class="tag">{it.tag}</span>{/if}
            {#if newSet.has(it.path)}
              <span class="tag new">{i18n.t('calibrations.shaper.newBadge')}</span>
            {/if}
          </span>
        </button>
      {/each}
    </div>

    {#if store.shaperState.previewUrl}
      <img class="preview" src={store.shaperState.previewUrl} alt={store.shaperState.selected ?? ''} />
    {/if}
  {/if}
</div>

<style>
  .graphs { display: flex; flex-direction: column; gap: var(--space-sm); }
  .hint { margin: 0; color: var(--text-muted); font-size: var(--font-size-sm); }

  .gallery { display: flex; gap: var(--space-xs); flex-wrap: wrap; }
  .g-item {
    display: flex; flex-direction: column; gap: 2px; align-items: flex-start;
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--border-color); border-radius: var(--radius-sm);
    background: transparent; color: var(--text-secondary); cursor: pointer;
    font-size: var(--font-size-xs); max-width: 220px;
  }
  .g-item:hover { background: var(--bg-surface-hover); }
  .g-item.active { border-color: var(--accent); color: var(--accent); }
  .g-item.artifact { border-style: dashed; border-color: var(--accent); }
  .g-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
  .g-meta { display: flex; gap: 4px; }
  .tag {
    padding: 0 5px; border-radius: 4px; background: var(--bg-surface-active);
    color: var(--accent); font-size: var(--font-size-2xs); font-weight: 600;
  }
  .tag.new { background: var(--accent); color: var(--accent-text); }

  .preview {
    max-width: 100%; max-height: 420px; object-fit: contain;
    border: 1px solid var(--border-color); border-radius: var(--radius-sm);
    background: var(--bg-surface-hover);
  }
</style>
