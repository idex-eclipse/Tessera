<script lang="ts">
  import { useI18n } from '../../plugin-sdk/src/svelte/index';
  import type { ActionContext } from '../../plugin-sdk/src/types';
  import { runUiAction, type UiActionBridge } from './action-controls';

  let {
    open,
    title,
    message,
    confirmLabel,
    cancelLabel,
    danger = false,
    closeOnConfirm = true,
    onConfirm,
    onClose,
    actionBridge,
  }: {
    open: boolean;
    title: string;
    message: string;
    confirmLabel: string;
    /** Lets callers localize the shared dialog's dismissal action. */
    cancelLabel?: string;
    danger?: boolean;
    /** Let a caller keep the dialog open until its own asynchronous operation succeeds. */
    closeOnConfirm?: boolean;
    onConfirm: (context?: ActionContext | null, signal?: AbortSignal | null) => unknown;
    onClose: () => void;
    /** Optional owner route for confirmation and dismissal. */
    actionBridge?: UiActionBridge;
  } = $props();

  // Plugin dialogs share the host's current locale, while callers may choose a contextual label.
  const i18n = useI18n();

  /** Confirm through the owner before the dialog disappears; printer work can continue after unmount. */
  function confirm(element: Element): void {
    if (!actionBridge) { void onConfirm(); if (closeOnConfirm) onClose(); return; }
    runUiAction(actionBridge, element, 'dialog-confirm', (context, signal) => {
      // Capture and start the selected operation before clearing the caller's dialog state.
      const work = onConfirm(context, signal);
      if (closeOnConfirm) onClose();
      return Promise.resolve(work).then(() => {});
    }, {}, 'printer');
  }

  /** Backdrop and cancel share the same owner command. */
  function close(element: Element): void {
    runUiAction(actionBridge, element, 'dialog-cancel', onClose);
  }
</script>

{#if open}
  <div class="dialog-backdrop" onclick={(event) => close(event.currentTarget)} role="presentation"></div>
  <div class="dialog" role="alertdialog" aria-modal="true">
    <div class="dialog-header"><h3>{title}</h3></div>
    <div class="dialog-body"><p class="dialog-message">{message}</p></div>
    <div class="dialog-footer">
      <button class="btn btn-secondary" onclick={(event) => close(event.currentTarget)}>{cancelLabel ?? i18n.t('common.cancel')}</button>
      <button class="btn" class:danger onclick={(event) => confirm(event.currentTarget)}>{confirmLabel}</button>
    </div>
  </div>
{/if}

<style>
  .dialog-backdrop { position: fixed; inset: 0; background: var(--bg-overlay); z-index: 300; }
  .dialog { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 90%; max-width: 420px; background: var(--bg-surface); border-radius: var(--radius-lg); box-shadow: var(--shadow-lg); z-index: 301; overflow: hidden; }
  .dialog-header { padding: var(--space-md) var(--space-lg); border-bottom: 1px solid var(--border-color); }
  .dialog-header h3 { font-size: var(--font-size-lg); font-weight: 600; }
  .dialog-body { padding: var(--space-lg); }
  .dialog-message { color: var(--text-secondary); line-height: 1.5; }
  .dialog-footer { display: flex; justify-content: flex-end; gap: var(--space-sm); padding: var(--space-md) var(--space-lg); border-top: 1px solid var(--border-color); }
  .btn { padding: var(--space-sm) var(--space-lg); border: none; border-radius: var(--radius-md); font-size: var(--font-size-md); cursor: pointer; }
  .btn-secondary { background: var(--bg-surface-hover); color: var(--text-primary); }
  .btn.danger { background: var(--danger); color: #fff; }
</style>
