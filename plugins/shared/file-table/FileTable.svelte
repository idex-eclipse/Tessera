<script lang="ts">
  import type { Snippet } from 'svelte';

  import { ExtensionPoint, usePluginApi } from '../../../plugin-sdk/src/svelte/index';
  import type { MpuParams } from '../../../plugin-sdk/src/types';
  import { runUiAction, type UiActionBridge } from '../action-controls';

  import ConfirmDialog from '../confirm-dialog.svelte';
  import ContextMenu, { type ContextMenuItem } from '../context-menu.svelte';
  import Icon from '../icons/Icon.svelte';
  import Loader from '../loader/Loader.svelte';
  import PromptDialog from '../prompt-dialog.svelte';
  import TextEditorDialog from '../text-editor-dialog/text-editor-dialog.svelte';
  import type { EditorSnapshot } from '../text-editor-dialog/ConfigCodeMirror.svelte';
  import { loadMacroIndex, macroSectionEdit, type MacroDefinition } from '../text-editor-dialog/macro-index';
  import { EditorState } from '@codemirror/state';
  import { history as editorHistory, historyField } from '@codemirror/commands';
  import ImageViewerDialog from '../image-viewer-dialog/image-viewer-dialog.svelte';

  import { configBackupRef, createFileOps, type FileRef } from './file-ops';
  import { closeConfigEditorTab, saveConfigTabsForRestart, type ConfigEditorTab } from './config-editor-tabs';
  import { dispatchConfigRestart } from './config-restart-command';
  import { configRestartMonitor, newRestartAttemptId, type RestartAttempt } from './config-restart-monitor';
  import { restoreConfigAttempt } from './config-restart-recovery';
  import type { KlippyState } from '../klippy-state/use-klippy-state.svelte.ts';
  import { FILE_TABLE_POINT_IDS } from './extension-points';
  import { formatDate, formatSize } from '../format';

  import { COLUMNS, PAGE_DEFAULTS, WIDGET_DEFAULTS, type ColumnDef } from './columns';
  import {
    ensureColumnsLoaded, getNotice, getRefreshTick, getSearch, getVisibleColumns,
    setCurrentPath, setVisibleColumns, setNotice, getSort, setSort,
  } from './file-table-state.svelte';
  import { useDirFiles } from './use-dir-files.svelte';
  import { useGcodeFiles, type GcodeFileEntry } from './use-gcode-files.svelte';
  import { useHistoryFiles, type HistoryJobEntry } from './use-history-files.svelte';

  import FileTableHeaderActions from './FileTableHeaderActions.svelte';

  import { fileCap } from './file-capabilities';

let {
  root,
  scope,
  mode,
  title,
  showHeader = true,
  showHeaderTitle = true,
  showAdd = false,
  menuItems,
  onAction,
  headerExtra = null,
  menuEnabled = true,
  onRowActivate = null,
  embedded = false,
  onThreeMF = null,  // НОВОЕ: колбэк для перехвата .3mf файлов
  onOpenFile,
  onHasUnsavedEditor,
  onClearEditorSession,
  onReplaceOpenFile,
  actionBridge,
  printerId,
}: {
  root: string;
  scope: string;
  mode: 'gcode' | 'simple'|'history';
  title?: string;
  showHeader?: boolean;
  /** Keep the toolbar while a parent dialog owns the visible title. */
  showHeaderTitle?: boolean;
  showAdd?: boolean;
  menuItems?: (ref: FileRef, isDir: boolean) => ContextMenuItem[];
  onAction?: (id: string, ref: FileRef, signal?: AbortSignal | null) => void | Promise<void>;
  headerExtra?: Snippet | null;
  menuEnabled?: boolean;
  onRowActivate?: ((entry: HistoryJobEntry) => void) | null;
  /** Removes duplicate card chrome when the table fills an existing tab card. */
  embedded?: boolean;
  onThreeMF?: ((file: File, signal?: AbortSignal | null) => void | Promise<void>) | null;
  /** Config delegates its built-in file surfaces to a persistent plugin overlay. */
  onOpenFile?: (ref: FileRef, options?: { compare?: boolean; attemptBackup?: FileRef | null }) => void | Promise<void>;
  onHasUnsavedEditor?: () => boolean;
  onClearEditorSession?: (printerId: string) => void;
  /** A late replacement may take over only an unchanged, still-active built-in file. */
  onReplaceOpenFile?: (ref: FileRef) => boolean;
  /** The owning plugin may route table commands through its action registry. */
  actionBridge?: UiActionBridge;
  /** Pin every data source, operation and setting to one printer instead of the active tab. */
  printerId?: string;
} = $props();

  const api = usePluginApi();
  const i18n = api.i18n;
  const targetPrinterId = (): string => printerId ?? api.printer.id;
  const ops = createFileOps(api, printerId);
  let restartView = $state<RestartAttempt | null>(null);
  let restartSeconds = $state(0);
  let restoreBusy = $state(false);
  let restoreConflict = $state(false);

  // The monitor is module-owned; this subscription only controls the visible Config panel.
  $effect(() => {
    if (root !== 'config') return;
    const monitor = configRestartMonitor(targetPrinterId(), api.moonrakerFor(targetPrinterId()));
    const unsub = monitor.subscribe((attempt) => {
      restartView = attempt;
      restartSeconds = attempt?.phase === 'checking' ? Math.max(0, Math.ceil((attempt.deadline - Date.now()) / 1000)) : 0;
      restoreConflict = false;
    });
    const timer = setInterval(() => {
      if (restartView?.phase === 'checking') restartSeconds = Math.max(0, Math.ceil((restartView.deadline - Date.now()) / 1000));
    }, 1000);
    return () => { unsub(); clearInterval(timer); };
  });

  /** Текст ошибки для пользователя: отказ гарда → перевод reasonKey, иначе message. */
  function errText(e: unknown): string {
    const reasonKey = (e as { rejection?: { reasonKey?: string } } | null)?.rejection?.reasonKey;
    if (reasonKey) return i18n.t(reasonKey);
    if (e instanceof Error && (e.message === 'config.backupInvalid' || e.message === 'config.restartStateError')) {
      return i18n.t(e.message);
    }
    return e instanceof Error ? e.message : String(e);
  }

  const gcode = mode === 'gcode' ? useGcodeFiles(api, printerId) : null;
  const simple = mode === 'simple' ? useDirFiles(api, root, printerId) : null;
  const history = mode === 'history' ? useHistoryFiles(api, printerId) : null;

  type FileRow = { name: string; modified: number; size: number } & Record<string, any>;

  interface TableSource {
    path: string;
    dirs: Array<{ dirname: string; modified: number; size: number }>;
    files: any[];
    loading?: boolean;
    error?: string | null;
    navigate(p: string): void;
    refresh(): void | Promise<void>;
    /** row — строка таблицы: история хранит статус на каждое задание, а не на имя файла. */
    statusOf?(filename: string, row?: any): string | null;
  }
  const source = (mode === 'gcode' ? gcode : mode === 'history' ? history : simple) as TableSource;

  const dataPath = $derived(source.path);
  const dataDirs = $derived(source.dirs.map((d) => ({ name: d.dirname, modified: d.modified, size: d.size })));

  let dataFiles = $derived.by<FileRow[]>(() =>
    mode === 'simple'
      ? source.files
          .filter((f) => !!f && typeof f.filename === 'string')
          .map((f) => ({ name: f.filename, modified: f.modified, size: f.size }))
      : source.files
          .filter((f) => !!f && typeof f.filename === 'string')
          .map((f) => ({ ...f, name: f.filename })),
  );

  const loading = $derived(source.loading === true);
  const sourceError = $derived(source.error ?? null);

  ensureColumnsLoaded(api, scope, printerId);
  $effect(() => { if (!printerId) void api.printer.id; ensureColumnsLoaded(api, scope, printerId); });

  // sync path + refresh + search
  $effect(() => { setCurrentPath(api, scope, dataPath, printerId); });
  let lastTick = $state(-1);
  $effect(() => {
    const t = getRefreshTick(api, scope, printerId);
    if (t !== lastTick) {
      const first = lastTick === -1;
      lastTick = t;
      if (!first) source.refresh();
    }
  });
  let search = $derived(getSearch(api, scope, printerId).trim().toLowerCase());
  let notice = $derived(getNotice(api, scope, printerId));

  // ---------------- columns ----------------
  const SIMPLE_COLS: ColumnDef[] = [
    { key: 'name', labelKey: 'ft.name' },
    { key: 'modified', labelKey: 'ft.modified' },
    { key: 'size', labelKey: 'ft.size' },
  ];
  const allKeys = COLUMNS.map((c) => c.key);
  let visibleKeys = $derived(
    getVisibleColumns(api, scope, allKeys, scope.startsWith('widget') ? WIDGET_DEFAULTS : PAGE_DEFAULTS, printerId),
  );
  // An action-owned drag previews locally and writes the new order only on drop.
  let dragOrder = $state<string[] | null>(null);
  let cols = $derived(
    mode === 'simple'
      ? SIMPLE_COLS
      : (dragOrder ?? visibleKeys).map((k) => COLUMNS.find((c) => c.key === k)).filter((c): c is ColumnDef => Boolean(c)),
  );
  let COLSPAN = $derived(cols.length);

  // ---------------- sorting ----------------
  let sort = $derived(getSort(api, scope, printerId));
  let sortKey = $derived(sort.key);
  let sortDir = $derived(sort.dir);

  function toggleSort(key: string): void {
    const dir: 1 | -1 =
      sort.key === key
        ? sort.dir === 1 ? -1 : 1
        : key === 'name' || key === 'status' || key === 'filament' ? 1 : -1;
    setSort(api, scope, key, dir, printerId);
  }

  function asStrings(v: unknown): string[] { /* как в jobs */ 
    if (v == null) return [];
    if (Array.isArray(v)) return v.map(String).filter(s => s.trim());
    if (typeof v === 'string') {
      const s = v.trim();
      if (s.startsWith('[')) { try { const p = JSON.parse(s); if (Array.isArray(p)) return p.map(String).filter(x=>x.trim()); } catch {} }
      if (s.includes(';')) return s.split(';').map(x=>x.trim()).filter(Boolean);
      return s ? [s] : [];
    }
    return [];
  }
  function asNumbers(v: unknown): number[] { /* как в jobs */ 
    if (v == null) return [];
    let list: unknown[] = Array.isArray(v) ? v : typeof v === 'number' ? [v] : [];
    if (typeof v === 'string') { const s=v.trim(); if (s.startsWith('[')) { try { const p=JSON.parse(s); list=Array.isArray(p)?p:[]; } catch { list=[]; } } else if (s.includes(';')) list=s.split(';'); else { const n=Number(s); return Number.isFinite(n)?[n]:[]; } }
    return list.map(x=>typeof x==='string'?Number(x):x).filter((x):x is number=>typeof x==='number'&&Number.isFinite(x));
  }
  function safeColor(c: string): string { return /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c)?c:'var(--text-muted)'; }

  function sortValue(f: any, key: string): string | number | null {
    if (mode === 'simple') {
      if (key === 'name') return String(f.name).toLowerCase();
      if (key === 'modified') return f.modified;
      return f.size;
    }
    switch (key) {
      case 'name': return String(f.filename).toLowerCase();
      case 'status': return source.statusOf?.(f.filename, f) ?? '';
      case 'size': return f.size;
      case 'modified': return f.modified;
      case 'thumbnail': return (f.thumbnails?.length ?? 0);
      case 'last_print':
      // в raw поле называется print_start_time (unix ts)
      return (f.raw ?? f).print_start_time ?? null;
      default: {
        const r = f.raw ?? f;

        // строковые/массивные значения (slicer, filament_name, …)
        const strs = asStrings(r[key]);
        if (strs.length) return strs.join(', ').toLowerCase();

        // прямое число (estimated_time, object_height, layer_count, темпы…)
        const direct = r[key];
        if (typeof direct === 'number' && Number.isFinite(direct)) return direct;

        // числовой массив/строка («12;34», [1,2]) — сумма
        const nums = asNumbers(direct);
        if (nums.length) return nums.reduce((a, b) => a + b, 0);

        return null;
      }
    }
  }

  function cmp(a: any, b: any): number {
    if (a === null && b === null) return 0;
    if (a === null) return -1;
    if (b === null) return 1;
    if (typeof a === 'string' || typeof b === 'string')
      return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
    return (a as number) - (b as number);
  }

  let sortedDirs = $derived.by(() =>
    [...dataDirs]
      .filter((d) => !search || d.name.toLowerCase().includes(search))
      .sort((a, b) => cmp(sortValue(a, sortKey === 'name' ? 'name' : sortKey), sortValue(b, sortKey === 'name' ? 'name' : sortKey)) * (sortKey === 'name' ? sortDir : 1)),
  );
  let sortedFiles = $derived.by(() =>
    [...dataFiles]
      .filter((f) => !!f)
      .filter((f: any) => !search || String(f.name ?? f.filename).toLowerCase().includes(search))
      .sort((a, b) => cmp(sortValue(a, sortKey), sortValue(b, sortKey)) * sortDir),
  );

  // ---------------- column drag reorder (gcode) ----------------
  let colDrag = $state<string | null>(null);
  function onColDragStart(key: string, e: DragEvent): void {
    if (actionBridge) dragOrder = [...visibleKeys];
    colDrag = key; e.dataTransfer?.setData('text/plain', key);
  }
  function onColDragOver(key: string, e: DragEvent): void {
    e.preventDefault();
    if (!colDrag || colDrag === key || mode === 'simple') return;
    const order = dragOrder ?? visibleKeys;
    const from = order.indexOf(colDrag), to = order.indexOf(key);
    if (from < 0 || to < 0) return;
    const next = [...order]; next.splice(from,1); next.splice(to,0,colDrag);
    if (actionBridge) dragOrder = next;
    else setVisibleColumns(api, scope, next, printerId);
  }

  /** Persist an action-owned column order after the pointer gesture finishes. */
  function onColDrop(): void {
    if (!actionBridge || !dragOrder || !colDrag) return;
    const next = [...dragOrder];
    const selectedPrinterId = printerId ?? api.printer.id;
    act('file-reorder-columns', () => setVisibleColumns(api, scope, next, selectedPrinterId),
      { order: next.join(',') }, 'printer');
    dragOrder = null;
  }

  // ---------------- rows / menu ----------------
  let crumbs = $derived(dataPath ? dataPath.split('/') : []);
  function goParent(): void {
    if (menu) { menu = null; return; }
    if (!dataPath) return;
    const segs = dataPath.split('/');
    segs.pop();
    source.navigate(segs.join('/'));
  }

  function crumbNav(p: string): void {
    if (menu) { menu = null; return; }
    source.navigate(p);
  }

  function refOf(name: string, isDir: boolean): FileRef {
    return { root, path: dataPath ? `${dataPath}/${name}` : name, isDir };
  }

  let menu = $state<{ x:number; y:number; ref:FileRef; isDir:boolean } | null>(null);

  // ---------------- extension points (see extension-points.ts) ----------------
  // Re-read on any registry change (plugin enabled/disabled, availability, conflict resolution).
  // Without the tick, an `available()` that resolves after the menu opened would never show its item.
  let extTick = $state(0);
  $effect(() => api.extensions.onChange(() => extTick++));

  /** Point params are strings only (MpuParams); they also reach the extension's `available(api, params)`. */
  function fileParams(ref: FileRef): MpuParams {
    // Extensions need the explicit target because their PluginApi still exposes the active printer.
    return { root: ref.root, path: ref.path, isDir: String(ref.isDir), printerId: targetPrinterId() };
  }

  /** Extension actions of `file-actions`, appended after the page's own menu items. */
  function extMenuItems(ref: FileRef): ContextMenuItem[] {
    return api.extensions
      .list(FILE_TABLE_POINT_IDS.actions, fileParams(ref))
      .map((a) => ({ id: `ext:${a.ref}`, label: a.title, ...(a.icon ? { icon: a.icon } : {}) }));
  }

  let items = $derived.by<ContextMenuItem[]>(() => {
    if (!menu) return [];
    void extTick;
    const safetyItems: ContextMenuItem[] = configBackupRef(menu.ref)
      ? [{ id: 'compare-backup', label: i18n.t('config.compareBackup'), icon: 'columns' }]
      : [];
    return [...(menuItems?.(menu.ref, menu.isDir) ?? []), ...safetyItems, ...extMenuItems(menu.ref)];
  });

  let renameRef = $state<FileRef | null>(null);
  let renameOpen = $state(false);
  let deleteRef = $state<FileRef | null>(null);
  let deleteOpen = $state(false);
  let editorRef = $state<FileRef | null>(null);
  let editorOpen = $state(false);
  let editorLoading = $state(false);
  let editorContent = $state('');
  let saveBusy = $state(false);
  let editorCompareInitially = $state(false);
  let comparisonAttemptRef = $state<FileRef | null>(null);
  interface EditorTab extends ConfigEditorTab { snapshot?: EditorSnapshot; }
  let editorTabs = $state<EditorTab[]>([]);
  let editorJumpLine = $state(0);
  let macroNames = $state<string[]>([]);
  let macroDefinitions = $state<MacroDefinition[]>([]);
  let macroFiles = new Map<string, string>();

  /** Keep unsaved files in this editor session, including files opened only in a peek. */
  function bufferedFiles(): Map<string, string> {
    return new Map(editorTabs.filter((tab) => tab.ref.root === 'config')
      .map((tab) => [tab.ref.path, tab.content]));
  }

  /** Rebuild on lookup so edits and Moonraker file changes cannot leave stale locations. */
  async function refreshMacroIndex(): Promise<void> {
    const printerId = targetPrinterId();
    const result = await loadMacroIndex(api.moonrakerFor(printerId), ops.readText, bufferedFiles());
    if (targetPrinterId() !== printerId) return;
    macroFiles = result.files;
    macroDefinitions = result.definitions;
    macroNames = [...new Set(result.definitions.map((definition) => definition.name.toUpperCase()))];
  }

  async function lookupMacro(name: string): Promise<MacroDefinition[]> {
    await refreshMacroIndex();
    return macroDefinitions.filter((definition) => definition.name.toUpperCase() === name.toUpperCase());
  }

  function macroSource(path: string): string | null {
    return editorTabs.find((item) => item.ref.root === 'config' && item.ref.path === path)?.content
      ?? macroFiles.get(path) ?? null;
  }

  /** Preserve each tab's CodeMirror history when the keyed dialog switches files. */
  function storeEditorSnapshot(path: string, snapshot: EditorSnapshot): void {
    const tab = editorTabs.find((item) => item.ref.root === 'config' && item.ref.path === path);
    if (tab) tab.snapshot = snapshot;
  }

  /** A peek edits only the owning file's section and does not write until Save. */
  function editPeek(definition: MacroDefinition, section: string): void {
    const tab = editorTabs.find((item) => item.ref.path === definition.path && item.ref.root === 'config');
    const original = tab?.content ?? macroFiles.get(definition.path);
    if (original === undefined) return;
    const edit = macroSectionEdit(original, definition, section);
    if (!edit) return;
    const next = original.slice(0, edit.from) + edit.insert + original.slice(edit.to);
    // Record peek edits in the target tab's history so Undo works after navigation.
    const previous = tab?.snapshot
      ? EditorState.fromJSON(tab.snapshot, { extensions: [editorHistory()] }, { history: historyField })
      : EditorState.create({ doc: original, extensions: [editorHistory()] });
    const updated = previous.update({ changes: edit }).state;
    const snapshot = updated.toJSON({ history: historyField });
    if (tab) { tab.content = next; tab.snapshot = snapshot; }
    else editorTabs = [...editorTabs, { ref: { root: 'config', path: definition.path, isDir: false }, content: next, saved: original, snapshot }];
    macroFiles.set(definition.path, next);
  }

  async function savePeek(definition: MacroDefinition): Promise<boolean> {
    const tab = editorTabs.find((item) => item.ref.path === definition.path && item.ref.root === 'config');
    if (!tab || tab.content === tab.saved) return true;
    const printerId = targetPrinterId();
    const submitted = tab.content;
    try {
      await ops.saveConfigText(tab.ref, submitted, api.moonrakerFor(printerId));
      tab.saved = submitted;
      void source.refresh();
      return true;
    } catch (error) {
      setNotice(api, scope, errText(error), printerId);
      return false;
    }
  }

  /** Save all dirty cfg tabs before closing, preserving every file's existing backup workflow. */
  async function saveAllEditorTabs(): Promise<boolean> {
    if (saveBusy) return false;
    const printerId = targetPrinterId();
    saveBusy = true;
    try {
      for (const tab of editorTabs) {
        if (tab.content === tab.saved) continue;
        const submitted = tab.content;
        await ops.saveConfigText(tab.ref, submitted, api.moonrakerFor(printerId));
        tab.saved = submitted;
      }
      void source.refresh();
      // Saving every submitted version does not authorize closing over newer edits.
      if (editorTabs.some((tab) => tab.content !== tab.saved)) return false;
      return true;
    } catch (error) {
      setNotice(api, scope, errText(error), printerId);
      return false;
    } finally {
      saveBusy = false;
    }
  }

  function onEditorBufferChange(content: string): void {
    const tab = editorTabs.find((item) => item.ref.path === editorRef?.path && item.ref.root === editorRef.root);
    if (tab) tab.content = content;
  }

  function selectEditorTab(path: string, line = 0): void {
    const tab = editorTabs.find((item) => item.ref.root === 'config' && item.ref.path === path);
    if (!tab) return;
    editorRef = tab.ref;
    editorContent = tab.content;
    editorReadonly = false;
    editorLang = 'klipper';
    editorJumpLine = line;
    editorSeq++;
  }

  /** A tab close affects only that file and retains the adjacent tab's independent history. */
  async function closeEditorTab(path: string, saveChanges: boolean): Promise<boolean> {
    if (saveBusy) return false;
    const tab = editorTabs.find((item) => item.ref.root === 'config' && item.ref.path === path);
    if (!tab) return false;
    const wasActive = editorRef?.root === 'config' && editorRef.path === path;
    const printerId = targetPrinterId();
    saveBusy = true;
    try {
      const result = await closeConfigEditorTab(editorTabs, path, saveChanges,
        api.moonrakerFor(printerId), ops);
      if (!result.closed) return false;
      editorTabs = result.remaining;
      macroFiles.delete(path);
      if (!editorTabs.length) editorOpen = false;
      else if (wasActive && result.nextPath) selectEditorTab(result.nextPath);
      setNotice(api, scope, null, printerId);
      void source.refresh();
      void refreshMacroIndex().catch(() => {});
      return true;
    } catch (error) {
      setNotice(api, scope, errText(error), printerId);
      return false;
    } finally {
      saveBusy = false;
    }
  }

  async function navigateToMacro(definition: MacroDefinition): Promise<void> {
    if (!editorTabs.some((tab) => tab.ref.root === 'config' && tab.ref.path === definition.path)) {
      const content = macroFiles.get(definition.path) ?? await ops.readText({ root: 'config', path: definition.path, isDir: false });
      editorTabs = [...editorTabs, {
        ref: { root: 'config', path: definition.path, isDir: false }, content, saved: content,
      }];
    }
    selectEditorTab(definition.path, definition.firstLine);
  }

  /** Hidden backup files are read directly because Moonraker does not notify their changes. */
  async function loadEditorBackup(): Promise<{ text: string; path: string } | null> {
    const ref = editorRef;
    if (!ref) return null;
    const printerId = targetPrinterId();
    // Recovery comparison must use this attempt's immutable snapshot, not the rolling .bak.
    const backup = comparisonAttemptRef
      ? { text: await ops.readText(comparisonAttemptRef, api.moonrakerFor(printerId)), ref: comparisonAttemptRef }
      : await ops.readConfigBackup(ref, api.moonrakerFor(printerId));
    if (targetPrinterId() !== printerId) return null;
    return backup ? { text: backup.text.replace(/\r\n?/g, '\n'), path: backup.ref.path } : null;
  }

  let editorReadonly = $state(false); // пригодится в шаге 3
  let editorCanRestart = $derived(
    editorRef ? /\.(conf|cfg)$/i.test(editorRef.path.split('/').pop() ?? '') : false,
  );
  let editorLang = $state<'klipper' | 'plain' >('plain');

  let viewerRef = $state<FileRef | null>(null);
  let viewerOpen = $state(false);
  let viewerSrc = $state('');
  let viewerSeq = $state(0);

  /** Report explicit restart rejections after the editor has already closed. */
  function reportRestartError(e: unknown): void {
    setNotice(api, scope, errText(e), printerId);
  }

  /** Save all dirty cfg tabs before one restart; the active cfg remains the recovery anchor. */
  async function saveAndRestart(text: string, klippyState: KlippyState): Promise<boolean> {
    if (!editorRef || saveBusy) return false;
    const ref = editorRef;
    const printerId = targetPrinterId();
    const target = api.moonrakerFor(printerId);
    const monitorKlipper = ref.root === 'config' && !/^moonraker\.conf$/i.test(ref.path) && Boolean(configBackupRef(ref));
    const attemptId = newRestartAttemptId();
    saveBusy = true;
    try {
      if (editorTabs.length && ref.root === 'config' && /\.cfg$/i.test(ref.path)) {
        const saved = await saveConfigTabsForRestart(editorTabs, ref.path, attemptId, target, ops);
        if (!saved) return false;
        if (saved.changedDuringSave) {
          setNotice(api, scope, i18n.t('config.restartEditedDuringSave'), printerId);
          return false;
        }
        const primary = saved.files[0]!;
        editorOpen = editorTabs.some((tab) => tab.content !== tab.saved);
        setNotice(api, scope, null, printerId);
        void source.refresh();
        configRestartMonitor(printerId, target).start(attemptId, primary.file, primary.backup,
          primary.text, saved.files);
        dispatchConfigRestart(target, primary.file, saved.state, (error) =>
          configRestartMonitor(printerId, target).commandFailed(attemptId, error));
        return true;
      }
      // The state request and any ready-state copy precede both the rolling backup and upload.
      const prepared = monitorKlipper ? await ops.saveConfigForRestart(ref, text, attemptId, target) : null;
      if (!monitorKlipper && configBackupRef(ref)) await ops.saveConfigText(ref, text, target);
      else if (!monitorKlipper) await ops.saveText(ref, text);
      editorContent = text;
      const tab = editorTabs.find((item) => item.ref.path === ref.path && item.ref.root === ref.root);
      if (tab) { tab.content = text; tab.saved = text; }
      // Other tabs may still contain edits when the current file restarts Klipper.
      editorOpen = editorTabs.some((tab) => tab.ref.path !== ref.path && tab.content !== tab.saved);
      setNotice(api, scope, null, printerId);
      void source.refresh();
      // Klippy can take a long time to answer during a startup fault; saving is already complete.
      if (monitorKlipper) configRestartMonitor(printerId, target).start(attemptId, ref, prepared?.backup ?? null, text);
      dispatchConfigRestart(target, ref, prepared?.state ?? klippyState, (error) => {
        if (monitorKlipper) configRestartMonitor(printerId, target).commandFailed(attemptId, error);
        else if (targetPrinterId() === printerId) reportRestartError(error);
      });
      return true;
    } catch (e) {
      setNotice(api, scope, errText(e), printerId);
      return false;
    } finally {
      saveBusy = false;
    }
  }

  /** Open the exact attempt snapshot for comparison without discarding dirty editor tabs. */
  function compareRestartAttempt(): void {
    const attempt = restartView;
    if (!attempt?.backup) return;
    if ((onHasUnsavedEditor?.() ?? editorTabs.some((tab) => tab.content !== tab.saved))) {
      setNotice(api, scope, i18n.t('config.restartUnsaved'), printerId);
      return;
    }
    void openEditor(attempt.file, true, attempt.backup);
  }

  /** Restore only after an explicit click, retaining the currently deployed version in .bak. */
  async function restoreRestartAttempt(confirmed = false, signal?: AbortSignal | null): Promise<void> {
    const attempt = restartView;
    if (!attempt?.backup || restoreBusy || saveBusy) return;
    const printerId = targetPrinterId();
    if ((onHasUnsavedEditor?.() ?? editorTabs.some((tab) => tab.content !== tab.saved))) {
      setNotice(api, scope, i18n.t('config.restartUnsaved'), printerId);
      return;
    }
    restoreBusy = true;
    try {
      const outcome = await restoreConfigAttempt(api, printerId, attempt.id, confirmed, signal);
      if (outcome === 'conflict') {
        restoreConflict = true;
        return;
      }
      if (outcome !== 'restored') return;
      editorOpen = false;
      editorTabs = [];
      onClearEditorSession?.(printerId);
      void source.refresh();
      restoreConflict = false;
    } catch (error) {
      if (signal?.aborted) return;
      setNotice(api, scope, errText(error), printerId);
    } finally {
      restoreBusy = false;
    }
  }

  function onRowLeft(e: MouseEvent, name: string, isDir: boolean, row?: FileRow): void | Promise<void> {
    e.stopPropagation();
    // открытое меню: первый ЛКМ только закрывает его
    if (menu) {
        menu = null;
        return;
    }

    if (!isDir && row && onRowActivate) {
      onRowActivate(row as unknown as HistoryJobEntry);
      return;
    }

    if (!menuEnabled) return;

    if (isDir) {
        source.navigate(dataPath ? `${dataPath}/${name}` : name);
        return;
    }

    const cap = fileCap(api, name, root, printerId);
    if (cap.canOpen && cap.mode === 'edit') {
      menu = null;
      return openEditor(refOf(name, false));
    }
    if (cap.canOpen && cap.mode === 'view') {
      menu = null;
      openViewer(refOf(name, false));
      return;
    }

    menu = { x: e.clientX, y: e.clientY, ref: refOf(name, false), isDir: false };
  }

  /** Keyboard activation mirrors a row click without making inert tables focusable. */
  function onRowKeydown(e: KeyboardEvent, row: FileRow): void {
    if (!onRowActivate || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    const job = row as unknown as HistoryJobEntry;
    act('file-open-row', () => onRowActivate(job), { jobId: job.jobId });
  }

  function onRowRight(e: MouseEvent, name: string, isDir: boolean): void {
    e.preventDefault();
    e.stopPropagation();
    if (!menuEnabled) return;
    menu = { x: e.clientX, y: e.clientY, ref: refOf(name, isDir), isDir };
  }

  let editorSeq = $state(0);
  let delegatedRef = $state<FileRef | null>(null);
  let delegatedKind = $state<'editor' | 'viewer'>('editor');
  let delegatedPrinterId = $state('');
  $effect(() => {
    void extTick;
    const ref = delegatedRef;
    if (!ref || delegatedPrinterId !== targetPrinterId() || !onReplaceOpenFile) return;
    const point = delegatedKind === 'viewer' ? FILE_TABLE_POINT_IDS.viewer : FILE_TABLE_POINT_IDS.editor;
    const params = delegatedKind === 'viewer' ? fileParams(ref) : {
      ...fileParams(ref), readonly: String(fileCap(api, ref.path.split('/').pop() ?? '', ref.root, printerId).readonly ||
        (ref.root === 'config' && /\.(cfg|conf)\.bak$/i.test(ref.path))),
    };
    if (api.extensions.resolve(point, params).original || !onReplaceOpenFile(ref)) return;
    // Keep an edited buffer in the built-in session; an unchanged active file can hand off.
    delegatedRef = null;
    if (delegatedKind === 'viewer') openViewer(ref);
    else void openEditor(ref);
  });
  let editorRestartKind = $derived<'klipper' | 'moonraker'>(
    editorRef?.root === 'config' && /^moonraker\.conf$/i.test(editorRef.path) ? 'moonraker' : 'klipper',
  );
  async function openEditor(ref: FileRef, compareInitially = false, attemptBackup: FileRef | null = null): Promise<void> {
    // Replacement extensions retain their original FileTable-owned modal contract.
    const readonly = fileCap(api, ref.path.split('/').pop() ?? '', ref.root, printerId).readonly ||
      (ref.root === 'config' && /\.(cfg|conf)\.bak$/i.test(ref.path));
    if (onOpenFile && api.extensions.resolve(FILE_TABLE_POINT_IDS.editor,
      { ...fileParams(ref), readonly: String(readonly) }).original) {
      delegatedRef = ref;
      delegatedKind = 'editor';
      delegatedPrinterId = targetPrinterId();
      await onOpenFile(ref, { compare: compareInitially, attemptBackup });
      return;
    }
    // A backup remains readable but cannot be edited through the ordinary file menu.
    editorReadonly = readonly;
    const name = ref.path.split('/').pop() ?? '';
    editorLang = /\.(conf|cfg)$/i.test(name)
        ? 'klipper'
        : 'plain';
    editorRef = ref;
    editorTabs = [];
    editorJumpLine = 0;
    editorCompareInitially = compareInitially;
    comparisonAttemptRef = attemptBackup;
    editorSeq++;
    editorByExt = false;
    editorOpen = true;
    editorLoading = true;
    editorContent = '';
    try {
        const raw = await ops.readText(ref);
        editorContent = raw.replace(/\r\n?/g, '\n'); // CRLF/CR → LF до попадания в редактор
        if (ref.root === 'config' && /\.cfg$/i.test(ref.path)) {
          editorTabs = [{ ref, content: editorContent, saved: editorContent }];
          void refreshMacroIndex().catch(() => { /* Navigation remains available after a later retry. */ });
        }
    } catch (e) {
        editorOpen = false;
        setNotice(api, scope, errText(e), printerId);
    } finally {
        editorLoading = false;
    }
  }

  function openViewer(ref: FileRef): void {
    if (onOpenFile && api.extensions.resolve(FILE_TABLE_POINT_IDS.viewer, fileParams(ref)).original) {
      delegatedRef = ref;
      delegatedKind = 'viewer';
      delegatedPrinterId = targetPrinterId();
      void onOpenFile(ref);
      return;
    }
    // Moonraker отдаёт бинарщину прямым HTTP: GET /server/files/<root>/<path>
    // (сегменты кодируются, токен авторизации — в query: <img> заголовки не шлёт)
    viewerSrc = ops.viewUrl(ref);
    viewerRef = ref;
    viewerSeq++;
    viewerByExt = false;
    viewerOpen = true;
  }

  // ---------------- file-editor / file-viewer replacement ----------------
  // The file is still read for the built-in editor even when an extension replaces it: the
  // availability of a contribution is async, and the built-in dialog must be ready to take
  // over (an empty buffer saved over a config would be destructive).
  // `*ByExt` latches once the extension has taken a session over, so the built-in dialog
  // never pops up next to a running extension when its availability is re-evaluated.
  let editorByExt = $state(false);
  let viewerByExt = $state(false);

  let editorWanted = $derived.by(() => {
    void extTick;
    if (!editorOpen || !editorRef) return false;
    return !api.extensions.resolve(FILE_TABLE_POINT_IDS.editor, {
      ...fileParams(editorRef),
      readonly: String(editorReadonly),
    }).original;
  });
  let viewerWanted = $derived.by(() => {
    void extTick;
    if (!viewerOpen || !viewerRef) return false;
    return !api.extensions.resolve(FILE_TABLE_POINT_IDS.viewer, fileParams(viewerRef)).original;
  });
  $effect(() => { if (editorWanted) editorByExt = true; });
  $effect(() => { if (viewerWanted) viewerByExt = true; });

  let editorExtParams = $derived<MpuParams>(
    editorRef ? { ...fileParams(editorRef), readonly: String(editorReadonly) } : {},
  );
  let viewerExtParams = $derived<MpuParams>(viewerRef ? fileParams(viewerRef) : {});

  // A replacing extension owns its dialog and tells us when the session is over with a bubbling
  // composed event (like the banner's `mpu:banner-expand`), because it cannot reach our state.
  let cardEl = $state<HTMLElement | null>(null);
  /** Preserve a shared table's original callback while Config owns its invocation. */
  function act(id: string, run: (signal: AbortSignal | null) => void | Promise<unknown>, params: Readonly<MpuParams> = {},
    target: 'printer' | 'view' = 'view'): void {
    runUiAction(actionBridge, cardEl, id, (_ctx, signal) => run(signal), params, target);
  }
  $effect(() => {
    const el = cardEl;
    if (!el) return;
    const closeEditor = () => { editorOpen = false; editorByExt = false; };
    const closeViewer = () => { viewerOpen = false; viewerByExt = false; };
    el.addEventListener('mpu:editor-close', closeEditor);
    el.addEventListener('mpu:viewer-close', closeViewer);
    return () => {
      el.removeEventListener('mpu:editor-close', closeEditor);
      el.removeEventListener('mpu:viewer-close', closeViewer);
    };
  });

  async function handleMenuSelect(id: string, signal?: AbortSignal | null): Promise<void> {
    if (!menu) return;
    const ref = menu.ref;
    try {
      if (id === 'edit') {
        if (fileCap(api, ref.path.split('/').pop() ?? '', ref.root, printerId).mode === 'view') openViewer(ref);
        else await openEditor(ref);
      }
      else if (id === 'zip') await ops.createZip(ref);
      else if (id === 'download') ops.download(ref);
      else if (id === 'rename') { renameRef = ref; renameOpen = true; }
      else if (id === 'copy') await ops.copy(ref);
      else if (id === 'compare-backup') await openEditor(ref, true);
      else if (id === 'delete') { deleteRef = ref; deleteOpen = true; }
      else if (id.startsWith('ext:')) {
        // `file-actions` contribution: the extension gets the file it was invoked on (typed context).
        await api.extensions.invoke(id.slice('ext:'.length), { root: ref.root, path: ref.path, isDir: ref.isDir });
      }
      else if (!signal?.aborted) await onAction?.(id, ref, signal);
    } catch (e) {
      if (!signal?.aborted) setNotice(api, scope, errText(e), printerId);
    }
  }

  // ---------------- gcode cell render ----------------
  function thumbnailUrl(row: FileRow | null | undefined): string | null {
    if (!row) return null;

    const thumbs: any[] = Array.isArray(row.thumbnails) ? row.thumbnails : [];
    const list = thumbs.filter((t) => t && typeof t.relative_path === 'string');
    if (list.length === 0) return null;

    const best = [...list].sort(
        (a, b) => Math.abs((a.width ?? 0) - 64) - Math.abs((b.width ?? 0) - 64),
    )[0];
    if (!best) return null;

    const fp = dataPath ? `${dataPath}/${row.name}` : row.name;
    const dir = fp.includes('/') ? fp.slice(0, fp.lastIndexOf('/')) : '';
    const rel = dir ? `${dir}/${best.relative_path}` : best.relative_path;

    return `${api.moonrakerFor(targetPrinterId()).httpBaseUrl}/server/files/gcodes/${rel
        .split('/')
        .map(encodeURIComponent)
        .join('/')}`;
  }
  function cellText(f: any, key: string): string {
    const r = f.raw ?? f;
    switch (key) {
      case 'size': return formatSize(f.size);
      case 'modified': return formatDate(f.modified);
      case 'slicer': return r.slicer ? `${r.slicer}${r.slicer_version ? ' '+r.slicer_version : ''}` : '—';
      case 'layer_height': case 'first_layer_height': case 'object_height': case 'nozzle_diameter':
        return r[key] != null ? `${r[key]} mm` : '—';
      case 'layer_count': return r.layer_count != null ? String(r.layer_count) : '—';
      case 'filament_total': return r.filament_total != null && typeof r.filament_total==='number' ? `${(r.filament_total/1000).toFixed(2)} m` : '—';
      case 'filament_weight_total': return r.filament_weight_total != null ? `${r.filament_weight_total.toFixed(0)} g` : '—';
      case 'estimated_time': { const s=r.estimated_time; if(!s) return '—'; const h=Math.floor(s/3600),m=Math.floor((s%3600)/60); return h?`${h}h ${m}m`:`${m}m`; }
      case 'first_layer_extruder_temp': case 'first_layer_bed_temp': case 'chamber_temp':
        return r[key] != null ? `${r[key]}°C` : '—';
      case 'last_print': return r.print_start_time ? formatDate(r.print_start_time) : '—';
      default: return '—';
    }
  }
  function statusClass(s: string | null): string {
    if (!s) return 'st-none';
    return `st-${s.toLowerCase().replace(/[^a-z0-9_]/g, '-')}`;
  }

  /** Локализованный статус; неизвестный (нет ключа ft.status.*) показываем как есть. */
  function statusLabel(s: string | null): string {
    if (!s) return '—';
    const key = `ft.status.${s.toLowerCase()}`;
    const label = i18n.t(key);
    return label === key ? s : label;
  }
  function hideBrokenImage(e: Event): void { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden'; }

  /** Confirm the editor buffer only after the backup and upload both succeeded. */
  async function handleSave(t: string): Promise<boolean> {
    if (!editorRef || saveBusy) return false;
    const ref = editorRef;
    const printerId = targetPrinterId();
    saveBusy = true;
    try {
      if (configBackupRef(ref)) await ops.saveConfigText(ref, t, api.moonrakerFor(printerId));
      else await ops.saveText(ref, t);
      editorContent = t; // Confirm the editor buffer only after both backup and upload succeed.
      const tab = editorTabs.find((item) => item.ref.path === ref.path && item.ref.root === ref.root);
      if (tab) { tab.content = t; tab.saved = t; }
      setNotice(api, scope, null, printerId);
      void source.refresh();
      return true;
    } catch (e) {
      setNotice(api, scope, errText(e), printerId);
      return false;
    } finally {
      saveBusy = false;
    }
  }
</script>

<div class="ft-card" class:embedded bind:this={cardEl}>
  {#if showHeader}
    <div class="page-header">
      {#if showHeaderTitle}<span class="page-title">{title}</span>{/if}
      <div class="actions">
        <FileTableHeaderActions {scope} {mode} {showAdd} {root} {menuEnabled} {onThreeMF} {printerId} {actionBridge} />
      </div>
    </div>
  {/if}

  {#if headerExtra}
    {@render headerExtra()}
  {/if}

  {#if mode !== 'history'}
    <div class="ft-toolbar">
      <nav class="crumbs">
        <button class="crumb" onclick={() => act('file-navigate', () => crumbNav(''), { path: '' })}>/</button>
          {#each crumbs as seg, i (`${seg}-${i}`)}
          <button class="crumb" onclick={() => act('file-navigate', () => crumbNav(crumbs.slice(0, i + 1).join('/')), { path: crumbs.slice(0, i + 1).join('/') })}>
              <bdi>{seg}</bdi>{i < crumbs.length - 1 ? '/' : ''}
          </button>
          {/each}
      </nav>
    </div>
  {/if}

  {#if notice}
    <p class="notice">{notice}</p>
  {/if}
  {#if root === 'config' && restartView && restartView.printerId === targetPrinterId()}
    <section class="restart-panel" aria-live="polite" aria-label={i18n.t('config.restartTitle')}>
      <div class="restart-panel-head">
        <strong>{i18n.t('config.restartTitle')}</strong>
        <code dir="ltr">{restartView.file.path}</code>
        {#if (restartView.files?.length ?? 1) > 1}
          <span>{i18n.t('config.restartMoreFiles', { count: restartView.files!.length - 1 })}</span>
        {/if}
      </div>
      {#if restartView.phase === 'checking'}
        <p>{i18n.t(restartView.observedStartup ? 'config.restartStarting' : 'config.restartWaiting', { seconds: restartSeconds })}</p>
      {:else if restartView.phase === 'ready'}
        <p>{i18n.t('config.restartReady')}</p>
      {:else if restartView.phase === 'unconfirmed'}
        <p>{i18n.t('config.restartUnconfirmed')}</p>
      {:else if restartView.phase === 'failed'}
        <p>{i18n.t('config.restartFailed')}</p>
        {#if !restartView.backup}<p>{i18n.t('config.restartNoCopy')}</p>{/if}
      {:else}
        <p>{i18n.t('config.restartCommandError', { error: restartView.commandError ?? '' })}</p>
      {/if}
      {#if restartView.phase === 'failed' && restartView.backup}
        <div class="restart-actions">
          <button class="btn" onclick={() => act('restart-compare', compareRestartAttempt)} disabled={restoreBusy}>{i18n.t('config.restartCompare')}</button>
          <button class="btn" onclick={() => act('restart-restore', (signal) => restoreRestartAttempt(false, signal), {}, 'printer')} disabled={restoreBusy}>{i18n.t((restartView.files?.length ?? 1) > 1 ? 'config.restartRestoreMany' : 'config.restartRestore')}</button>
        </div>
        {#if restoreConflict}
          <p>{i18n.t((restartView.files?.length ?? 1) > 1 ? 'config.restartConflictMany' : 'config.restartConflict')}</p>
          <div class="restart-actions">
            <button class="btn" onclick={() => act('restart-overwrite', (signal) => restoreRestartAttempt(true, signal), {}, 'printer')} disabled={restoreBusy}>{i18n.t('config.restartOverwrite')}</button>
            <button class="btn" onclick={() => act('restart-cancel', () => { restoreConflict = false; })}>{i18n.t('config.restartCancel')}</button>
          </div>
        {/if}
      {/if}
      {#if restartView.phase !== 'checking'}
        <button class="restart-dismiss" onclick={() => act('restart-dismiss', () => configRestartMonitor(targetPrinterId(), api.moonrakerFor(targetPrinterId())).dismiss(), {}, 'printer')}>{i18n.t('config.restartDismiss')}</button>
      {/if}
    </section>
  {/if}
  {#if sourceError}
    <div class="ft-state">
      <Icon name="warning" size={18} />
      <span class="ft-state-text">{i18n.t('ft.error')}</span>
      <span class="ft-state-hint">{sourceError}</span>
      <button class="btn" onclick={() => act('file-retry', () => source.refresh())}>{i18n.t('ft.retry')}</button>
    </div>
  {:else if loading && dataFiles.length === 0 && dataDirs.length === 0}
    <div class="ft-state">
      <Loader text={i18n.t('ft.loading')} />
    </div>
  {:else}
    <div class="ft-scroll">
      <table class="ft-table">
        <thead>
          <tr>
            {#each cols as col (col.key)}
              <th
                draggable={mode !== 'simple'}
                ondragstart={(e) => onColDragStart(col.key, e)}
                ondragover={(e) => onColDragOver(col.key, e)}
                ondrop={(e) => { e.preventDefault(); onColDrop(); }}
                ondragend={() => { colDrag = null; dragOrder = null; }}
              >
                <button
                  class="th-btn"
                  class:active={sortKey === col.key}
                  onclick={() => act('file-sort', () => toggleSort(col.key), { column: col.key })}
                >
                  <span class="th-label">{i18n.t(col.labelKey)}</span>
                  <span class="sort-arrow" class:visible={sortKey === col.key}>
                      <Icon name={sortKey === col.key && sortDir === 1 ? 'arrow-up' : 'arrow-down'} size={12} />
                  </span>
                </button>
              </th>
            {/each}
          </tr>
        </thead>
        <tbody>
          {#if dataPath}
            <tr class="row-dir" onclick={() => act('file-parent', goParent)}>
              <td colspan={COLSPAN} class="td-dir"><span class="cell"><span class="file-ico dir"><Icon name="folder" size={15} /></span>..</span></td>
            </tr>
          {/if}

          {#each sortedDirs as d (d.name)}
            <tr class="row-dir" class:inert={!menuEnabled} onclick={(e) => act('file-open-row', () => onRowLeft(e, d.name, true), { root, path: [dataPath, d.name].filter(Boolean).join('/') })} oncontextmenu={(e) => { e.preventDefault(); act('file-context-menu', () => onRowRight(e, d.name, true), { root, path: [dataPath, d.name].filter(Boolean).join('/') }); }}>
              <td class="td-name"><span class="cell"><span class="file-ico dir"><Icon name="folder" size={15} /></span><bdi>{d.name}</bdi></span></td>
              {#if mode === 'simple'}
                <td>{formatDate(d.modified)}</td>
                <td>{formatSize(d.size)}</td>
              {:else}
                {#each cols.slice(1) as col (col.key)}
                  <td>—</td>
                {/each}
              {/if}
            </tr>
          {/each}

          {#each sortedFiles as f (mode === 'history' ? (f.raw?.job_id ?? f.name ?? f.filename) : (f.name ?? f.filename))}
            {@const fname = f.name ?? f.filename}
            <tr
              class="row-file"
              class:inert={!menuEnabled && !onRowActivate}
              class:activatable={Boolean(onRowActivate)}
              role={onRowActivate ? 'button' : undefined}
              tabindex={onRowActivate ? 0 : undefined}
              aria-label={onRowActivate ? `${i18n.t('ft.openDetails')}: ${fname}` : undefined}
              onclick={(e) => act('file-open-row', () => onRowLeft(e, fname, false, f),
                mode === 'history' ? { jobId: (f as unknown as HistoryJobEntry).jobId } : { root, path: [dataPath, fname].filter(Boolean).join('/') })}
              onkeydown={(e) => onRowKeydown(e, f)}
              oncontextmenu={(e) => { e.preventDefault(); act('file-context-menu', () => onRowRight(e, fname, false), { root, path: [dataPath, fname].filter(Boolean).join('/') }); }}
            >
              {#if mode === 'simple'}
                <td class="td-name"><span class="cell"><span class="file-ico"><Icon name="file" size={15} /></span><bdi>{fname}</bdi></span></td>
                <td>{formatDate(f.modified)}</td>
                <td>{formatSize(f.size)}</td>
              {:else}
                {#each cols as col (col.key)}
                  {#if col.key === 'name'}
                    <td class="td-name"><span class="cell"><span class="file-ico"><Icon name="file" size={15} /></span><bdi>{f.name}</bdi></span></td>
                  {:else if col.key === 'thumbnail'}
                    {@const url = thumbnailUrl(f)}
                      <td class="td-thumb">
                        {#if url}
                          <img class="thumb" src={url} alt="" loading="lazy" onerror={hideBrokenImage} />
                        {:else}—{/if}
                      </td>
                  {:else if col.key === 'status'}
                    {@const st = source.statusOf?.(f.name, f) ?? null}
                    <td><span class="st {statusClass(st)}">{statusLabel(st)}</span></td>
                  {:else if col.key === 'filament_name' || col.key === 'filament_type'}
                    {@const arr = asStrings((f.raw ?? f)[col.key])}
                    <td>{#if arr.length}<span class="chips">{#each arr as v, i (`${col.key}-${i}-${v}`)}<span class="chip">{v}</span>{/each}</span>{:else}—{/if}</td>
                  {:else if col.key === 'filament_colors' || col.key === 'extruder_colors'}
                    {@const arr = asStrings((f.raw ?? f)[col.key])}
                    <td>{#if arr.length}<span class="dots">{#each arr as c, i (`${col.key}-${i}`)}<span class="dot" style="background: {safeColor(c)}"></span>{/each}</span>{:else}—{/if}</td>
                  {:else if col.key === 'filament_weight' || col.key === 'filament_length'}
                    {@const m = f.raw ?? f}
                    {@const arr = asNumbers(col.key === 'filament_weight'
                      ? m.filament_weight
                      : m.filament_length ?? (Array.isArray(m.filament_total) ? m.filament_total : undefined))}
                    <td>{#if arr.length}<span class="chips">{#each arr as n, i (`w-${i}`)}<span class="chip">{col.key==='filament_weight'?`${n.toFixed(2)} g`:`${(n/1000).toFixed(2)} m`}</span>{/each}</span>{:else}—{/if}</td>
                  {:else if col.key === 'filament_total'}
                    {@const arr = asNumbers((f.raw ?? f).filament_total)}
                    <td>{#if arr.length>1}<span class="chips">{#each arr as n, i (`t-${i}`)}<span class="chip">{(n/1000).toFixed(2)} m</span>{/each}</span>{:else}{cellText(f, col.key)}{/if}</td>
                  {:else}
                    <td>{cellText(f, col.key)}</td>
                  {/if}
                {/each}
              {/if}
            </tr>
          {:else}
            {#if sortedDirs.length === 0}
              <tr><td colspan={COLSPAN} class="empty">{i18n.t('ft.empty')}</td></tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  {#if menu}
    <ContextMenu x={menu.x} y={menu.y} items={items}
      onSelect={(id) => act(id.startsWith('ext:') ? 'file-extension' : `file-${id}`, (signal) => handleMenuSelect(id, signal),
        { root: menu!.ref.root, path: menu!.ref.path, command: id }, 'printer')}
      onClose={() => act('file-close-menu', () => { menu = null; })} />
  {/if}

  <input hidden type="file" multiple />

  <PromptDialog 
    open={renameOpen} 
    title={i18n.t('ft.renameTitle')} 
    initial={renameRef?.path.split('/').pop() ?? ''} 
    confirmLabel={i18n.t('ft.rename')} 
    onSubmit={(v)=>act('file-confirm-rename', () => { if(renameRef) return ops.rename(renameRef,v).catch((e) => setNotice(api, scope, errText(e), printerId)); }, { name: v }, 'printer')}
    onClose={() => act('file-cancel-rename', () => { renameOpen = false; })}
  />
  <ConfirmDialog 
    open={deleteOpen} 
    title={i18n.t('ft.deleteTitle')} 
    message={i18n.t('ft.deleteMessage', { name: deleteRef?.path.split('/').pop() ?? '' })} 
    confirmLabel={i18n.t('ft.delete')} 
    danger 
    onConfirm={() => act('file-confirm-delete', () => { if(deleteRef) return ops.remove(deleteRef).catch((e) => setNotice(api, scope, errText(e), printerId)); }, {}, 'printer')}
    onClose={() => act('file-cancel-delete', () => { deleteOpen = false; })}
  />
  <!-- file-editor / file-viewer (replacement): a contribution takes the whole dialog and is mounted
       only for the duration of a session, not while the table is merely shown. Its UI must live in
       the top layer (<dialog>.showModal()): this card clips in-flow content. -->
  {#if editorByExt}
    <ExtensionPoint point={FILE_TABLE_POINT_IDS.editor} params={editorExtParams} />
  {:else}
    {#key `${editorRef?.path ?? ''}#${editorSeq}`}
      <TextEditorDialog
          open={editorOpen}
          title={editorRef?.path.split('/').pop() ?? ''}
          loading={editorLoading}
          saving={saveBusy}
          content={editorContent}
          filePath={editorRef?.root === 'config' && /\.cfg$/i.test(editorRef.path) ? editorRef.path : undefined}
          tabs={editorTabs.map((tab) => ({ path: tab.ref.path, dirty: tab.content !== tab.saved }))}
          jumpLine={editorJumpLine}
          {macroNames}
          onBufferChange={onEditorBufferChange}
          editorSnapshot={editorTabs.find((tab) => tab.ref.root === editorRef?.root && tab.ref.path === editorRef?.path)?.snapshot}
          onEditorSnapshot={storeEditorSnapshot}
          onSelectTab={selectEditorTab}
          onCloseTab={closeEditorTab}
          onLookupMacro={lookupMacro}
          onMacroSource={macroSource}
          onPeekEdit={editPeek}
          onPeekSave={savePeek}
          onMacroNavigate={navigateToMacro}
          onSaveAll={saveAllEditorTabs}
          readonly={editorReadonly}
          canRestart={editorCanRestart}
          restartKind={editorRestartKind}
          lang={editorLang}
          compareInitially={editorCompareInitially}
          loadBackup={editorRef && configBackupRef(editorRef) ? loadEditorBackup : undefined}
          onSave={handleSave}
          onSaveRestart={saveAndRestart}
          onClose={() => { editorOpen = false; }}
          {actionBridge}
      />
    {/key}
  {/if}
  {#if viewerByExt}
    <ExtensionPoint point={FILE_TABLE_POINT_IDS.viewer} params={viewerExtParams} />
  {:else}
    {#key `${viewerRef?.path ?? ''}#${viewerSeq}`}
      <ImageViewerDialog
        open={viewerOpen}
        title={viewerRef?.path.split('/').pop() ?? ''}
        src={viewerSrc}
        onDownload={viewerRef ? () => { if (viewerRef) ops.download(viewerRef); } : null}
        onClose={() => { viewerOpen = false; }}
        {actionBridge}
      />
    {/key}
  {/if}
</div>

<style>
    .ft-card { 
        display:flex;
        flex-direction:column;
        height:100%;
        min-height:0;
        background:var(--bg-surface);
        border:1px solid var(--border-color);
        border-radius:var(--radius-md);
        box-shadow:var(--shadow-sm);
        overflow:hidden;
    }
    .ft-card.embedded {
        border:0;
        border-radius:0;
        box-shadow:none;
    }
    .ft-card .page-header { 
        margin-bottom:0;
    }
    .ft-toolbar { 
        display:flex;
        align-items:center;
        gap:var(--space-sm);
        padding:var(--space-sm) var(--space-md);
        border-bottom:1px solid var(--border-color);
        flex-shrink:0;
    }
    /* Путь — LTR-фрагмент даже в RTL-интерфейсе (слэши не должны «переворачиваться») */
    .crumbs { 
        direction:ltr;
        display:flex;
        align-items:center;
        gap:var(--space-xs);
        flex-wrap:wrap;
        min-height:28px;
    }
    .crumb { 
        border:none;
        background:transparent;
        color:var(--accent);
        font-family:monospace;
        font-size:var(--font-size-sm);
        cursor:pointer;
        padding:2px var(--space-xs);
        border-radius:var(--radius-sm);
    }
    .notice { 
        color:var(--danger);
        font-size:var(--font-size-sm);
        padding:0 var(--space-md);
        overflow-wrap:anywhere;
    }
    /* The status lives in the table card, outside the modal; wrapping keeps paths usable in RTL and narrow panes. */
    .restart-panel {
        flex: none;
        padding: var(--space-sm) var(--space-md);
        border-block-end: 1px solid var(--border-color);
        background: var(--bg-surface-hover);
        color: var(--text-primary);
        font-size: var(--font-size-sm);
        overflow-wrap: anywhere;
    }
    .restart-panel-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-xs) var(--space-sm); }
    .restart-panel-head code { font-family: monospace; unicode-bidi: isolate; overflow-wrap: anywhere; }
    .restart-panel p { margin-block: var(--space-xs); }
    .restart-actions { display: flex; flex-wrap: wrap; gap: var(--space-xs); margin-block-start: var(--space-xs); }
    .restart-actions .btn { min-height: 36px; padding: var(--space-xs) var(--space-sm); border: 1px solid var(--border-color); border-radius: var(--radius-sm); background: var(--bg-surface); color: var(--text-primary); cursor: pointer; }
    .restart-actions .btn:disabled { opacity: 0.6; cursor: default; }
    .restart-dismiss { border: none; background: transparent; color: var(--accent); cursor: pointer; padding: var(--space-xs); min-height: 36px; }
    .ft-scroll { 
        flex:1;
        min-height:0;
        overflow:auto;
    }
    .ft-table { 
        width:100%;
        border-collapse:collapse;
        font-size:var(--font-size-md);
    }
    .ft-table th { 
        padding:0;
        border-bottom:1px solid var(--border-color);
        position:sticky;
        top:0;
        background:var(--bg-surface);
        text-align:start;
    }
    .th-btn {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
        width: 100%;
        padding: var(--space-sm) var(--space-md);
        border: none;
        background: transparent;
        cursor: pointer;
        color: var(--text-muted);
        font-size: var(--font-size-sm);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        text-align: start;
        min-width: 0;
    }

    .th-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .th-btn.active { 
        color:var(--accent);
    }
    .ft-table td { 
        padding:var(--space-sm) var(--space-md);
        border-bottom:1px solid var(--border-color);
        vertical-align:middle;
    }
    .row-dir,.row-file { 
        cursor:pointer;
    }
    .row-dir:hover td,.row-file:hover td {
        background:var(--bg-surface-hover);
    }
    .row-file.activatable:focus-visible {
        outline:2px solid var(--border-focus);
        outline-offset:-2px;
    }
    /* menuEnabled=false (History): rows do nothing on click, so they must not look clickable —
       no pointer cursor and no hover highlight. */
    .row-dir.inert,.row-file.inert {
        cursor:default;
    }
    .row-dir.inert:hover td,.row-file.inert:hover td {
        background:transparent;
    }
    .td-name .cell,.td-dir .cell { 
        display:flex;
        align-items:center;
        gap:var(--space-sm);
    }
    .td-name .cell { 
        font-family:monospace;
        word-break:keep-all;
    }
    .file-ico { 
        display:flex;
        color:var(--text-muted);
        flex-shrink:0;
    }
    .file-ico.dir { 
        color:var(--accent);
    }
    .empty { 
        color:var(--text-muted);
        text-align:center;
        padding:var(--space-lg);
    }
    .chips { 
        display:inline-flex;
        flex-wrap:wrap;
        gap:4px;
        vertical-align:middle;
    }
    .chip { 
        padding:1px 8px;
        border-radius:999px;
        background:var(--bg-surface-hover-no-override);
        border:1px solid var(--border-color);
        font-size:var(--font-size-sm);
        color:var(--text-secondary);
        white-space:nowrap;
    }
    .dots { 
        display:inline-flex;
        align-items:center;
        gap:4px;
        vertical-align:middle;
    }
    .dot { 
        width:14px;
        height:14px;
        border-radius:50%;
        border:1px solid var(--border-color);
        display:inline-block;
    }
    .td-thumb { 
        width:56px;
    }
    .thumb { 
        display:block;
        width:48px;
        height:48px;
        object-fit:cover;
        border-radius:var(--radius-sm);
        border:1px solid var(--border-color);
        background:var(--bg-surface-hover-no-override);
    }

    /* статус задания / файла */
    .st {
        display:inline-block;
        padding:1px 8px;
        border-radius:999px;
        border:1px solid var(--border-color);
        background:var(--bg-surface-hover-no-override);
        color:var(--text-secondary);
        font-size:var(--font-size-sm);
        white-space:nowrap;
    }
    .st-none { border-color:transparent; background:transparent; color:var(--text-muted); }
    .st-completed,.st-complete {
        color:var(--success);
        border-color:color-mix(in srgb, var(--success) 45%, var(--border-color));
    }
    .st-printing,.st-in_progress {
        color:var(--accent);
        border-color:color-mix(in srgb, var(--accent) 45%, var(--border-color));
    }
    .st-paused,.st-cancelled,.st-interrupted {
        color:var(--warning);
        border-color:color-mix(in srgb, var(--warning) 45%, var(--border-color));
    }
    .st-error,.st-klippy_shutdown,.st-klippy_disconnect,.st-server_exit {
        color:var(--danger);
        border-color:color-mix(in srgb, var(--danger) 45%, var(--border-color));
    }

    .sort-arrow {
        display: inline-flex;
        align-items: center;
        visibility: hidden;
        flex-shrink: 0;
        margin-inline-start: auto;
    }
    .sort-arrow.visible { visibility: visible; }

    .th-btn :global(svg) { flex-shrink: 0; }

    .ft-state {
      display: flex; flex-direction: column; align-items: center; gap: var(--space-sm);
      padding: var(--space-xl); color: var(--text-muted); text-align: center;
    }
    .ft-state-hint { font-size: var(--font-size-sm); color: var(--text-muted); }
</style>
