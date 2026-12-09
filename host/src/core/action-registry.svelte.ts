import { SvelteMap } from 'svelte/reactivity';
import type {
  ActionContext, ActionDefinition, ActionHotkey, ActionResult, ActionView,
  MpuParams, PluginActionsApi, PluginApi, PluginManifest,
} from '../../../plugin-sdk/src/types';
import type { LoadedPlugin } from './plugin-loader.svelte';
import { isValidHotkey } from './surfaces';

const localId = /^[a-z][a-z0-9-]*$/;
interface Surface {
  id: string;
  root: Element;
  printer: () => string | null;
}
/** An invocation from a foreign surface carries only its printer, never its view identity. */
interface InvocationSource {
  surface?: Surface;
  element?: Element;
  printerId?: string | null;
  params?: Readonly<MpuParams>;
}
interface Operation {
  definition: ActionDefinition;
  shortcuts: readonly ActionHotkey[];
  running: Map<string, AbortController>;
}
interface ActionDeps {
  createApi(manifest: PluginManifest, actions: PluginActionsApi): PluginApi;
  activePrinter(): string | null;
  page(): string | null;
  applies(owner: string, printer: string): boolean;
  report(api: PluginApi, id: string, printer: string | null, error: unknown): void;
}

/** Walks through shadow hosts so a nested foreign surface cannot borrow its parent's actions. */
function parent(element: Element): Element | null {
  const root = element.getRootNode();
  return element.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
}

const mounts = new WeakMap<Element, Surface>();
const mountOwners = new WeakMap<PluginApi, (surface: Surface) => () => void>();
let nextView = 0;

/** Associates a host-mounted element with a printer resolver; teardown revokes its view. */
export function mountActionSurface(api: PluginApi, root: Element, target?: () => string | null | undefined): () => void {
  // Nested surfaces inherit the enclosing fleet panel's target independently of their owner.
  const printer = () => {
    const explicit = target?.();
    if (explicit !== undefined) return explicit;
    const container = parent(root);
    const enclosing = container && surfaceOf(container);
    return enclosing ? enclosing.printer() : api.printer.id || null;
  };
  const surface = { id: String(++nextView), root, printer };
  mounts.set(root, surface);
  const off = mountOwners.get(api)?.(surface);
  return () => { mounts.delete(root); off?.(); };
}

/** Returns the innermost host-owned surface on either side of a shadow boundary. */
function surfaceOf(element: Element): Surface | undefined {
  for (let node: Element | null = element; node; node = parent(node)) {
    const surface = mounts.get(node);
    if (surface) return surface;
  }
}

/** Hidden retained panels and the background of a modal cannot receive actions. */
function visible(el: Element): boolean {
  if (!el.isConnected) return false;
  // Native visibility checks handle CSS across shadow boundaries in a single layout read.
  if (typeof el.checkVisibility === 'function' && getComputedStyle(el).display !== 'contents') {
    if (!el.checkVisibility({ visibilityProperty: true })) return false;
    for (let node: Element | null = el; node;) {
      if (node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
      const root = node.getRootNode();
      node = root instanceof ShadowRoot ? root.host : null;
    }
    return true;
  }
  for (let node: Element | null = el; node; node = parent(node)) {
    if (node.matches('[hidden], [inert], [aria-hidden="true"]')) return false;
    const css = getComputedStyle(node);
    if (css.display === 'none' || css.visibility === 'hidden') return false;
  }
  return true;
}

/** Creates one registry for a running host, with independently revocable plugin generations. */
export function createActionRegistry(deps: ActionDeps) {
  const owners = new SvelteMap<string, ReturnType<typeof prepare>>();

  function prepare(loaded: LoadedPlugin) {
    const { manifest } = loaded;
    const owner = manifest.id;
    const operations = new SvelteMap<string, Operation>();
    const surfaces = new Set<Surface>();
    const listeners = new Set<() => void>();
    let alive = true;
    let queued = false;
    let cleanup: void | (() => void);

    function notify() {
      if (queued || !alive) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        for (const fn of [...listeners]) {
          try { fn(); } catch (error) { console.warn('[actions] change listener failed', error); }
        }
      });
    }

    function remove(id: string, operation: Operation) {
      if (operations.get(id) !== operation) return;
      operations.delete(id);
      for (const run of operation.running.values()) run.abort();
      notify();
    }

    function register(definition: ActionDefinition, shortcuts: readonly ActionHotkey[] = []) {
      const { id, titleKey, target } = definition;
      if (!alive || typeof id !== 'string' || !localId.test(id) || typeof titleKey !== 'string' || !titleKey ||
          !['app', 'printer', 'view'].includes(target) || typeof definition.execute !== 'function' ||
          (definition.isEnabled !== undefined && typeof definition.isEnabled !== 'function') || operations.has(id)) {
        throw new Error(`[actions] Invalid or duplicate registration: ${owner}:${id}`);
      }
      const used = new Set((manifest.hotkeys ?? []).map(binding => binding.id));
      for (const op of operations.values()) for (const key of op.shortcuts) used.add(key.id);
      for (const key of shortcuts) {
        if (!isValidHotkey(key) || key.action !== id || used.has(key.id)) throw new Error(`[actions] Invalid binding: ${key.id}`);
        used.add(key.id);
      }
      const op: Operation = { definition: { ...definition }, shortcuts: shortcuts.map(key => ({ ...key })), running: new Map() };
      operations.set(id, op);
      notify();
      return () => remove(id, op);
    }

    function resolve(id: string, source: InvocationSource) {
      const op = operations.get(id);
      if (!alive || !op || owners.get(owner)?.api !== api) return;
      const { surface, params = {} } = source;
      if (surface && (!surfaces.has(surface) || !visible(source.element ?? surface.root))) return;
      if (!params || typeof params !== 'object' || Array.isArray(params)) return;
      const selection = { ...params };
      if (!Object.values(selection).every(value => typeof value === 'string')) return;
      const printerId = surface ? surface.printer() : source.printerId ?? null;
      const viewId = surface?.id ?? null;
      const { target } = op.definition;
      if (target === 'printer' && !printerId || target === 'view' && !viewId) return;
      if (printerId && !deps.applies(owner, printerId)) return;
      const ctx: ActionContext = Object.freeze({ printerId, viewId, pageId: deps.page(), params: Object.freeze(selection) });
      const key = (target === 'view' ? viewId : target === 'printer' ? printerId : '') ?? '';
      try {
        if (op.definition.isEnabled && op.definition.isEnabled(ctx) !== true) return;
      } catch (error) { console.warn(`[actions] ${owner}:${id} availability failed`, error); return; }
      return { op, ctx, key };
    }

    // Reserve synchronously: keyboard routing must decide preventDefault before yielding.
    function start(call: NonNullable<ReturnType<typeof resolve>>): Promise<ActionResult> {
      const { op, ctx, key } = call;
      const controller = new AbortController();
      op.running.set(key, controller);
      notify();
      return (async () => {
        try {
          await op.definition.execute(ctx, controller.signal);
          return controller.signal.aborted ? 'cancelled' : 'done';
        } catch (error) {
          if (controller.signal.aborted) return 'cancelled';
          deps.report(api, op.definition.id, ctx.printerId, error);
          return 'failed';
        } finally {
          op.running.delete(key);
          notify();
        }
      })();
    }

    function view(element: Element): ActionView {
      const surface = surfaceOf(element);
      if (!surface || !surfaces.has(surface)) throw new Error(`[actions] Element outside ${owner}`);
      const current = (id: string, params?: Readonly<MpuParams>) =>
        surfaceOf(element) === surface ? resolve(id, { surface, params, element }) : undefined;
      return {
        id: surface.id,
        state(id, params) {
          const call = current(id, params);
          const busy = Boolean(call?.op.running.has(call.key));
          return { enabled: Boolean(call) && !busy, busy };
        },
        invoke(id, params) {
          const call = current(id, params);
          if (!call) return Promise.resolve('unavailable');
          return call.op.running.has(call.key) ? Promise.resolve('busy') : start(call);
        },
      };
    }

    const facade: PluginActionsApi = {
      register, view, invalidate: notify,
      onChange(fn) {
        if (alive) listeners.add(fn);
        return () => { listeners.delete(fn); };
      },
    };
    const api = deps.createApi(manifest, facade);
    mountOwners.set(api, surface => {
      surfaces.add(surface);
      notify();
      return () => {
        surfaces.delete(surface);
        for (const op of operations.values()) {
          if (op.definition.target === 'view') op.running.get(surface.id)?.abort();
        }
        notify();
      };
    });

    function dispose() {
      alive = false;
      mountOwners.delete(api);
      for (const [id, op] of operations) remove(id, op);
      surfaces.clear();
      listeners.clear();
      try { cleanup?.(); } catch (error) { console.warn('[actions] cleanup failed', error); }
    }

    const exports = (loaded.module ?? {}) as Record<string, unknown>;
    for (const decl of Array.isArray(manifest.actions) ? manifest.actions : []) {
      try {
        const run = Object.prototype.hasOwnProperty.call(exports, decl.handler) && exports[decl.handler];
        const check = decl.isEnabled && Object.prototype.hasOwnProperty.call(exports, decl.isEnabled) && exports[decl.isEnabled];
        if (typeof run !== 'function' || decl.isEnabled !== undefined && typeof check !== 'function') throw new Error('Missing action export');
        register({ ...decl, execute: (ctx, signal) => run(api, ctx, signal),
          isEnabled: typeof check === 'function' ? ctx => check(api, ctx) : undefined });
      } catch (error) { console.warn(`[actions] ${owner} invalid manifest action`, decl, error); }
    }
    try {
      if (manifest.setupActions !== undefined) {
        const setup = Object.prototype.hasOwnProperty.call(exports, manifest.setupActions) && exports[manifest.setupActions];
        if (typeof setup !== 'function') throw new Error(`[actions] Missing setup: ${owner}`);
        const result: unknown = setup(api);
        if (result !== undefined && typeof result !== 'function') {
          // Reject asynchronous setup now and consume any later rejection from that module.
          void Promise.resolve(result).catch(error => console.warn(`[actions] ${owner} async setup failed`, error));
          throw new Error('[actions] Setup must be synchronous');
        }
        cleanup = result as void | (() => void);
      }
    } catch (error) { dispose(); throw error; }

    function shortcut(id: string, event: KeyboardEvent) {
      const origin = event.composedPath?.().find(node => node instanceof Element);
      const focused = origin instanceof Element ? surfaceOf(origin) : undefined;
      if (focused && origin instanceof Element && !visible(origin)) return false;
      // A global binding may originate in a different plugin's fleet tile. Carry its printer only.
      const printerId = focused ? focused.printer() : deps.activePrinter();
      const surface = focused && surfaces.has(focused) ? focused : undefined;
      let call = resolve(id, { surface, printerId });
      if (!surface && !call) {
        const candidates = [...surfaces]
          .filter(s => s.printer() === printerId)
          .map(s => resolve(id, { surface: s }))
          .filter(candidate => candidate !== undefined);
        if (candidates.length !== 1) return false;
        call = candidates[0];
      }
      if (!call || call.op.running.has(call.key)) return false;
      event.preventDefault();
      void start(call);
      return true;
    }
    return { api, operations, dispose, shortcut, notify };
  }

  function drop(id: string) {
    const old = owners.get(id);
    owners.delete(id);
    old?.dispose();
  }

  return {
    prepare(loaded: LoadedPlugin) {
      const next = prepare(loaded);
      return () => { drop(loaded.manifest.id); owners.set(loaded.manifest.id, next); };
    },
    drop,
    apiFor: (owner: string) => owners.get(owner)?.api,
    has: (owner: string, id: string) => owners.get(owner)?.operations.has(id) ?? false,
    title: (owner: string, id: string) => owners.get(owner)?.operations.get(id)?.definition.titleKey,
    shortcut: (owner: string, id: string, event: KeyboardEvent) => owners.get(owner)?.shortcut(id, event) ?? false,
    invalidate() { for (const owner of owners.values()) owner.notify(); },
    get bindings() {
      return [...owners].flatMap(([pluginId, owner]) => [...owner.operations.values()].flatMap(op =>
        op.shortcuts.map(contribution => ({ pluginId, contribution }))));
    },
  };
}

/** Host-owned registry shared by the loader, keyboard manager and UI surfaces. */
export type ActionRegistry = ReturnType<typeof createActionRegistry>;
