import type { ActionContext, MpuParams } from '../../plugin-sdk/src/types';

/** An optional owner-provided route for discrete controls in shared surfaces. */
export interface UiActionBridge {
  /** Invoke a named owner action for a mounted element and captured callback. */
  invoke(
    element: Element, id: string,
    run: (context: ActionContext | null, signal: AbortSignal | null) => void | Promise<unknown>,
    params?: Readonly<MpuParams>, target?: 'printer' | 'view', titleKey?: string,
  ): Promise<void>;
}

/**
 * Keep shared surfaces usable for plugins that have not installed an action bridge.
 * @param bridge Optional owner action adapter.
 * @param element Control or surface element used to resolve the originating view.
 * @param id Local action ID.
 * @param run Existing shared-component command.
 * @param params Captured string selection.
 * @param target Busy and cancellation scope for the owner action.
 * @param titleKey Localized action title.
 */
export function runUiAction(
  bridge: UiActionBridge | undefined, element: Element | null, id: string,
  run: (context: ActionContext | null, signal: AbortSignal | null) => void | Promise<unknown>,
  params?: Readonly<MpuParams>, target?: 'printer' | 'view', titleKey?: string,
): void {
  if (bridge) {
    // A vanished surface has no owner view and must not run a stale callback directly.
    if (element) void bridge.invoke(element, id, run, params, target, titleKey);
    return;
  }
  void run(null, null);
}
