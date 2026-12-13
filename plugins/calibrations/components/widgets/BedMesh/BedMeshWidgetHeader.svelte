<script lang="ts">
  import Loader from '../../../../shared/loader/Loader.svelte';
  import { usePluginApi } from '../../../../../plugin-sdk/src/svelte/index';

  import Icon from '../../../../shared/icons/Icon.svelte';

  import { useBedMesh, type BedMeshTools } from '../../../data/use-bed-mesh.svelte.ts';
  import { gcode, runGcode } from '../../../lib/commands.ts';
  import { calibrationControls } from '../../../actions.ts';

  import { useKlippyState } from '../../../../shared/klippy-state/use-klippy-state.svelte.ts';

  const api = usePluginApi();
  const i18n = api.i18n;
  const store = useBedMesh(api);
  const klippy = useKlippyState(api);  
  const clickAction = calibrationControls(api).click;

  let busy = $state('');
  let menuOpen = $state(false);
  let btnEl = $state<HTMLButtonElement | null>(null);
  const MENU_MIN_WIDTH = 230;
  const MENU_MARGIN = 8;
  let menuPos = $state({ top: 0, left: 0 });
  let menuRtl = $state(false);

  const TOOLS: Array<{ key: keyof BedMeshTools; labelKey: string; script: string }> = [
    { key: 'zTilt', labelKey: 'bedMesh.tools.zTilt', script: gcode.zTiltAdjust },
    { key: 'qgl', labelKey: 'bedMesh.tools.qgl', script: gcode.quadGantryLevel },
    { key: 'screws', labelKey: 'bedMesh.tools.screws', script: gcode.screwsTiltCalculate },
  ];

  let visible = $derived(TOOLS.filter((t) => store.tools[t.key]));

  function toggleMenu(): void {
    if (!menuOpen && btnEl) {
      const r = btnEl.getBoundingClientRect();
      menuRtl = document.documentElement.getAttribute('dir') === 'rtl';
      // Меню не должно выходить за экран: кнопка может быть у края узкого окна.
      const w = Math.min(MENU_MIN_WIDTH, window.innerWidth - 2 * MENU_MARGIN);
      const maxEdge = window.innerWidth - MENU_MARGIN;
      menuPos = {
        top: r.bottom + 4,
        left: menuRtl
          ? Math.min(Math.max(r.left, MENU_MARGIN), maxEdge - w)
          : Math.max(Math.min(r.right, maxEdge), MENU_MARGIN + w),
      };
    }
    menuOpen = !menuOpen;
  }

  function closeMenu(): void {
    menuOpen = false;
  }

  async function run(printerId: string, toolKey: string, script: string): Promise<void> {
    if (busy) return;
    closeMenu();

    // MANUAL_PROBE: скрипт висит до конца сессии зондирования — не await
    if (toolKey === 'manualProbe') {
      busy = toolKey;
      runGcode(api.moonrakerFor(printerId), script)
        .catch((e) => console.error('[bed-mesh] gcode failed:', script, e))
        .finally(() => {
          busy = '';
        });
      setTimeout(() => void store.refresh(), 400);
      return;
    }

    busy = toolKey;
    try {
      await runGcode(api.moonrakerFor(printerId), script);
      if (api.printer.id === printerId) await store.refresh();
      // После SCREWS_TILT_CALCULATE открываем overlay с результатами
      if (toolKey === 'screws' && api.printer.id === printerId) store.toggleScrewsOverlay();
    } catch (e) {
      console.error('[bed-mesh] gcode failed:', script, e);
    } finally {
      busy = '';
    }
  }
</script>

<div class="header-actions">
  {#if visible.length > 0}
    <button
      class="hdr-btn"
      bind:this={btnEl}
      disabled={busy !== '' || !klippy.ready}
      use:clickAction={{ id: 'toggle-mesh-tools-menu', enabled: () => busy === '' && klippy.ready,
        run: toggleMenu }}
      title={!klippy.ready ? i18n.t('common.klipperNotReady') : i18n.t('bedMesh.widget.tools')}
    >
      {#if busy !== ''}
        <Loader size="sm" inline text="" />
      {:else}
        <Icon name="tool" size={15} />
      {/if}
    </button>

    {#if menuOpen}
      <div class="menu-backdrop" use:clickAction={{ id: 'close-mesh-tools-menu', run: closeMenu }} role="presentation"></div>

      <div
        class="menu"
        style="top: {menuPos.top}px; left: {menuPos.left}px; transform: {menuRtl ? 'none' : 'translateX(-100%)'}"
        role="menu"
      >
        {#each visible as tool (tool.key)}
          <button
            class="menu-item"
            role="menuitem"
            disabled={busy !== '' || !klippy.ready}
            use:clickAction={{ id: 'run-mesh-tool', target: 'printer', titleKey: tool.labelKey,
              params: () => ({ tool: tool.key }), enabled: () => busy === '' && klippy.ready && store.tools[tool.key],
              run: ctx => run(ctx.printerId!, tool.key, tool.script) }}
          >
            <span class="item-label">{i18n.t(tool.labelKey)}</span>
            {#if busy === tool.key}
              <Loader size="sm" inline text="" />
            {/if}
          </button>
        {/each}
      </div>
    {/if}
  {/if}

  <!-- Open Page: всегда доступен, даже если инструментов в конфиге нет -->
  <button class="hdr-btn" title={i18n.t('bedMesh.widget.openPage')}
    use:clickAction={{ id: 'open-mesh-page', target: 'printer', titleKey: 'bedMesh.widget.openPage',
      run: ctx => { if (ctx.printerId) globalThis.location.hash = `#/p/${encodeURIComponent(ctx.printerId)}/calibrations?section=mesh`; } }}>
    <Icon name="expand" size={15} />
  </button>
</div>

<style>
  .header-actions {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
  }

  .hdr-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    transition: background var(--transition-fast), color var(--transition-fast);
  }

  .hdr-btn:hover:not(:disabled) {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  .hdr-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  /* fixed-меню не режется overflow'ом карточки виджета */
  .menu-backdrop {
    position: fixed;
    inset: 0;
    z-index: 390;
  }

  .menu {
    position: fixed;
    z-index: 400;
    min-width: min(230px, calc(100vw - 16px));
    max-width: min(320px, calc(100vw - 16px));
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--space-xs);
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-lg);
  }

  .menu-item {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-xs) var(--space-sm);
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-primary);
    font-size: var(--font-size-sm);
    text-align: start;
    cursor: pointer;
  }

  .menu-item:hover:not(:disabled) {
    background: var(--bg-surface-hover);
  }

  .menu-item:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .item-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }



  /* сенсорный указатель (а не узкое окно): зона нажатия ≥ 36px */
  @media (pointer: coarse) {
    .hdr-btn { width: 36px; height: 36px; }
  }
</style>
