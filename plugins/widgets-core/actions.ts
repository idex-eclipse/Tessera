import type { PluginApi } from '../../plugin-sdk/src/types';
import { setupCameraActions } from './camera/actions';
import { setupFilamentActions } from './filament-sensors/actions';
import { setupJobQueueActions } from './job-queue/actions';
import { setupLedsActions } from './leds/actions';
import { setupLimitsActions } from './limits/actions';
import { setupMacrosActions } from './macros/actions';
import { setupOutputsActions } from './outputs/actions';
import { setupTemperatureActions } from './temperature/actions';
import { setupToolsActions } from './tools/actions';

/** Register each migrated Core Widgets feature before its surfaces mount.
 * @param api The owning Core Widgets API.
 * @returns A disposer for every feature's registered operations.
 */
export function setupWidgetsCoreActions(api: PluginApi): () => void {
  const offCamera = setupCameraActions(api);
  try {
    const offFilament = setupFilamentActions(api);
    try {
      const offJobQueue = setupJobQueueActions(api);
      try {
        const offLeds = setupLedsActions(api);
        try {
          const offLimits = setupLimitsActions(api);
          try {
            const offMacros = setupMacrosActions(api);
            try {
              const offOutputs = setupOutputsActions(api);
              try {
                const offTemperature = setupTemperatureActions(api);
                try {
                  const offTools = setupToolsActions(api);
                  return () => { offTools(); offTemperature(); offOutputs(); offMacros(); offLimits(); offLeds(); offJobQueue(); offFilament(); offCamera(); };
                } catch (error) {
                  offTemperature();
                  throw error;
                }
              } catch (error) {
                offOutputs();
                throw error;
              }
            } catch (error) {
              offMacros();
              throw error;
            }
          } catch (error) {
            offLimits();
            throw error;
          }
        } catch (error) {
          offLeds();
          throw error;
        }
      } catch (error) {
        offJobQueue();
        throw error;
      }
    } catch (error) {
      offFilament();
      throw error;
    }
  } catch (error) {
    offCamera();
    throw error;
  }
}
