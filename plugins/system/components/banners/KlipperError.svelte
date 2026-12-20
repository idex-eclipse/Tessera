<script lang="ts">
  import { ExtensionPoint, usePluginApi } from '../../../../plugin-sdk/src/svelte/index';

  import Icon from '../../../shared/icons/Icon.svelte';
  import KlipperErrorHelp from '../../../shared/klipper-errors/KlipperErrorHelp.svelte';
  import { useKlippyState } from '../../../shared/klippy-state/use-klippy-state.svelte.ts';

  import { useSystem } from '../../data/use-system.svelte.ts';
  import { isKlipperBannerVisible, klipperBannerTitleKey } from '../../lib/klipper-banner-state.ts';
  import { systemActionBridge } from '../../actions';
  import { runUiAction } from '../../../shared/action-controls';
  import { runSystemForPrinter } from '../../data/use-system.svelte.ts';

  const api = usePluginApi();
  const i18n = api.i18n;
  const store = useSystem(api);
  const klippy = useKlippyState(api); // единственный источник состояния
  const actionBridge = systemActionBridge(api);

  /** Run a visible banner gesture in its originating printer context. */
  function act(element: Element, id: string, run: (printerId: string, signal: AbortSignal | null) => void | Promise<unknown>): void {
    runUiAction(actionBridge, element, id, (ctx, signal) => ctx?.printerId ? run(ctx.printerId, signal) : undefined, {}, 'printer');
  }

  // видимость — решение плагина (M): только когда Klipper не ready
  let visible = $derived(isKlipperBannerVisible(klippy.state));

  let title = $derived(i18n.t(klipperBannerTitleKey(klippy.state)));
  // ------------------------------------------------------------------
  // Pending-фидбек кнопок рестарта (поведение как во Fluidd):
  // - Klipper restart  → обе кнопки неактивны до state === 'startup';
  // - Firmware restart → неактивна только она до state === 'startup'.
  // Страховка: авто-снятие через 30s, если startup так и не пришёл.
  // ------------------------------------------------------------------

  let pending = $state<'klipper' | 'firmware' | null>(null);
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;

  function armPending(kind: 'klipper' | 'firmware'): void {
    pending = kind;
    if (pendingTimer) clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      pending = null;
      pendingTimer = null;
    }, 30_000);
  }

  // отпускаем кнопки, когда Klipper начал стартовать (или уже ready)
  $effect(() => {
    const st = klippy.state;
    if (pending && (st === 'startup' || st === 'ready')) {
      pending = null;
      if (pendingTimer) clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  });

  let klipperDisabled = $derived(pending === 'klipper' || store.busy !== '');
  let firmwareDisabled = $derived(pending !== null || store.busy !== '');

  // ------------------------------------------------------------------
  // Логи: выделенные GET-эндпоинты Moonraker,
  // /server/files/download для логов НЕ работает
  // ------------------------------------------------------------------

  async function downloadLog(printerId: string, kind: 'klippy' | 'moonraker', signal?: AbortSignal | null): Promise<void> {
    if (signal?.aborted) return;
    const h = api.moonrakerFor(printerId);
    const headers: Record<string, string> = {};
    const tok = (h as { authToken?: string }).authToken;
    if (tok) headers.Authorization = `Bearer ${tok}`;

    const url =
      kind === 'klippy'
        ? `${h.httpBaseUrl}/server/files/klippy.log`
        : `${h.httpBaseUrl}/server/files/moonraker.log`;

    try {
      const res = await fetch(url, { headers, signal: signal ?? undefined });
      if (!res.ok) {
        console.error('[system] log download failed:', res.status);
        return;
      }

      const blob = await res.blob();
      if (signal?.aborted) return;
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = kind === 'klippy' ? 'klippy.log' : 'moonraker.log';
      a.click();
      URL.revokeObjectURL(objUrl);
    } catch (e) {
      console.error('[system] log download failed:', e);
    }
  }
</script>

{#if visible}
  <!-- the whole body is replaceable; the plugin still decides when it is shown -->
  <ExtensionPoint point="banner-klipper-error">
    {#snippet original()}
      <div class="klipper-banner">
        <div class="kb-actions">
          <button
            class="btn warn"
            disabled={klipperDisabled}
            onclick={(event) => act(event.currentTarget, 'restart-klipper', async (printerId) => {
              if (pending !== null || store.busy !== '') return;
              armPending('klipper');
              await runSystemForPrinter(api, printerId, system => system.serviceAction('klipper', 'restart'));
            })}
          >
            {#if pending === 'klipper'}
              <span class="spinner" aria-hidden="true"></span>
            {:else}
              <Icon name="refresh" size={14} />
            {/if}
            {i18n.t('system.klipperBanner.restartKlipper')}
          </button>

          <button
            class="btn warn"
            disabled={firmwareDisabled}
            onclick={(event) => act(event.currentTarget, 'firmware-restart', async (printerId) => {
              if (pending !== null || store.busy !== '') return;
              armPending('firmware');
              await runSystemForPrinter(api, printerId, system => system.firmwareRestart());
            })}
          >
            {#if pending === 'firmware'}
              <span class="spinner" aria-hidden="true"></span>
            {:else}
              <Icon name="refresh" size={14} />
            {/if}
            {i18n.t('system.klipperBanner.firmwareRestart')}
          </button>

          <button class="btn" onclick={(event) => act(event.currentTarget, 'download-klippy-log', (printerId, signal) => downloadLog(printerId, 'klippy', signal))}>
            <Icon name="download" size={14} />
            {i18n.t('system.klipperBanner.downloadKlippyLog')}
          </button>

          <button class="btn" onclick={(event) => act(event.currentTarget, 'download-moonraker-log', (printerId, signal) => downloadLog(printerId, 'moonraker', signal))}>
            <Icon name="download" size={14} />
            {i18n.t('system.klipperBanner.downloadMoonrakerLog')}
          </button>
        </div>

        <div class="kb-message">
          <div class="kb-title">
            <Icon name="warning" size={16} />
            <span>{title}</span>
            <KlipperErrorHelp message={klippy.stateMessage} {actionBridge} />
          </div>

          {#if klippy.stateMessage}
            <pre class="kb-text">{klippy.stateMessage}</pre>
          {/if}
        </div>
      </div>
    {/snippet}
  </ExtensionPoint>
{/if}

<style>
  .klipper-banner {
    display: grid;
    grid-template-columns: minmax(220px, 280px) 1fr;
    gap: var(--space-md);
    padding: var(--space-md);
    margin-bottom: var(--space-md);
    align-items: stretch;
    background: color-mix(in srgb, var(--danger) 8%, var(--bg-surface));
    border: 1px solid color-mix(in srgb, var(--danger) 55%, transparent);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-sm);
  }

  @media (max-width: 760px) {
    .klipper-banner {
      grid-template-columns: 1fr;
    }
  }

  .kb-actions {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  .kb-actions .btn {
    flex: 1 1 0;
    align-items: center;
  }

  .btn {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-xs);
    padding: var(--space-xs) var(--space-md);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: var(--bg-surface-hover);
    color: var(--text-primary);
    font-size: var(--font-size-sm);
    cursor: pointer;
    transition: background var(--transition-fast);
  }

  .btn:hover:not(:disabled) {
    background: var(--bg-surface-active);
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .btn.warn {
    border-color: color-mix(in srgb, var(--warning) 60%, transparent);
    color: var(--warning);
    font-weight: 600;
  }

  .kb-message {
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: flex-start; /* колонка сообщений прижата к верху */
    gap: var(--space-xs);
  }

  .kb-title {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    color: var(--danger);
    font-size: var(--font-size-md);
    font-weight: 600;
  }

  .kb-text {
    margin: 0;
    padding: var(--space-sm) var(--space-md);
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    color: var(--danger);
    font-family: monospace;
    font-size: var(--font-size-sm);
    line-height: 1.5;
    word-break: break-word;
    max-height: 220px;
    overflow-y: auto;
    flex: 1 1 auto;  /* высота бокса = высота текста, не растягивается на колонку */
    display: block;  /* явно НЕ flex/grid — никакого вертикального центрирования */
  }

  .spinner {
    width: 12px;
    height: 12px;
    border: 2px solid var(--border-color);
    border-top-color: currentColor;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
    flex-shrink: 0;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
