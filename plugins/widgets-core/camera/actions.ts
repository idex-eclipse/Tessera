import type { PluginApi } from '../../../plugin-sdk/src/types';
import type { UiActionBridge } from '../../shared/action-controls';
import { createWidgetActionSet } from '../action-controls';

/** Camera keeps stable local IDs across its header, viewer, dialogs and Fleet panel. */
const commands = {
  'camera-open-add': { title: 'widgets.camera.add', target: 'view' },
  'camera-open-edit': { title: 'widgets.camera.edit', target: 'view' },
  'camera-ask-delete': { title: 'widgets.camera.delete', target: 'view' },
  'camera-toggle-menu': { title: 'widgets.camera.settings', target: 'view' },
  'camera-close-menu': { title: 'widgets.camera.close', target: 'view' },
  'camera-select-tab': { title: 'widgets.camera.views', target: 'printer' },
  'camera-prev': { title: 'widgets.camera.prevCamera', target: 'printer' },
  'camera-next': { title: 'widgets.camera.nextCamera', target: 'printer' },
  'camera-select': { title: 'widgets.camera.title', target: 'printer' },
  'camera-open-viewer': { title: 'widgets.camera.expand', target: 'view' },
  'camera-close-viewer': { title: 'widgets.camera.close', target: 'view' },
  'camera-close-dialog': { title: 'widgets.camera.cancel', target: 'view' },
  'camera-update-setting': { title: 'widgets.camera.settings', target: 'view' },
  'camera-save': { title: 'widgets.camera.save', target: 'printer' },
  'camera-dialog-confirm': { title: 'widgets.camera.delete', target: 'printer' },
  'camera-dialog-cancel': { title: 'widgets.camera.cancel', target: 'view' },
  'camera-fleet-select': { title: 'widgets.camera.title', target: 'view' },
} as const;

/** Stable local command ID shared by camera surfaces. */
export type CameraActionId = keyof typeof commands;
const camera = createWidgetActionSet(commands, 'Camera');

/** Register Camera operations once for this Core Widgets generation.
 * @param api The owning Core Widgets API.
 * @returns A disposer for the feature's Action registrations.
 */
export const setupCameraActions = camera.setup;
/** Invoke a Camera command from its mounted pointer or keyboard control.
 * @returns The host Action result.
 */
export const invokeCameraAction = camera.invoke;
/** Bind Camera buttons and form controls to their Action availability.
 * @returns Svelte actions for buttons and form changes.
 */
export const cameraControls = camera.controls;

/** Reuse the shared confirmation dialog through Camera's own registry.
 * @param api The owning Core Widgets API.
 * @returns The dialog Action bridge.
 */
export function cameraActionBridge(api: PluginApi): UiActionBridge {
  const ids = { 'dialog-confirm': 'camera-dialog-confirm', 'dialog-cancel': 'camera-dialog-cancel' } as const;
  return { invoke: (element, id, run, params) => {
    const command = ids[id as keyof typeof ids];
    if (!command) throw new Error(`Unknown Camera dialog action: ${id}`);
    return invokeCameraAction(api, element, command, (context, signal) => run(context, signal), { ...params }).then(() => {});
  } };
}
