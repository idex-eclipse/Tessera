<script lang="ts">
  import Loader from '../../../../../../shared/loader/Loader.svelte';
  import { usePluginApi } from '../../../../../../../plugin-sdk/src/svelte/index';

  import { gcode, runGcode } from '../../../../../lib/commands';
  import { calibrationControls } from '../../../../../actions.ts';
  import type { BedMeshTools, BedMeshStore } from '../../../../../data/use-bed-mesh.svelte.ts';

  let { store }: { store: BedMeshStore } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const clickAction = calibrationControls(api).click;

  let busy = $state('');

  // Убраны probeCalibrate и manualProbe — они на вкладке "Probe & Z-offset"
  const TOOLS: Array<{ key: keyof BedMeshTools; labelKey: string; script: string }> = [
    { key: 'zTilt', labelKey: 'bedMesh.tools.zTilt', script: gcode.zTiltAdjust },
    { key: 'qgl', labelKey: 'bedMesh.tools.qgl', script: gcode.quadGantryLevel },
    { key: 'screws', labelKey: 'bedMesh.tools.screws', script: gcode.screwsTiltCalculate },
  ];

  let visible = $derived(TOOLS.filter((t) => store.tools[t.key]));

  async function run(printerId: string, toolKey: string, script: string): Promise<void> {
    busy = toolKey;
    try {
      await runGcode(api.moonrakerFor(printerId), script);
      if (api.printer.id === printerId) await store.refresh();
      // После SCREWS_TILT_CALCULATE открываем overlay с результатами
      if (toolKey === 'screws') store.toggleScrewsOverlay();
    } catch (e) {
      console.error('[bed-mesh] gcode failed:', script, e);
    } finally {
      busy = '';
    }
  }
</script>

{#if visible.length === 0}
  <p class="empty">{i18n.t('bedMesh.tools.empty')}</p>
{:else}
  <div class="tools-list">
    {#each visible as tool (tool.key)}
      <button
        class="tool-btn"
        disabled={busy !== ''}
        use:clickAction={{ id: 'run-mesh-tool', target: 'printer', titleKey: tool.labelKey,
          params: () => ({ tool: tool.key }), enabled: () => busy === '' && store.tools[tool.key],
          run: ctx => run(ctx.printerId!, tool.key, tool.script) }}
      >
        <span class="tool-label">{i18n.t(tool.labelKey)}</span>
        {#if busy === tool.key}
          <Loader size="sm" inline text="" />
        {/if}
      </button>
    {/each}
  </div>
{/if}

<style>
  .empty {
    color: var(--text-muted);
    text-align: center;
    padding: var(--space-md);
    font-size: var(--font-size-sm);
  }

  .tools-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  .tool-btn {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background: var(--bg-surface-hover-no-override);
    color: var(--text-primary);
    font-size: var(--font-size-sm);
    cursor: pointer;
    text-align: start;
    transition: background var(--transition-fast), border-color var(--transition-fast);
  }

  .tool-btn:hover:not(:disabled) {
    background: var(--bg-surface-active);
    border-color: var(--accent);
  }

  .tool-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .tool-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }


</style>
