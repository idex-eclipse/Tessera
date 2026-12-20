import type { ActionContext, ActionDefinition, ActionView, MpuParams, PluginApi } from '../../../../../plugin-sdk/src/types';
import { setupLedsActions } from '../../actions';

/** Mount the LED registry against one test surface and its chosen printer.
 * @param printer Current printer of the simulated surface.
 * @returns A fake Action host and setup helper.
 */
export function fakeLedsActions(printer: () => string) {
  const definitions = new Map<string, ActionDefinition>();
  const listeners = new Set<() => void>();
  const running = new Set<string>();
  const context = (params: Readonly<MpuParams> = {}): ActionContext => ({
    printerId: printer(), pageId: null, viewId: 'led-test-view', params,
  });
  const notify = () => { for (const listener of listeners) listener(); };
  const view: ActionView = {
    id: 'led-test-view',
    state(id, params) {
      const enabled = definitions.get(id)?.isEnabled?.(context(params)) === true && !running.has(id);
      return { enabled, busy: running.has(id) };
    },
    async invoke(id, params) {
      const definition = definitions.get(id);
      if (!definition?.isEnabled?.(context(params))) return 'unavailable';
      if (running.has(id)) return 'busy';
      const captured = context(params);
      running.add(id);
      notify();
      try { await definition.execute(captured, new AbortController().signal); return 'done'; }
      catch { return 'failed'; }
      finally { running.delete(id); notify(); }
    },
  };
  const actions = {
    register(definition: ActionDefinition) {
      definitions.set(definition.id, definition);
      notify();
      return () => { definitions.delete(definition.id); notify(); };
    },
    view: () => view,
    invalidate: notify,
    onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  return {
    actions,
    definitions,
    setup(api: PluginApi) { return setupLedsActions(api); },
  };
}
