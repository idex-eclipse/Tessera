import { actionComboPolicy, HOTKEY_SCOPES, parseCombo } from './hotkeys';
import type {
  BannerContribution,
  ChipContribution,
  CollapsedBannerContribution,
  ExtensionContribution,
  ExtensionPointDecl,
  HotkeyContribution,
  OverlayContribution,
  PageContribution,
  PluginManifest,
  PrinterPanelContribution,
  RightPanelContribution,
  WidgetContribution,
} from '../../../plugin-sdk/src/types';

/**
 * Единая модель вкладов плагинов (surfaces).
 *
 * Один источник правды для реестра, загрузчика и компонентов хоста:
 * - SURFACE_KINDS — множественные поверхности (список вкладов на плагин);
 * - SURFACE_SPECS — валидатор и метка для логов каждого вида;
 * - SINGLETON_SURFACES — уникальные слоты (сейчас только rightPanel).
 *
 * Чтобы добавить новый вид поверхности: тип в plugin-sdk, поле в
 * PluginManifest, запись в SurfaceContributionMap + SURFACE_SPECS.
 */

/** Вклад + плагин-владелец. Общая форма записи реестра для всех поверхностей. */
export interface RegisteredContribution<C> {
  pluginId: string;
  contribution: C;
}

/** Множественные поверхности: ключ = поле манифеста. */
export interface SurfaceContributionMap {
  pages: PageContribution;
  widgets: WidgetContribution;
  overlays: OverlayContribution;
  banners: BannerContribution;
  collapsedBanners: CollapsedBannerContribution;
  chips: ChipContribution;
  printerPanels: PrinterPanelContribution;
  hotkeys: HotkeyContribution;
  extensionPoints: ExtensionPointDecl;
  extensions: ExtensionContribution;
}

/** Уникальные поверхности: ключ = поле манифеста. */
export interface SingletonSurfaceContributionMap {
  rightPanel: RightPanelContribution;
}

export type SurfaceKind = keyof SurfaceContributionMap;
export type SingletonSurfaceKind = keyof SingletonSurfaceContributionMap;

export type Registered<K extends SurfaceKind> = RegisteredContribution<SurfaceContributionMap[K]>;
export type RegisteredSingleton<K extends SingletonSurfaceKind> =
  RegisteredContribution<SingletonSurfaceContributionMap[K]>;

export type RegisteredPage = Registered<'pages'>;
export type RegisteredWidget = Registered<'widgets'>;
export type RegisteredOverlay = Registered<'overlays'>;
export type RegisteredBanner = Registered<'banners'>;
export type RegisteredCollapsedBanner = Registered<'collapsedBanners'>;
export type RegisteredChip = Registered<'chips'>;
export type RegisteredPrinterPanel = Registered<'printerPanels'>;
export type RegisteredHotkey = Registered<'hotkeys'>;
export type RegisteredExtensionPoint = Registered<'extensionPoints'>;
export type RegisteredExtension = Registered<'extensions'>;
export type RegisteredRightPanel = RegisteredSingleton<'rightPanel'>;

/** Порядок = порядок регистрации/санитайза. */
export const SURFACE_KINDS = [
  'pages',
  'widgets',
  'overlays',
  'banners',
  'collapsedBanners',
  'chips',
  'printerPanels',
  'hotkeys',
  'extensionPoints',
  'extensions',
] as const satisfies readonly SurfaceKind[];

export const SINGLETON_SURFACES = ['rightPanel'] as const satisfies readonly SingletonSurfaceKind[];

/** Плагин-владелец уникального слота rightPanel (решение L). */
export const RIGHT_PANEL_OWNER_PLUGIN_ID = '@core/system';

/** Вклады, у которых контракт — «Custom Element по тегу» без доп. полей. */
export interface SurfaceSpec {
  /** Метка для предупреждений загрузчика: `invalid <label> contribution`. */
  label: string;
  /**
   * Структурная проверка вклада. Отсутствует у pages/widgets: они допускают
   * legacy-форму `component` и проверяются после normalizeContribs.
   */
  validate?: (value: unknown) => boolean;
  /** Плагин с такими вкладами активируется loader'ом eagerly на старте. */
  persistent: boolean;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function hasStrings(value: unknown, keys: readonly string[]): boolean {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return keys.every((key) => isNonEmptyString(record[key]));
}

const ID_AND_ELEMENT = ['id', 'element'] as const;

/** Validates both JSON bindings and bindings supplied by runtime registrations. */
export function isValidHotkey(value: unknown): boolean {
  if (!hasStrings(value, ['id'])) return false;
  const entry = value as Record<string, unknown>;
  if ('action' in entry) {
    const localId = /^[a-z][a-z0-9-]*$/;
    if (!isNonEmptyString(entry.action) || !localId.test(entry.action) || !localId.test(String(entry.id)) ||
        entry.handler !== undefined || entry.keys !== undefined && actionComboPolicy(entry.keys) === 'blocked') return false;
  } else if (!hasStrings(value, ['keys', 'handler']) || !parseCombo(entry.keys)) return false;
  const h = value as { scope?: unknown; keys: string; allowInInputs?: unknown; when?: unknown };
  return (
    typeof h.scope === 'string' &&
    (HOTKEY_SCOPES as readonly string[]).includes(h.scope) &&
    (h.allowInInputs === undefined || typeof h.allowInInputs === 'boolean') &&
    (h.when === undefined || ((h.when === 'editor' || h.when === 'page-or-editor') && h.scope === 'plugin'))
  );
}

const EXTENSION_KINDS = ['tab', 'panel', 'element', 'action'] as const;
const EXTENSION_MODES = ['append', 'alternative', 'replacement'] as const;

/** id точки/вклада входит в адреса `<plugin>#<point>` и `<plugin>/<id>`. */
const LOCAL_ID = /^[^#/]+$/;

function isPositiveInt(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** Fleet panel defaults remain manifest data; grid-specific bounds are applied by the layout engine. */
function isValidPrinterPanel(value: unknown): boolean {
  if (!hasStrings(value, ID_AND_ELEMENT)) return false;
  const panel = value as Record<string, unknown>;
  if (panel.defaultSize === undefined) return true;
  if (!panel.defaultSize || typeof panel.defaultSize !== 'object') return false;
  const size = panel.defaultSize as Record<string, unknown>;
  return isPositiveInt(size.w) && isPositiveInt(size.h);
}

function isValidExtensionPoint(value: unknown): boolean {
  if (!hasStrings(value, ['id', 'kind'])) return false;
  const p = value as Record<string, unknown>;
  if (!LOCAL_ID.test(p.id as string)) return false;
  if (!(EXTENSION_KINDS as readonly unknown[]).includes(p.kind)) return false;
  const mode = p.mode ?? 'append';
  if (!(EXTENSION_MODES as readonly unknown[]).includes(mode)) return false;
  // action — команда без UI: заменять или выбирать нечего
  if (p.kind === 'action' && mode !== 'append') return false;
  if (!isPositiveInt(p.version)) return false;
  if (p.max !== undefined && (mode !== 'append' || !isPositiveInt(p.max))) return false;
  if (p.default !== undefined && (mode !== 'alternative' || (p.default !== 'extension' && p.default !== 'original'))) {
    return false;
  }
  return p.titleKey === undefined || isNonEmptyString(p.titleKey);
}

function isValidExtension(value: unknown): boolean {
  if (!hasStrings(value, ['point', 'kind', 'id', 'titleKey'])) return false;
  const e = value as Record<string, unknown>;
  if (!LOCAL_ID.test(e.id as string) || !/^[^#]+#[^#/]+$/.test(e.point as string)) return false;
  if (!(EXTENSION_KINDS as readonly unknown[]).includes(e.kind)) return false;
  if (!isPositiveInt(e.version)) return false;
  if (e.kind === 'action' ? !isNonEmptyString(e.handler) : !isNonEmptyString(e.element)) return false;
  if (e.headerElement !== undefined && (e.kind !== 'panel' || !isNonEmptyString(e.headerElement))) return false;
  if (e.available !== undefined && !isNonEmptyString(e.available)) return false;
  return e.order === undefined || (typeof e.order === 'number' && Number.isFinite(e.order));
}

export const SURFACE_SPECS: Record<SurfaceKind, SurfaceSpec> = {
  pages: { label: 'page', persistent: false },
  widgets: { label: 'widget', persistent: false },
  overlays: {
    label: 'overlay',
    validate: (v) => hasStrings(v, ID_AND_ELEMENT),
    persistent: true,
  },
  banners: {
    label: 'banner',
    validate: (v) => hasStrings(v, ID_AND_ELEMENT),
    persistent: true,
  },
  collapsedBanners: {
    label: 'collapsedBanner',
    validate: (v) => hasStrings(v, ['id', 'banner', 'element']),
    persistent: true,
  },
  chips: {
    label: 'chip',
    validate: (v) => hasStrings(v, ['type', 'provider', 'titleKey', 'element', 'pickerElement']),
    persistent: true,
  },
  printerPanels: {
    label: 'printerPanel',
    validate: isValidPrinterPanel,
    persistent: true,
  },
  hotkeys: {
    label: 'hotkey',
    validate: isValidHotkey,
    persistent: true,
  },
  extensionPoints: {
    label: 'extensionPoint',
    validate: isValidExtensionPoint,
    persistent: false,
  },
  extensions: {
    label: 'extension',
    validate: isValidExtension,
    persistent: false,
  },
};

export const SINGLETON_SPECS: Record<SingletonSurfaceKind, SurfaceSpec> = {
  rightPanel: {
    label: 'rightPanel',
    validate: (v) => hasStrings(v, ID_AND_ELEMENT),
    persistent: true,
  },
};

/** Список вкладов вида `kind` из манифеста (пустой массив, если нет). */
export function contributionsOf<K extends SurfaceKind>(
  manifest: PluginManifest,
  kind: K,
): SurfaceContributionMap[K][] {
  return (manifest[kind] ?? []) as SurfaceContributionMap[K][];
}

/** Есть ли у манифеста постоянные поверхности (требуют eager-активации). */
export function hasPersistentSurfaces(manifest: PluginManifest): boolean {
  return (
    SURFACE_KINDS.some(
      (kind) => SURFACE_SPECS[kind].persistent && contributionsOf(manifest, kind).length > 0,
    ) || SINGLETON_SURFACES.some((kind) => Boolean(manifest[kind]))
  );
}
