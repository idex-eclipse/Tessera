<script lang="ts">
  import { usePluginApi } from '../../../plugin-sdk/src/svelte/index';
  import { runUiAction, type UiActionBridge } from '../action-controls';

  import ContextMenu, { type ContextMenuItem } from '../context-menu.svelte';
  import Icon from '../icons/Icon.svelte';
  import PromptDialog from '../prompt-dialog.svelte';
  import { createFileOps } from './file-ops';

  import { COLUMNS, PAGE_DEFAULTS, WIDGET_DEFAULTS } from './columns';
  import {
    ensureColumnsLoaded, getCurrentPath, getSearch, getVisibleColumns,
    getSearchFocusTick, registerSearchField, requestRefresh, setNotice, setSearch, setVisibleColumns,
  } from './file-table-state.svelte';

  let {
    scope,
    mode,
    root = 'gcodes',
    showAdd = false,
    menuEnabled = true,
    printerId,
    onThreeMF = null,  // НОВОЕ
    actionBridge,
  }: {
    scope: string;
    mode: 'gcode' | 'simple'|'history';
    root?: string;
    showAdd?: boolean;
    menuEnabled?: boolean;
    printerId?: string;
    onThreeMF?: ((file: File, signal?: AbortSignal | null) => void | Promise<void>) | null;
    /** The owning plugin may route toolbar commands through its action registry. */
    actionBridge?: UiActionBridge;
  } = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const ops = createFileOps(api, printerId);

  let columnsOpen = $state(false);
  let addMenu = $state<{ x: number; y: number } | null>(null);
  let filesInput = $state<HTMLInputElement | null>(null);
  let folderInput = $state<HTMLInputElement | null>(null);
  let createFileOpen = $state(false);
  let createDirOpen = $state(false);
  let toolbarEl = $state<HTMLElement | null>(null);

  /** Keep native file picking while routing the resulting command through the owner. */
  function act(id: string, run: (signal: AbortSignal | null) => void | Promise<unknown>, params: Record<string, string> = {},
    target: 'printer' | 'view' = 'view'): void {
    runUiAction(actionBridge, toolbarEl, id, (_ctx, signal) => run(signal), params, target);
  }

  let search = $derived(getSearch(api, scope, printerId));

  /** Текст ошибки: отказ гарда → перевод reasonKey, иначе message. */
  function errText(e: unknown): string {
    const reasonKey = (e as { rejection?: { reasonKey?: string } } | null)?.rejection?.reasonKey;
    if (reasonKey) return i18n.t(reasonKey);
    return e instanceof Error ? e.message : String(e);
  }

  // Внешний запрос фокуса на поиск (hotkey Ctrl+F плагина вместо поиска браузера)
  let searchEl = $state<HTMLInputElement | null>(null);
  let lastFocusTick = getSearchFocusTick(api, scope, printerId);
  $effect(() => {
    const tick = getSearchFocusTick(api, scope, printerId);
    if (tick === lastFocusTick) return;
    lastFocusTick = tick;
    searchEl?.focus();
    searchEl?.select();
  });
  $effect(() => {
    if (!actionBridge || !searchEl) return;
    // The active printer can change without remounting this shared toolbar.
    return registerSearchField(api, scope, printerId ?? api.printer.id);
  });

  ensureColumnsLoaded(api, scope, printerId);
  $effect(() => {
    if (!printerId) void api.printer.id;
    ensureColumnsLoaded(api, scope, printerId);
  });

  const allKeys = COLUMNS.map((c) => c.key);
  let visibleKeys = $derived(
    getVisibleColumns(api, scope, allKeys, scope.startsWith('widget') ? WIDGET_DEFAULTS : PAGE_DEFAULTS, printerId),
  );

  function toggleColumn(key: string): void {
    const cur = visibleKeys;
    let next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
    if (!next.includes('name')) next = ['name', ...next];
    setVisibleColumns(api, scope, next, printerId);
  }

  const addItems = $derived.by<ContextMenuItem[]>(() => [
    { id: 'upload_files', label: i18n.t('ft.uploadFiles'), icon: 'upload' },
    { id: 'upload_folder', label: i18n.t('ft.uploadFolder'), icon: 'folder-up' },
    { id: 'create_file', label: i18n.t('ft.createFile'), icon: 'file-plus' },
    { id: 'create_folder', label: i18n.t('ft.createFolder'), icon: 'folder-plus' },
  ]);

  function openAddMenu(e: MouseEvent): void {
    e.stopPropagation();
    addMenu = { x: e.clientX, y: e.clientY };
  }

  function onAddSelect(id: string): void {
    if (id === 'upload_files') filesInput?.click();
    else if (id === 'upload_folder') folderInput?.click();
    else if (id === 'create_file') createFileOpen = true;
    else if (id === 'create_folder') createDirOpen = true;
  }

  async function onFilesPicked(e: Event, signal?: AbortSignal | null): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const list = input.files;
    input.value = '';
    if (!list || list.length === 0) return;
    // Keep every file in one selection on the printer selected when the action began.
    const selectedOps = createFileOps(api, printerId ?? api.printer.id);
    const dir = getCurrentPath(api, scope, printerId);
    try {
      for (const f of Array.from(list)) {
        if (signal?.aborted) return;
        // Parsing belongs to the same action as the file selection and upload batch.
        if (f.name.toLowerCase().endsWith('.3mf') && onThreeMF) {
          await onThreeMF(f, signal);
          continue;
        }
        await selectedOps.upload(root, dir, f);
      }
      if (!signal?.aborted) setNotice(api, scope, null, printerId);
    } catch (err) {
      if (!signal?.aborted) setNotice(api, scope, errText(err), printerId);
    }
  }

  async function onFolderPicked(e: Event, signal?: AbortSignal | null): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const list = input.files;
    input.value = '';
    if (!list || list.length === 0) return;
    // A tab switch while uploading a folder must not split it between printers.
    const selectedOps = createFileOps(api, printerId ?? api.printer.id);
    const base = getCurrentPath(api, scope, printerId);
    try {
      for (const f of Array.from(list)) {
        if (signal?.aborted) return;
        const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath ?? f.name;
        const relDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
        await selectedOps.upload(root, [base, relDir].filter(Boolean).join('/'), f);
      }
      if (!signal?.aborted) setNotice(api, scope, null, printerId);
    } catch (err) {
      if (!signal?.aborted) setNotice(api, scope, errText(err), printerId);
    }
  }

  async function handleCreateFile(name: string): Promise<void> {
    try {
      await ops.createFile(root, getCurrentPath(api, scope, printerId), name);
      setNotice(api, scope, null, printerId);
    } catch (e) { setNotice(api, scope, errText(e), printerId); }
  }

  async function handleCreateDir(name: string): Promise<void> {
    try {
      const base = getCurrentPath(api, scope, printerId);
      await ops.createDirectory(root, base ? `${base}/${name}` : name);
      setNotice(api, scope, null, printerId);
    } catch (e) { setNotice(api, scope, errText(e), printerId); }
  }
</script>

<svelte:window onclick={() => { if (columnsOpen) act('file-close-columns', () => { columnsOpen = false; }); }} />

<div class="ha-wrap" bind:this={toolbarEl} onclick={(e) => e.stopPropagation()}>
  <input
    class="ha-search"
    placeholder={i18n.t('ft.search')}
    dir="auto"
    bind:this={searchEl}
    value={search}
    oninput={(e) => { const value = e.currentTarget.value; act('file-search', () => setSearch(api, scope, value, printerId), { value }); }}
  />

  <button class="icon-btn" title={i18n.t('ft.refresh')} onclick={() => act('file-refresh', () => requestRefresh(api, scope, printerId))}>
    <Icon name="refresh" />
  </button>

  {#if showAdd && menuEnabled}
    <button class="icon-btn" title={i18n.t('common.add')} onclick={(e) => act('file-open-add', () => openAddMenu(e))}>
      <Icon name="plus" />
    </button>
  {/if}

  {#if mode !== 'simple'}
    <button class="icon-btn" title={i18n.t('ft.columns')} onclick={() => act('file-toggle-columns', () => { columnsOpen = !columnsOpen; })}>
      <Icon name="columns" />
    </button>

    {#if columnsOpen}
      <div class="dropdown">
        {#each COLUMNS as col (col.key)}
          <label class="dropdown-item">
            <input
              type="checkbox"
              disabled={col.always}
              checked={visibleKeys.includes(col.key)}
              onchange={() => act('file-toggle-column', () => toggleColumn(col.key), { column: col.key })}
            />
            {i18n.t(col.labelKey)}
          </label>
        {/each}
      </div>
    {/if}
  {/if}

  {#if addMenu}
    <ContextMenu x={addMenu.x} y={addMenu.y} items={addItems}
      onSelect={(id) => act(`file-choose-${id.replaceAll('_', '-')}`, () => onAddSelect(id))}
      onClose={() => act('file-close-add', () => { addMenu = null; })} />
  {/if}

  <input hidden type="file" multiple bind:this={filesInput} onchange={(e) => act('file-upload-files', (signal) => onFilesPicked(e, signal), {}, 'printer')} />
  <input hidden type="file" multiple webkitdirectory bind:this={folderInput} onchange={(e) => act('file-upload-folder', (signal) => onFolderPicked(e, signal), {}, 'printer')} />

  <PromptDialog open={createFileOpen} title={i18n.t('ft.createFile')} confirmLabel={i18n.t('common.add')}
    onSubmit={(name) => act('file-create-file', () => handleCreateFile(name), { name }, 'printer')}
    onClose={() => act('file-cancel-create-file', () => { createFileOpen = false; })} />
  <PromptDialog open={createDirOpen} title={i18n.t('ft.createFolder')} confirmLabel={i18n.t('common.add')}
    onSubmit={(name) => act('file-create-folder', () => handleCreateDir(name), { name }, 'printer')}
    onClose={() => act('file-cancel-create-folder', () => { createDirOpen = false; })} />
</div>

<style>
  .ha-wrap { position: relative; display: flex; align-items: center; gap: var(--space-xs); }
  .ha-search { width: 150px; padding: var(--space-xs) var(--space-sm); border: 1px solid var(--border-color); border-radius: var(--radius-sm); background: var(--bg-surface); color: var(--text-primary); font-size: var(--font-size-sm); }
  .ha-search:focus { outline: none; border-color: var(--border-focus); }
  .icon-btn { display: flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: none; border-radius: var(--radius-sm); background: transparent; color: var(--text-muted); cursor: pointer; flex-shrink: 0; }
  .icon-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .dropdown { position: absolute; inset-inline-end: 0; top: calc(100% + 4px); z-index: 60; min-width: 230px; max-height: 340px; overflow-y: auto; background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: var(--radius-md); box-shadow: var(--shadow-lg); padding: var(--space-xs); display: flex; flex-direction: column; }
  .dropdown-item { display: flex; align-items: center; gap: var(--space-sm); padding: var(--space-xs) var(--space-sm); border-radius: var(--radius-sm); cursor: pointer; font-size: var(--font-size-sm); color: var(--text-primary); }
  .dropdown-item:hover { background: var(--bg-surface-hover); }
</style>
