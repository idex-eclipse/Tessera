import type { ActionContext, ActionResult, MpuParams, PluginApi } from '../../plugin-sdk/src/types';

/** A bundle command has one stable owner ID and one host busy/cancellation scope. */
export interface WidgetCommand { title: string; target: 'printer' | 'view' }
/** A mounted control supplies a callback only for its own host view. */
export interface WidgetActionBinding<Id extends string> {
  id: Id;
  run(context: ActionContext, signal: AbortSignal): unknown;
  enabled?(context: ActionContext): boolean;
  params?: MpuParams;
}
interface Control<Id extends string> extends WidgetActionBinding<Id> { viewId: string }
interface OwnerState<Id extends string> {
  controls: Map<string, Control<Id>>;
  nextToken: number;
  off: Array<() => void>;
}

/** Build the same view-bound Action lifecycle for each Core Widgets feature.
 * @param commands Local command descriptors owned by one feature.
 * @param name Feature name used when setup is missing.
 * @returns Registration, invocation and DOM binding helpers.
 */
export function createWidgetActionSet<const Commands extends Record<string, WidgetCommand>>(commands: Commands, name: string) {
  type Id = Extract<keyof Commands, string>;
  const owners = new WeakMap<PluginApi, OwnerState<Id>>();

  /** Register all stable IDs before the feature's first surface mounts. */
  function setup(api: PluginApi): () => void {
    const owner: OwnerState<Id> = { controls: new Map(), nextToken: 0, off: [] };
    owners.set(api, owner);
    for (const [id, command] of Object.entries(commands) as Array<[Id, WidgetCommand]>) {
      owner.off.push(api.actions.register({
        id, titleKey: command.title, target: command.target,
        isEnabled: context => {
          const control = owner.controls.get(context.params.control ?? '');
          return control?.id === id && control.viewId === context.viewId && control.enabled?.(context) !== false;
        },
        execute: async (context, signal) => {
          // Resolve the token again so an unmounted control cannot run after dispatch.
          const control = owner.controls.get(context.params.control ?? '');
          if (control?.id === id && control.viewId === context.viewId) await control.run(context, signal);
        },
      }));
    }
    return () => {
      owners.delete(api);
      owner.controls.clear();
      for (const off of owner.off) off();
    };
  }

  /** Surface callbacks need their owner's setup generation. */
  function ownerFor(api: PluginApi): OwnerState<Id> {
    const owner = owners.get(api);
    if (!owner) throw new Error(`${name} actions were not set up`);
    return owner;
  }

  /** Attach one control to the exact host-owned surface containing its element. */
  function attach(api: PluginApi, element: Element, binding: WidgetActionBinding<Id>) {
    const owner = ownerFor(api);
    const view = api.actions.view(element);
    const token = String(++owner.nextToken);
    owner.controls.set(token, { ...binding, viewId: view.id });
    api.actions.invalidate();
    return { view, token, remove: () => { owner.controls.delete(token); api.actions.invalidate(); } };
  }

  /** Invoke a local pointer or keyboard command from its mounted surface. */
  function invoke(
    api: PluginApi, element: Element | null, id: Id,
    run: WidgetActionBinding<Id>['run'], params: MpuParams = {},
    enabled?: WidgetActionBinding<Id>['enabled'],
  ): Promise<ActionResult> {
    if (!element) return Promise.resolve('unavailable');
    const control = attach(api, element, { id, run, enabled });
    return control.view.invoke(id, { ...params, control: control.token }).finally(control.remove);
  }

  /** Create Svelte actions that update disabled state from the host registry. */
  function controls(api: PluginApi) {
    function bind<E extends HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(
      element: E, initial: WidgetActionBinding<Id>, eventName: 'click' | 'change',
    ) {
      let binding = initial;
      const attached = attach(api, element, binding);
      const owner = ownerFor(api);
      const params = (): MpuParams => {
        const value: MpuParams = eventName === 'change'
          ? { value: element instanceof HTMLInputElement && element.type === 'checkbox' ? String(element.checked) : element.value }
          : {};
        return { ...binding.params, ...value, control: attached.token };
      };
      const render = () => { element.disabled = !attached.view.state(binding.id, params()).enabled; };
      const fire = () => {
        const previous = eventName === 'change' && element instanceof HTMLInputElement && element.type === 'checkbox'
          ? !element.checked : null;
        void attached.view.invoke(binding.id, params()).then(result => {
          // A rejected printer command must not leave the native checkbox showing an unconfirmed state.
          if (previous !== null && result !== 'done' && element instanceof HTMLInputElement && element.isConnected && element.checked !== previous) {
            element.checked = previous;
          }
        });
      };
      element.addEventListener(eventName, fire);
      const off = api.actions.onChange(render);
      render();
      return {
        update(next: WidgetActionBinding<Id>) {
          binding = next;
          owner.controls.set(attached.token, { ...binding, viewId: attached.view.id });
          api.actions.invalidate();
          render();
        },
        destroy() { off(); element.removeEventListener(eventName, fire); attached.remove(); },
      };
    }
    return {
      button: (element: HTMLButtonElement, binding: WidgetActionBinding<Id>) => bind(element, binding, 'click'),
      change: (element: HTMLInputElement | HTMLSelectElement, binding: WidgetActionBinding<Id>) => bind(element, binding, 'change'),
    };
  }

  return { setup, invoke, controls };
}
