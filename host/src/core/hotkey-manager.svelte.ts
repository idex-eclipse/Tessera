import type { PluginApi } from '../../../plugin-sdk/src/types';

import {
  analyzeHotkeys,
  actionComboPolicy,
  eventMatches,
  hasCommandModifier,
  type HotkeyAnalysis,
  type HotkeyEntry,
  type HotkeyBinding,
  type HotkeyConflict,
  hotkeyKey,
  parseCombo,
} from './hotkeys';
import type { HotkeyScope } from '../../../plugin-sdk/src/types';
import { HOST_HOTKEY_OWNER, type HostHotkey } from './host-hotkeys';
import type { RegisteredHotkey, RegisteredPage } from './surfaces';
import type { Route } from './router.svelte.ts';

/**
 * Modular Printer UI v2
 * Hotkey manager.
 *
 * Хост-инфраструктура: слушает keydown и вызывает обработчики плагинов.
 * Не шина: плагины друг с другом не общаются, хост лишь сопоставляет
 * комбинацию с декларацией манифеста (manifest.hotkeys) и вызывает
 * экспорт entry-модуля плагина-владельца.
 *
 * Области действия:
 * - global    — на любых поверхностях;
 * - dashboard — только когда открыт dashboard;
 * - plugin    — только на странице плагина-владельца.
 * Пока открыт fleet-drawer (он перекрывает main), dashboard/plugin-вклады
 * не срабатывают — активны только global.
 *
 * Конфликты разрешает analyzeHotkeys (см. hotkeys.ts): отключаются все
 * стороны конфликта, хост пишет предупреждение.
 */

export type HotkeyHandlerFn = (api: PluginApi, event: KeyboardEvent) => unknown;

export interface HotkeyManagerDeps {
  registry: {
    getHotkeys(): RegisteredHotkey[];
    getPages(): RegisteredPage[];
  };
  actions?: Pick<import('./action-registry.svelte').ActionRegistry, 'has' | 'title' | 'bindings' | 'shortcut'>;
  getRoute(): Route;
  /** Экспорт entry-модуля плагина по имени (loader.getModule). */
  getModule(pluginId: string): unknown;
  getApi(pluginId: string): PluginApi | null;
  /** Применим ли плагин к активному принтеру (scope printerIds). */
  appliesToActivePrinter(pluginId: string): boolean;
  /** true — поверх main открыт fleet-drawer. */
  isFleetOpen?(): boolean;
  /**
   * Переопределения пользователя (device-global): `${pluginId}:${id}` → новая
   * комбинация или null (отключено). Читается реактивно (settings.ui).
   */
  getOverrides?(): Record<string, string | null>;
  /**
   * Смонтирован ли сейчас вклад плагина в чужую точку расширения: его hotkeys
   * со scope 'plugin' работают и там (хоткеи владельца страницы приоритетнее —
   * они раньше в порядке регистрации).
   */
  isExtensionMounted?(pluginId: string): boolean;
  /** Хостовые hotkeys (навигация). Конфликтуют с плагинными по общим правилам. */
  hostHotkeys?: readonly HostHotkey[];
  /** Подписка на keydown; по умолчанию window. */
  target?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  warn?(message: string, detail?: unknown): void;
}

/** Строка списка горячих клавиш для Settings / About. */
export interface HotkeyItem {
  /** Ключ переопределения: `${pluginId}:${id}`. */
  key: string;
  pluginId: string;
  id: string;
  scope: HotkeyScope;
  titleKey?: string;
  /** Комбинация из манифеста / хоста. */
  defaultKeys: string | null;
  action?: string;
  /** Действующая комбинация (с учётом переопределения); null — отключена пользователем. */
  keys: string | null;
  /** Каноничная запись действующей комбинации. */
  canonical: string | null;
  customized: boolean;
  userDisabled: boolean;
  /** Реально срабатывает (не отключена пользователем и не в конфликте). */
  enabled: boolean;
  /** Кто делит комбинацию в конфликте: "pluginId/id". */
  conflictsWith: string[];
}

export type HotkeyManager = ReturnType<typeof createHotkeyManager>;

function isEditableTarget(event: KeyboardEvent): boolean {
  const raw = (typeof event.composedPath === 'function' ? event.composedPath()[0] : null) ?? event.target;
  const el = raw as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

function conflictSignature(c: HotkeyConflict): string {
  const members = c.members.map((m) => `${m.pluginId}/${m.id}(${m.scope})`).sort();
  return `${c.canonical}|${members.join(',')}`;
}

export function createHotkeyManager(deps: HotkeyManagerDeps) {
  const warn = deps.warn ?? ((message, detail) => console.warn(message, detail));

  const hostByKey = new Map((deps.hostHotkeys ?? []).map((h) => [h.id, h]));

  const hostEntries: HotkeyEntry[] = (deps.hostHotkeys ?? []).map((h) => ({
    pluginId: HOST_HOTKEY_OWNER,
    contribution: {
      id: h.id,
      keys: h.keys,
      scope: 'global',
      handler: h.id,
      titleKey: h.titleKey,
      allowInInputs: h.allowInInputs,
    },
  }));

  // Плагин не может выдать себя за хост: его вклады с владельцем '@host' отбрасываются.
  const baseEntries: HotkeyEntry[] = $derived([
    ...hostEntries,
    ...[...deps.registry.getHotkeys(), ...(deps.actions?.bindings ?? [])].filter(h =>
      h.pluginId !== HOST_HOTKEY_OWNER && (!h.contribution.action || deps.actions?.has(h.pluginId, h.contribution.action))),

  ]);

  /**
   * Действующие записи: переопределение пользователя заменяет keys,
   * null исключает запись. Некорректное переопределение игнорируется.
   */
  const effectiveEntries: HotkeyEntry[] = $derived.by(() => {
    const overrides = deps.getOverrides?.() ?? {};
    const out: HotkeyEntry[] = [];
    for (const entry of baseEntries) {
      const override = overrides[hotkeyKey(entry.pluginId, entry.contribution.id)];
      if (override === null) continue;
      if (typeof override === 'string' && (!entry.contribution.action || actionComboPolicy(override) !== 'blocked') && parseCombo(override)) {
        out.push({ ...entry, contribution: { ...entry.contribution, keys: override } });
      } else if (entry.contribution.keys) {
        out.push(entry);
      }
    }
    return out;
  });

  const analysis: HotkeyAnalysis = $derived(analyzeHotkeys(effectiveEntries));

  const items: HotkeyItem[] = $derived.by(() => {
    const overrides = deps.getOverrides?.() ?? {};
    return baseEntries.map((entry) => {
      const { id, scope, titleKey, keys: defaultKeys } = entry.contribution;
      const key = hotkeyKey(entry.pluginId, id);
      const override = overrides[key];
      const userDisabled = override === null;
      const validOverride = typeof override === 'string' && (!entry.contribution.action || actionComboPolicy(override) !== 'blocked') && parseCombo(override) !== null;

      const binding = analysis.bindings.find(
        (b) => b.pluginId === entry.pluginId && b.contribution.id === id,
      );
      const conflict = analysis.conflicts.find((c) =>
        c.members.some((m) => m.pluginId === entry.pluginId && m.id === id),
      );

      return {
        key,
        pluginId: entry.pluginId,
        id,
        scope,
        titleKey: titleKey ?? (entry.contribution.action && deps.actions?.title(entry.pluginId, entry.contribution.action)),
        action: entry.contribution.action,
        defaultKeys: defaultKeys ?? null,
        keys: userDisabled ? null : validOverride ? override : defaultKeys ?? null,
        canonical: binding?.canonical ?? null,
        customized: userDisabled || validOverride,
        userDisabled,
        enabled: Boolean(binding?.enabled),
        conflictsWith: (conflict?.members ?? [])
          .filter((m) => !(m.pluginId === entry.pluginId && m.id === id))
          .map((m) => `${m.pluginId}/${m.id}`),
      };
    });
  });

  const warnedConflicts = new Set<string>();
  const warnedHandlers = new Set<string>();
  let suspended = false;

  function pageOwner(pageId: string): string | undefined {
    return deps.registry.getPages().find((p) => p.contribution.id === pageId)?.pluginId;
  }

  function editorOwner(event: KeyboardEvent): string | null {
    // The composed path retains the owner marker even when Svelte renders into a shadow root.
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const node of path) {
      if (!node || typeof node !== 'object' || !('dataset' in node)) continue;
      const owner = (node as HTMLElement).dataset?.hotkeyEditorOwner;
      if (owner) return owner;
    }
    return null;
  }

  function isInScope(binding: HotkeyBinding, owner: string | null): boolean {
    const scope = binding.contribution.scope;
    // Modal editors keep page and host navigation keys out of their input surface.
    if (owner) {
      // A persistent editor can stay open after navigation, so its owner marker defines its scope.
      return binding.pluginId === owner && Boolean(binding.contribution.when) && !deps.isFleetOpen?.();
    }
    if (binding.contribution.when === 'editor') return false;
    if (scope === 'global') return true;
    if (deps.isFleetOpen?.()) return false;

    const route = deps.getRoute();
    if (scope === 'dashboard') return route.kind === 'dashboard';
    if (route.kind === 'plugin-page' && pageOwner(route.pageId) === binding.pluginId) return true;
    return deps.isExtensionMounted?.(binding.pluginId) ?? false;
  }

  function resolveHandler(binding: HotkeyBinding): HotkeyHandlerFn | null {
    const name = binding.contribution.handler;
    if (!name) return null;
    const fn = (deps.getModule(binding.pluginId) as Record<string, unknown> | null | undefined)?.[name];
    if (typeof fn === 'function') return fn as HotkeyHandlerFn;

    const key = `${binding.pluginId}/${binding.contribution.id}`;
    if (!warnedHandlers.has(key)) {
      warnedHandlers.add(key);
      warn(`[hotkeys] ${binding.pluginId}: handler export "${name}" not found; hotkey "${binding.contribution.id}" ignored`);
    }
    return null;
  }

  /** Обработчик keydown. Возвращает true, если комбинация была обработана. */
  function handleKeydown(event: KeyboardEvent, editorCapture = false): boolean {
    if (suspended) return false;
    if (event.defaultPrevented || event.repeat || event.isComposing) return false;

    const editable = isEditableTarget(event);
    const owner = editorOwner(event);

    if (event.getModifierState?.('AltGraph') || ['Dead', 'Process'].includes(event.key)) return false;
    const route = deps.getRoute();
    const pagePlugin = route.kind === 'plugin-page' ? pageOwner(route.pageId) : null;
    const path = event.composedPath?.() ?? [];
    const element = typeof Element === 'undefined' ? undefined : path.find(node => node instanceof Element) as Element | undefined;
    const modal = typeof document === 'undefined' ? null : [...document.querySelectorAll<HTMLElement>('dialog[open], [aria-modal="true"]')].reverse()
      .find(el => el.getClientRects().length > 0);
    const candidates = analysis.bindings.filter(binding => {
      if (!binding.enabled || !eventMatches(event, binding.combo) || !isInScope(binding, owner)) return false;
      if (editorCapture !== (owner !== null && Boolean(binding.contribution.when))) return false;
      const isAction = Boolean(binding.contribution.action);
      if (editable && !(binding.contribution.allowInInputs ?? (!isAction && hasCommandModifier(binding.combo)))) return false;
      if (isAction && (element?.closest('[inert]') || modal && (!path.includes(modal) || !owner) ||
          element?.closest('button, [role="button"]') && ['Enter', ' '].includes(event.key))) return false;
      // For actions the registry checks the actual target, which may be another fleet printer.
      return isAction || binding.pluginId === HOST_HOTKEY_OWNER || deps.appliesToActivePrinter(binding.pluginId);
    });
    // Mounted plugins can overlap despite being disjoint in the static scope matrix.
    let selected = candidates;
    if (candidates.length > 1) {
      selected = candidates.filter(b => b.pluginId === pagePlugin);
      if (!selected.length) {
        const focused = path.find(node => typeof HTMLElement !== 'undefined' && node instanceof HTMLElement &&
          'api' in node) as (HTMLElement & { api?: PluginApi }) | undefined;
        selected = candidates.filter(b => b.pluginId === focused?.api?.pluginId);
      }
      if (selected.length !== 1) return false;
    }
    for (const binding of selected) {
      if (binding.contribution.action) return deps.actions?.shortcut(binding.pluginId, binding.contribution.action, event) ?? false;
      if (binding.pluginId === HOST_HOTKEY_OWNER) {
        const host = hostByKey.get(binding.contribution.id);
        if (!host) continue;
        if (host.when && !host.when()) continue;
        event.preventDefault();
        try {
          host.run(event);
        } catch (error) {
          reportHandlerError(binding, error);
        }
        return true;
      }

      if (!deps.appliesToActivePrinter(binding.pluginId)) continue;

      const handler = resolveHandler(binding);
      const api = deps.getApi(binding.pluginId);
      if (!handler || !api) continue;

      event.preventDefault();
      try {
        const result = handler(api, event);
        if (result && typeof (result as Promise<unknown>).catch === 'function') {
          (result as Promise<unknown>).catch((error) => reportHandlerError(binding, error));
        }
      } catch (error) {
        reportHandlerError(binding, error);
      }
      return true;
    }
    return false;
  }

  function reportHandlerError(binding: HotkeyBinding, error: unknown): void {
    warn(`[hotkeys] ${binding.pluginId}/${binding.contribution.id} handler failed`, error);
  }

  /** Предупреждает о новых конфликтах (по одному разу на конфликт). */
  function checkConflicts(): void {
    const conflicts = analysis.conflicts;
    const current = new Set<string>();
    for (const conflict of conflicts) {
      const signature = conflictSignature(conflict);
      current.add(signature);
      if (warnedConflicts.has(signature)) continue;
      warnedConflicts.add(signature);

      const who = conflict.members.map((m) => `${m.pluginId}/${m.id} [${m.scope}]`).join(', ');
      warn(`[hotkeys] Conflict on "${conflict.canonical}": ${who}. All of them are disabled.`);
    }
    // Разрешившиеся конфликты забываем: при повторном возникновении предупредим снова.
    for (const signature of warnedConflicts) {
      if (!current.has(signature)) warnedConflicts.delete(signature);
    }
  }

  /** Подключает слушатель и слежение за конфликтами. Возвращает stop. */
  function start(): () => void {
    const target = deps.target ?? window;
    // Contextual commands run before CodeMirror's keymap so user reassignments can override editing keys.
    const editorListener = (event: Event) => {
      handleKeydown(event as KeyboardEvent, true);
    };
    const listener = (event: Event) => {
      handleKeydown(event as KeyboardEvent);
    };
    target.addEventListener('keydown', editorListener, true);
    target.addEventListener('keydown', listener);

    checkConflicts();
    const stopEffects = $effect.root(() => {
      $effect(() => {
        checkConflicts();
      });
    });

    return () => {
      target.removeEventListener('keydown', editorListener, true);
      target.removeEventListener('keydown', listener);
      stopEffects();
    };
  }

  return {
    start,
    handleKeydown,
    checkConflicts,
    /** Previews reassignment with the same scope and conflict rules used for dispatch. */
    previewConflicts(key: string, keys: string): string[] {
      const matches = (entry: HotkeyEntry) => hotkeyKey(entry.pluginId, entry.contribution.id) === key;
      const entry = baseEntries.find(matches);
      if (!entry) return [];
      const candidate = { ...entry, contribution: { ...entry.contribution, keys } };
      const preview = analyzeHotkeys([...effectiveEntries.filter(other => !matches(other)), candidate]);
      const conflict = preview.conflicts.find(group =>
        group.members.some(member => hotkeyKey(member.pluginId, member.id) === key));
      return (conflict?.members ?? [])
        .filter(member => hotkeyKey(member.pluginId, member.id) !== key)
        .map(member => `${member.pluginId}/${member.id}`);
    },
    /**
     * Приостанавливает срабатывание хоткеев (запись новой комбинации в Settings).
     * Возвращает функцию возобновления.
     */
    suspend(): () => void {
      suspended = true;
      return () => {
        suspended = false;
      };
    },
    /** Все биндинги (включая отключённые из-за конфликтов). */
    get bindings(): HotkeyBinding[] {
      return analysis.bindings;
    },
    /** Все хоткеи (хост + плагины) с состоянием: для Settings. */
    get items(): HotkeyItem[] {
      return items;
    },
    get conflicts(): HotkeyConflict[] {
      return analysis.conflicts;
    },
  };
}
