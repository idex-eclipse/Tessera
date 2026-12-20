<script lang="ts">
  import { ExtensionPoint, usePluginApi } from '../../../../../plugin-sdk/src/svelte/index';

  import Icon from '../../../../shared/icons/Icon.svelte';
  import { runUiAction } from '../../../../shared/action-controls';
  import { systemActionBridge } from '../../../actions';
  import Panel from './Panel.svelte';
  import StoragePanel from './StoragePanel.svelte';
  import UpdatesPanel from './UpdatesPanel.svelte';

  const api = usePluginApi();
  const i18n = api.i18n;
  const actionBridge = systemActionBridge(api);

  let dbBusy = $state('');
  let dbNotice = $state<{ kind: 'ok' | 'fail'; text: string } | null>(null);

  async function dbAction(printerId: string | null, action: 'compact' | 'backup', signal?: AbortSignal | null): Promise<void> {
    if (dbBusy || !printerId || signal?.aborted) return;
    dbBusy = action;
    dbNotice = null;
    try {
      await api.moonrakerFor(printerId).request(`server.database.${action}`);
      dbNotice = { kind: 'ok', text: i18n.t('system.database.ok') };
    } catch (e) {
      console.error('[system] database action failed:', action, e);
      dbNotice = { kind: 'fail', text: i18n.t('system.database.fail') };
    } finally {
      dbBusy = '';
    }
  }
</script>

<div class="page">
  <div class="col">
    <ExtensionPoint point="panel-storage">
      {#snippet original()}
        <Panel title={i18n.t('system.storage.title')}>
          <StoragePanel />
        </Panel>
      {/snippet}
    </ExtensionPoint>

    <ExtensionPoint point="panel-database">
      {#snippet original()}
        <Panel title={i18n.t('system.database.title')} row>
          <button class="btn" disabled={dbBusy !== ''} onclick={(event) => runUiAction(actionBridge, event.currentTarget, 'compact-database', (ctx, signal) => dbAction(ctx?.printerId ?? null, 'compact', signal), {}, 'printer')}>
            <Icon name="refresh" size={14} />
            {i18n.t('system.database.compact')}
          </button>
          <button class="btn" disabled={dbBusy !== ''} onclick={(event) => runUiAction(actionBridge, event.currentTarget, 'backup-database', (ctx, signal) => dbAction(ctx?.printerId ?? null, 'backup', signal), {}, 'printer')}>
            <Icon name="download" size={14} />
            {i18n.t('system.database.backup')}
          </button>

          {#if dbNotice}
            <span class="db-notice" class:fail={dbNotice.kind === 'fail'}>
              {dbNotice.text}
            </span>
          {/if}
        </Panel>
      {/snippet}
    </ExtensionPoint>
  </div>

  <div class="col">
    <ExtensionPoint point="panel-updates">
      {#snippet original()}
        <UpdatesPanel />
      {/snippet}
    </ExtensionPoint>

    <ExtensionPoint point="panels-maintenance" />
  </div>
</div>

<style>
  .page {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
    gap: var(--space-md);
    align-items: start;
  }

  .col {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    min-width: 0;
  }

  .btn {
    display: flex;
    align-items: center;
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

  .db-notice {
    font-size: var(--font-size-sm);
    color: var(--success);
  }

  .db-notice.fail {
    color: var(--danger);
  }
</style>
