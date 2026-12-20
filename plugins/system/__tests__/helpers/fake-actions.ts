import type { ActionContext, ActionDefinition, PluginApi, PluginActionsApi } from '../../../../plugin-sdk/src/types';
import { setupSystemActions } from '../../actions';

/** Exercise component gestures through real System registrations in isolated DOM tests. */
export function attachSystemTestActions(api: PluginApi, printerId: string): () => void {
  const definitions = new Map<string, ActionDefinition>();
  const actions: PluginActionsApi = {
    register(definition) {
      if (definitions.has(definition.id)) throw new Error(`Duplicate test action: ${definition.id}`);
      definitions.set(definition.id, definition);
      return () => { definitions.delete(definition.id); };
    },
    view() {
      const state = (id: string, params: Readonly<Record<string, string>> = {}) => {
        const definition = definitions.get(id);
        const context: ActionContext = { printerId, pageId: null, viewId: 'test-view', params };
        return { definition, context, enabled: Boolean(definition && (!definition.isEnabled || definition.isEnabled(context))) };
      };
      return {
        id: 'test-view',
        state(id, params) { return { enabled: state(id, params).enabled, busy: false }; },
        async invoke(id, params) {
          const current = state(id, params);
          if (!current.enabled || !current.definition) return 'unavailable';
          await current.definition.execute(current.context, new AbortController().signal);
          return 'done';
        },
      };
    },
    invalidate() {},
    onChange() { return () => {}; },
  };
  Object.assign(api, { actions });
  return setupSystemActions(api);
}
