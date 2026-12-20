<script lang="ts">
  import { onDestroy } from 'svelte';
  import { ExtensionPoint, useWidget, useI18n } from '../../../../../../plugin-sdk/src/svelte/index';
  import type { MpuParams } from '../../../../../../plugin-sdk/src/types';
  import ConfirmDialog from '../../../../../shared/confirm-dialog.svelte';
  import Icon from '../../../../../shared/icons/Icon.svelte';
  import { isRtl } from '../../../../../shared/popover-align';

  import CameraStream from '../../shared/CameraStream.svelte';
  import CameraDialog from '../../shared/CameraDialog.svelte';
  import CameraViewer from '../../shared/CameraViewer.svelte';
  import { useCameras } from '../../../data/use-cameras.svelte.ts';
  import { cameraKey } from '../../../lib/camera-utils.ts';
  import { clearWidgetCameraObserver, reportWidgetCameraStatus } from '../../../../notifications.ts';
  import type { WebcamItem } from '../../../data/use-cameras.svelte.ts';
  import { swipeDirection } from '../../../lib/camera-utils';
  import { cameraActionBridge, cameraControls, invokeCameraAction } from '../../../actions';

  const api = useWidget();
  const i18n = useI18n();
  const store = useCameras(api);
  const controls = cameraControls(api);
  const actionBridge = cameraActionBridge(api);

  let viewerOpen = $state(false);
  let picEl = $state<HTMLElement | null>(null);
  let fps = $state<number | null>(null);
  const streamObserver = Symbol('camera-widget-stream');
  let observedCameraKey: string | null = null;

  // The card's controls depend on the selected camera and the active extension tab.
  $effect(() => { void store.active; void store.enabled.length; void store.activeTab; api.actions.invalidate(); });

  // Camera selection and extension tabs can replace the player without a recovery
  // event; release that renderer's observation when its stream disappears.
  $effect(() => {
    const key = store.active ? `${api.printer.id}:${cameraKey(store.active)}` : null;
    if (observedCameraKey && (key !== observedCameraKey || store.activeTab !== 'live')) {
      clearWidgetCameraObserver(streamObserver);
      observedCameraKey = null;
    }
  });

  /** Forwards only the selected built-in stream to the printer-scoped notifier. */
  function onAvailabilityChange(camera: WebcamItem, status: 'available' | 'unavailable' | 'unknown'): void {
    const key = `${api.printer.id}:${cameraKey(camera)}`;
    if (status === 'unknown') {
      if (observedCameraKey === key) {
        clearWidgetCameraObserver(streamObserver);
        observedCameraKey = null;
      }
      return;
    }
    if (store.activeTab !== 'live' || !store.active || cameraKey(store.active) !== cameraKey(camera)) return;
    observedCameraKey = key;
    reportWidgetCameraStatus(api, api.printer.id, camera, streamObserver, status);
  }

  onDestroy(() => clearWidgetCameraObserver(streamObserver));

  let multi = $derived(store.enabled.length > 1);
  let index = $derived(store.enabled.findIndex((c) => c.name === store.active?.name));

  // камеру удалили/отключили, пока открыто окно — закрываем его
  $effect(() => {
    if (!store.active) viewerOpen = false;
  });

  // Switching away from the live view releases its stream and closes the enlarged viewer.
  $effect(() => {
    if (store.activeTab !== 'live') {
      viewerOpen = false;
      fps = null;
    }
  });

  function closeViewer(): void {
    viewerOpen = false;
    picEl?.focus();
  }

  // ---------------- свайп (touch / pen) ----------------
  let gesture: { x: number; y: number; t: number } | null = null;
  let swiped = false;

  function onPointerDown(e: PointerEvent): void {
    swiped = false;
    gesture = e.pointerType === 'mouse' || !multi ? null : { x: e.clientX, y: e.clientY, t: performance.now() };
  }

  function onPointerUp(e: PointerEvent): void {
    const g = gesture;
    gesture = null;
    if (!g) return;
    const dir = swipeDirection(e.clientX - g.x, e.clientY - g.y, performance.now() - g.t, isRtl());
    if (!dir) return;
    swiped = true;
    void invokeCameraAction(api, e.currentTarget as Element, dir === 'next' ? 'camera-next' : 'camera-prev', () => store.step(dir === 'next' ? 1 : -1));
  }

  function onPicClick(e: MouseEvent): void {
    if (swiped) {
      swiped = false;
      return;
    }
    void invokeCameraAction(api, e.currentTarget as Element, 'camera-open-viewer', () => { viewerOpen = true; });
  }

  function onPicKey(e: KeyboardEvent): void {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    void invokeCameraAction(api, e.currentTarget as Element, 'camera-open-viewer', () => { viewerOpen = true; });
  }

  // What a contribution needs to draw the stream instead of ours (params are strings by contract).
  // The URLs are passed as stored: they may be relative to the printer, resolve them against api.printer.url.
  let streamParams = $derived<MpuParams>(
    store.active
      ? {
          uid: store.active.uid,
          name: store.active.name,
          service: store.active.service,
          streamUrl: store.active.stream_url,
          snapshotUrl: store.active.snapshot_url,
          rotation: String(store.active.rotation),
          flipHorizontal: String(store.active.flip_horizontal),
          flipVertical: String(store.active.flip_vertical),
          targetFps: String(store.active.target_fps),
        }
      : {},
  );
</script>

<!-- widget-camera (replacement): the whole widget body; the viewer and the dialogs below belong to the original and stay outside. The header (CameraHeader) is a separate element, replace it with header-camera too -->
<ExtensionPoint point="widget-camera">
  {#snippet original()}
    {#if store.activeTab === 'live'}
    <div class="cam-widget">
      {#if !store.active}
        <div class="no-cam">
          <p>{i18n.t('widgets.camera.noCameras')}</p>
          <button class="btn" use:controls.button={{ id: 'camera-open-add', run: () => store.openAdd() }}>
            {i18n.t('widgets.camera.add')}
          </button>
        </div>
      {:else}
        <div class="stage">
          {#if multi}
            <button
              class="nav"
              title={i18n.t('widgets.camera.prevCamera')}
              aria-label={i18n.t('widgets.camera.prevCamera')}
              use:controls.button={{ id: 'camera-prev', enabled: () => store.enabled.length > 1, run: () => store.step(-1) }}
            >
              <span class="nav-icon"><Icon name="chevron-left" size={18} /></span>
            </button>
          {/if}

          <div
            class="pic"
            role="button"
            tabindex="0"
            aria-label={i18n.t('widgets.camera.expand')}
            title={i18n.t('widgets.camera.expand')}
            bind:this={picEl}
            onclick={onPicClick}
            onkeydown={onPicKey}
            onpointerdown={onPointerDown}
            onpointerup={onPointerUp}
            onpointercancel={() => (gesture = null)}
          >
            <!-- camera-stream (alternative): the stream (and the iframe click overlay); the nav buttons, caption and the click-to-expand stay. Right-click / long press opens the chooser -->
            <ExtensionPoint point="camera-stream" params={streamParams}>
              {#snippet original()}
                <!-- the guard only re-narrows `store.active` for TypeScript: it is lost inside a snippet -->
                {#if store.active}
                  {#key cameraKey(store.active)}
                    <CameraStream camera={store.active} paused={viewerOpen} bind:fps {onAvailabilityChange} />
                  {/key}
                  {#if store.active.service === 'iframe'}
                    <!-- иначе клик по iframe не доходит до виджета -->
                    <div class="hit"></div>
                  {/if}
                {/if}
              {/snippet}
            </ExtensionPoint>
          </div>

          {#if multi}
            <button
              class="nav"
              title={i18n.t('widgets.camera.nextCamera')}
              aria-label={i18n.t('widgets.camera.nextCamera')}
              use:controls.button={{ id: 'camera-next', enabled: () => store.enabled.length > 1, run: () => store.step(1) }}
            >
              <span class="nav-icon"><Icon name="chevron-right" size={18} /></span>
            </button>
          {/if}
        </div>

        <div class="caption">
          <bdi class="cap-name" title={store.active.name}>{store.active.name}</bdi>
          {#if fps != null}
            <span class="cap-fps">{Math.round(fps)} {i18n.t('widgets.camera.fpsUnit')}</span>
          {/if}
          {#if multi}
            <span class="cap-idx">{index + 1} / {store.enabled.length}</span>
          {/if}
        </div>
      {/if}
    </div>
    {:else}
      <div class="extension-tab">
        <ExtensionPoint point="camera-tabs" only={store.activeTab} />
      </div>
    {/if}
  {/snippet}
</ExtensionPoint>

<CameraViewer
  open={viewerOpen}
  cameras={store.enabled}
  activeName={store.active?.name ?? null}
  onSelect={(name) => store.setActive(name)}
  onClose={closeViewer}
/>

<CameraDialog dialogState={store.dialog} onSave={store.saveCamera} onClose={store.closeDialog} />

<ConfirmDialog
  open={store.toDelete !== null}
  title={i18n.t('widgets.camera.delete')}
  message={i18n.t('widgets.camera.confirmDelete', { name: store.toDelete?.name ?? '' })}
  confirmLabel={i18n.t('widgets.camera.delete')}
  danger={true}
  {actionBridge}
  closeOnConfirm={false}
  onConfirm={(context, signal) => {
    if (store.toDelete) return store.deleteCamera(store.toDelete, context?.printerId ?? undefined, signal ?? undefined);
  }}
  onClose={store.closeDelete}
/>

<style>
  :global(mpu-widgets-camera) {
    display: block;
    height: 100%;
  }

  .cam-widget {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  /* The extension fills the same card body even when no Moonraker webcam is configured. */
  .extension-tab {
    height: 100%;
    min-height: 0;
    min-width: 0;
    overflow: auto;
  }

  /* The mount wrapper needs a definite height for a tab's empty state to fill the card. */
  .extension-tab :global(.mpu-ext-item) {
    height: 100%;
    min-height: 0;
  }

  .stage {
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: stretch;
    gap: var(--space-xs);
  }

  .pic {
    position: relative;
    flex: 1;
    min-width: 0;
    cursor: pointer;
    /* вертикальный скролл дашборда не перехватываем, горизонтальный жест — наш */
    touch-action: pan-y;
    user-select: none;
    border-radius: var(--radius-sm);
  }

  .pic :global(img) {
    -webkit-user-drag: none;
  }

  .pic:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .hit {
    position: absolute;
    inset: 0;
  }

  .nav {
    flex: 0 0 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
  }

  .nav:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }

  /* на сенсорных экранах листаем свайпом */
  @media (pointer: coarse) {
    .nav {
      display: none;
    }
  }

  /* prev стоит на inline-start, поэтому в RTL стрелки зеркалим */
  :global([dir='rtl']) .nav-icon {
    display: flex;
    transform: scaleX(-1);
  }

  .caption {
    flex-shrink: 0;
    display: flex;
    align-items: baseline;
    gap: var(--space-sm);
    min-width: 0;
    padding-inline: var(--space-xs);
    font-size: var(--font-size-sm);
    color: var(--text-secondary);
  }

  .cap-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
  }

  .cap-fps,
  .cap-idx {
    flex-shrink: 0;
    font-family: monospace;
    font-size: var(--font-size-xs);
    color: var(--text-muted);
  }

  .cap-idx {
    margin-inline-start: auto;
  }

  .no-cam {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-sm);
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }

  .btn {
    padding: var(--space-xs) var(--space-md);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-primary);
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .btn:hover {
    background: var(--bg-surface-hover);
  }
</style>
