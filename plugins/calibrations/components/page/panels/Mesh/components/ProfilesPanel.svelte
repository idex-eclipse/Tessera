<script lang="ts">
  import { usePluginApi } from '../../../../../../../plugin-sdk/src/svelte/index';

  import Icon from '../../../../../../shared/icons/Icon.svelte';
  import ConfirmDialog from '../../../../../../shared/confirm-dialog.svelte';
  import '../../../../../../shared/responsive/card-table.css';

  import { gcode, runGcode } from '../../../../../lib/commands';
  import { calibrationControls } from '../../../../../actions.ts';
  import type { BedMeshStore } from '../../../../../data/use-bed-mesh.svelte.ts';

  let { store }: { store: BedMeshStore } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const controls = calibrationControls(api);
  const clickAction = controls.click;
  let rootEl = $state<HTMLElement | null>(null);

  let busy = $state(''); // 'load:<name>' | 'delete:<name>'
  let deleteTarget = $state<string | null>(null);

  async function exec(action: string, script: string, printerId: string): Promise<boolean> {
    if (busy) return false;
    busy = action;
    try {
      await runGcode(api.moonrakerFor(printerId), script);
      return true;
    } catch (e) {
      console.error('[bed-mesh] gcode failed:', script, e);
      return false;
    } finally {
      busy = '';
    }
  }

  async function loadProfile(name: string, printerId: string): Promise<void> {
    if (await exec(`load:${name}`, gcode.bedMeshProfileLoad(name), printerId) && api.printer.id === printerId) {
      await store.refresh();
    }
  }

  async function confirmDelete(printerId: string): Promise<void> {
    if (!deleteTarget) return;
    const name = deleteTarget;
    deleteTarget = null;
    if (await exec(`delete:${name}`, gcode.bedMeshProfileDelete(name), printerId) && api.printer.id === printerId) {
      await store.refresh();
    }
  }
  // Dialog callbacks use the table's host view, even though the shared dialog owns its buttons.
  const bindConfirm = (element: HTMLElement) => controls.bind(element, {
    id: 'confirm-delete-profile', target: 'printer', titleKey: 'bedMesh.profiles.delete',
    enabled: () => deleteTarget !== null && busy === '',
    run: ctx => confirmDelete(ctx.printerId!),
  });
  const bindClose = (element: HTMLElement) => controls.bind(element, {
    id: 'close-delete-profile', run: () => { deleteTarget = null; },
  });
  function invoke(id: string): void { if (rootEl) void api.actions.view(rootEl).invoke(id); }
</script>

{#if store.profileNames.length === 0}
  <p class="empty">{i18n.t('bedMesh.profiles.empty')}</p>
{:else}
  <table class="profiles-table card-table" bind:this={rootEl} use:bindConfirm use:bindClose>
    <thead>
      <tr>
        <th>{i18n.t('bedMesh.profiles.name')}</th>
        <th class="col-num">{i18n.t('bedMesh.profiles.points')}</th>
        <th>{i18n.t('bedMesh.profiles.algo')}</th>
        <th class="col-actions">{i18n.t('bedMesh.profiles.actions')}</th>
      </tr>
    </thead>

    <tbody>
      {#each store.profileNames as name (name)}
        {@const p = store.mesh.profiles[name]}
        {@const active = name === store.mesh.profileName}
        <tr class:active>
          <td data-label={i18n.t('bedMesh.profiles.name')}>
            <span class="cell-name">
              <span class="name">{name}</span>
              {#if active}
                <span
                  class="active-dot"
                  title={i18n.t('bedMesh.profiles.active')}
                ></span>
              {/if}
            </span>
          </td>
          <td class="col-num" data-label={i18n.t('bedMesh.profiles.points')}>
            {p ? `${p.points[0]?.length ?? 0}×${p.points.length}` : '—'}
          </td>
          <td class="col-algo" data-label={i18n.t('bedMesh.profiles.algo')}>{p?.meshParams.algo ?? '—'}</td>
          <td class="col-actions" data-label={i18n.t('bedMesh.profiles.actions')}>
            <button
              class="row-btn"
              disabled={busy !== '' || active || !store.tools.profile}
              use:clickAction={{ id: 'load-mesh-profile', target: 'printer', titleKey: 'bedMesh.profiles.load',
                params: () => ({ name }), enabled: () => busy === '' && !active && store.tools.profile,
                run: ctx => loadProfile(name, ctx.printerId!) }}
              title={i18n.t('bedMesh.profiles.load')}
            >
              <Icon name="download" size={14} />
            </button>
            <button
              class="row-btn danger"
              disabled={busy !== '' || !store.tools.profile}
              use:clickAction={{ id: 'open-delete-profile', titleKey: 'bedMesh.profiles.delete',
                params: () => ({ name }), enabled: () => busy === '' && store.tools.profile,
                run: () => { deleteTarget = name; } }}
              title={i18n.t('bedMesh.profiles.delete')}
            >
              <Icon name="delete" size={14} />
            </button>
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}

<ConfirmDialog
  open={deleteTarget !== null}
  title={i18n.t('bedMesh.profiles.delete')}
  message={i18n.t('bedMesh.profiles.deleteConfirm', { name: deleteTarget ?? '' })}
  confirmLabel={i18n.t('bedMesh.profiles.delete')}
  danger={true}
  onConfirm={() => invoke('confirm-delete-profile')}
  onClose={() => invoke('close-delete-profile')}
/>

<style>
  .empty {
    color: var(--text-muted);
    text-align: center;
    padding: var(--space-md);
    font-size: var(--font-size-sm);
  }

  .profiles-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--font-size-sm);
  }

  .profiles-table th {
    text-align: start;
    color: var(--text-muted);
    font-weight: 500;
    padding: var(--space-xs) var(--space-sm);
    border-bottom: 1px solid var(--border-color);
    white-space: nowrap;
  }

  .profiles-table td {
    padding: var(--space-xs) var(--space-sm);
    border-bottom: 1px solid var(--border-color);
    color: var(--text-primary);
  }

  .profiles-table tbody tr:last-child td {
    border-bottom: none;
  }

  .profiles-table tr.active td {
    background: var(--bg-surface-active);
  }

  .cell-name {
    display: inline-flex;
    align-items: center;
    gap: var(--space-xs);
    max-width: 100%;
  }

  .name {
    font-family: monospace;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .active-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--success);
    flex-shrink: 0;
  }

  .col-num {
    font-family: monospace;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .col-algo {
    color: var(--text-secondary);
  }

  .col-actions {
    text-align: end;
    white-space: nowrap;
  }

  .row-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    transition: background var(--transition-fast), color var(--transition-fast);
  }

  /* узкий контейнер: зона нажатия кнопок строки ≥ 40px */
  @container (max-width: 520px) {
    .row-btn { width: 40px; height: 40px; }
  }

  .row-btn:hover:not(:disabled) {
    background: var(--bg-surface-hover-no-override);
    color: var(--text-primary);
  }

  .row-btn.danger:hover:not(:disabled) {
    color: var(--danger);
  }

  .row-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
</style>
