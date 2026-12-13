<script lang="ts">
  import { usePluginApi } from '../../../../../../../plugin-sdk/src/svelte/index';
  import { calibrationControls } from '../../../../../actions.ts';

  let {
    open,
    existing = [],
    defaultName = '',
    busy = false,
    onSave,
    onClose,
  }: {
    open: boolean;
    existing?: string[];
    defaultName?: string;
    busy?: boolean;
    onSave: (name: string, printerId: string) => void | Promise<void>;
    onClose: () => void;
  } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const controls = calibrationControls(api);
  const clickAction = controls.click;
  const inputAction = controls.input;

  let name = $state('');
  let error = $state('');

  $effect(() => {
    if (open) {
      name = defaultName;
      error = '';
    }
  });

  let exists = $derived(existing.includes(name.trim()));

  function submit(printerId: string): void | Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) {
      error = i18n.t('bedMesh.save.required');
      return;
    }
    return onSave(trimmed, printerId);
  }
</script>

{#if open}
  <div class="dialog-backdrop" use:clickAction={{ id: 'close-save-profile', run: onClose }} role="presentation"></div>

  <div class="dialog" role="alertdialog" aria-modal="true">
    <div class="dialog-header">
      <h3>{i18n.t('bedMesh.save.title')}</h3>
    </div>

    <div class="dialog-body">
      <label class="field">
        <span class="field-label">{i18n.t('bedMesh.save.name')}</span>
        <input
          class="field-input"
          type="text"
          value={name}
          use:inputAction={{ id: 'edit-mesh-profile-name',
            eventParams: event => ({ name: (event.currentTarget as HTMLInputElement).value }),
            run: ctx => { name = (ctx.params.name ?? ''); error = ''; } }}
          disabled={busy}
          onkeydown={(e) => { if (e.key === 'Enter' && !e.isComposing) void api.actions.view(e.currentTarget).invoke('save-profile'); }}
        />
      </label>

      {#if error}
        <p class="error">{error}</p>
      {/if}
      {#if exists}
        <p class="warn">{i18n.t('bedMesh.save.exists')}</p>
      {/if}
    </div>

    <div class="dialog-footer">
      <button class="btn btn-secondary" use:clickAction={{ id: 'close-save-profile-button', run: onClose }} disabled={busy}>
        {i18n.t('bedMesh.save.cancel')}
      </button>
      <button class="btn" use:clickAction={{ id: 'save-profile', target: 'printer', titleKey: 'bedMesh.save.save',
        enabled: () => !busy, run: ctx => submit(ctx.printerId!) }} disabled={busy}>
        {i18n.t('bedMesh.save.save')}
      </button>
    </div>
  </div>
{/if}

<style>
  .dialog-backdrop {
    position: fixed;
    inset: 0;
    background: var(--bg-overlay);
    z-index: 300;
  }

  .dialog {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 90%;
    max-width: 420px;
    max-height: 90vh;
    max-height: 90dvh;
    container-type: inline-size;
    background: var(--bg-surface);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
    z-index: 301;
    overflow: hidden;
  }

  .dialog-header {
    padding: var(--space-md) var(--space-lg);
    border-bottom: 1px solid var(--border-color);
  }

  .dialog-header h3 {
    font-size: var(--font-size-lg);
    font-weight: 600;
  }

  .dialog-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-lg);
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  .field-label {
    font-size: var(--font-size-sm);
    color: var(--text-secondary);
  }

  .field-input {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background: var(--bg-surface-hover);
    color: var(--text-primary);
    font-size: var(--font-size-md);
    outline: none;
    transition: border-color var(--transition-fast);
  }

  .field-input:focus {
    border-color: var(--accent);
  }

  .error {
    color: var(--danger);
    font-size: var(--font-size-sm);
  }

  .warn {
    color: var(--warning);
    font-size: var(--font-size-sm);
  }

  .dialog-footer {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-sm);
    padding: var(--space-md) var(--space-lg);
    border-top: 1px solid var(--border-color);
  }

  .btn {
    padding: var(--space-sm) var(--space-lg);
    border: none;
    border-radius: var(--radius-md);
    font-size: var(--font-size-md);
    cursor: pointer;
    background: var(--accent);
    color: #fff;
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .btn-secondary {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }
</style>
