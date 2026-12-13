/**
 * Состояние «открыт ли текстовый редактор».
 *
 * Редактор — модальное окно поверх страницы. Hotkeys плагинов (переключение
 * вкладок, фокус на поиск таблицы и т.п.) не должны срабатывать «сквозь» него.
 * Плагины-потребители читают счётчик через `isEditorOpen()`.
 *
 * Это общий UI-кирпич в plugins/shared, а не канал данных между плагинами:
 * редактор только отмечает факт «я открыт» в собственном модуле.
 */
export const editorUi = $state({ openCount: 0 });

export function isEditorOpen(): boolean {
  return editorUi.openCount > 0;
}

/** Commands exposed to the owner's manifest hotkeys while its modal editor is mounted. */
export type EditorHotkeyAction = 'find' | 'replace' | 'save' | 'help' | 'close' | 'peek' | 'open';

let activeHotkeys: {
  owner: string;
  run: (action: EditorHotkeyAction, event?: KeyboardEvent, signal?: AbortSignal) => void | Promise<void>;
  enabled?: (action: EditorHotkeyAction) => boolean;
} | null = null;

/**
 * Check a mounted editor command before the host consumes its key.
 * @param owner Expected plugin ID.
 * @param action Editor command selected by the binding.
 * @returns Whether the mounted editor can run that command now.
 */
export function canRunEditorHotkey(owner: string, action: EditorHotkeyAction): boolean {
  return activeHotkeys?.owner === owner && (activeHotkeys.enabled?.(action) ?? true);
}

/**
 * Register the current editor's actions without exposing its buffers.
 * @param owner Plugin ID that owns the modal.
 * @param run Callback for a resolved editor command and its optional abort signal.
 * @param enabled Optional synchronous availability predicate.
 * @returns Cleanup function for the mounted dialog.
 */
export function registerEditorHotkeys(
  owner: string, run: (action: EditorHotkeyAction, event?: KeyboardEvent, signal?: AbortSignal) => void | Promise<void>,
  enabled?: (action: EditorHotkeyAction) => boolean,
): () => void {
  const entry = { owner, run, enabled };
  activeHotkeys = entry;
  return () => { if (activeHotkeys === entry) activeHotkeys = null; };
}

/**
 * Dispatch an owner-scoped command after the host has matched a configurable binding.
 * @param owner Plugin ID expected to own the active modal.
 * @param action Editor action to invoke.
 * @param event Original keyboard event for nested peek focus detection.
 * @param signal Abort signal for an Action API invocation.
 * @returns Completion of the mounted editor command, if any.
 */
export function runEditorHotkey(owner: string, action: EditorHotkeyAction, event?: KeyboardEvent, signal?: AbortSignal): void | Promise<void> {
  if (activeHotkeys?.owner === owner) return activeHotkeys.run(action, event, signal);
}
