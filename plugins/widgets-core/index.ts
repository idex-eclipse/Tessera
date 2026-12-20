import { defineMpuElement } from '../../plugin-sdk/src/element/define-element';

/** Migrated widget features register their actions before any surface mounts. */
export { setupWidgetsCoreActions } from './actions';

/** TEMPERATURE */
// Widget
import TemperatureGraphWidget from './temperature/components/widgets/Temperature/TemperatureGraphWidget.svelte';
import TemperatureHeader from './temperature/components/widgets/Temperature/TemperatureHeader.svelte';
defineMpuElement('mpu-widgets-temperature-graph', TemperatureGraphWidget);
defineMpuElement('mpu-widgets-temperature-header', TemperatureHeader);

// Fleet
import FleetTempsPanel from './temperature/components/fleet/TempPanel.svelte';
defineMpuElement('mpu-core-widgets-fleet-temps', FleetTempsPanel);

// Quick access chip
import TemperatureChip from './temperature/components/chips/TemperatureChip.svelte';
import TemperatureChipPicker from './temperature/components/chips/TemperatureChipPicker.svelte';
defineMpuElement('mpu-core-widgets-chip-temperature', TemperatureChip);
defineMpuElement('mpu-core-widgets-chip-temperature-picker', TemperatureChipPicker);

/** MACRO */
//Widget
import MacrosWidget from './macros/components/widgets/Macros/MacrosWidget.svelte';
import MacrosHeader from './macros/components/widgets/Macros/MacrosHeader.svelte';
defineMpuElement('mpu-widgets-macros', MacrosWidget);
defineMpuElement('mpu-widgets-macros-header', MacrosHeader);

// Quick access chip
import MacroChip from './macros/components/chips/MacroChip.svelte';
import MacroChipPicker from './macros/components/chips/MacroChipPicker.svelte';
defineMpuElement('mpu-core-widgets-chip-macro', MacroChip);
defineMpuElement('mpu-core-widgets-chip-macro-picker', MacroChipPicker);


/** TOOLS */
//Widget
import ToolsWidget from './tools/components/widgets/Tools/ToolsWidget.svelte';
import ToolsHeader from './tools/components/widgets/Tools/ToolsHeader.svelte';
defineMpuElement('mpu-widgets-tools', ToolsWidget);
defineMpuElement('mpu-widgets-tools-header', ToolsHeader);

// Quick access chip
import TuningChip from './tools/components/chips/TuningChip.svelte';
import TuningChipPicker from './tools/components/chips/TuningChipPicker.svelte';
defineMpuElement('mpu-core-widgets-chip-tuning', TuningChip);
defineMpuElement('mpu-core-widgets-chip-tuning-picker', TuningChipPicker);

// Fleet
import FleetPositionPanel from './tools/components/fleet/PositionPanel.svelte';
defineMpuElement('mpu-core-widgets-fleet-position', FleetPositionPanel);


/** LIMITS */
//Widget
import LimitsWidget from './limits/components/widgets/Limits/LimitsWidget.svelte';
defineMpuElement('mpu-widgets-limits', LimitsWidget);


/** OUTPUTS */
//Widget
import OutputsWidget from './outputs/components/widgets/Outputs/OutputsWidget.svelte';
defineMpuElement('mpu-widgets-outputs', OutputsWidget);

// Quick access chip
import OutputChip from './outputs/components/chips/OutputChip.svelte';
import OutputChipPicker from './outputs/components/chips/OutputChipPicker.svelte';
defineMpuElement('mpu-core-widgets-chip-output', OutputChip);
defineMpuElement('mpu-core-widgets-chip-output-picker', OutputChipPicker);


/** LEDS */
//Widget
import LedsWidget from './leds/components/widgets/Leds/LedsWidget.svelte';
import LedsHeader from './leds/components/widgets/Leds/LedsHeader.svelte';
defineMpuElement('mpu-widgets-leds', LedsWidget);
defineMpuElement('mpu-widgets-leds-header', LedsHeader);

// Quick access chip
import LedChip from './leds/components/chips/LedChip.svelte';
import LedChipPicker from './leds/components/chips/LedChipPicker.svelte';
defineMpuElement('mpu-core-widgets-chip-led', LedChip);
defineMpuElement('mpu-core-widgets-chip-led-picker', LedChipPicker);

// Fleet
import LedsFleetPanel from './leds/components/fleet/LedsFleetPanel.svelte';
defineMpuElement('mpu-core-widgets-fleet-leds', LedsFleetPanel);


/** CAMERA */
//Widget
import CameraWidget from './camera/components/widgets/Camera/CameraWidget.svelte';
import CameraHeader from './camera/components/widgets/Camera/CameraHeader.svelte';
defineMpuElement('mpu-widgets-camera', CameraWidget);
defineMpuElement('mpu-widgets-camera-header', CameraHeader);
import FleetCameraPanel from './camera/components/fleet/CameraPanel.svelte';
defineMpuElement('mpu-core-widgets-fleet-camera', FleetCameraPanel);
import CameraHealthSection from './camera/components/fleet/CameraHealthSection.svelte';
defineMpuElement('mpu-core-widgets-fleet-camera-health', CameraHealthSection);


/** FILAMENT SENSORS */
//Widget
import FilamentWidget from './filament-sensors/components/widgets/Filament/FilamentWidget.svelte';
defineMpuElement('mpu-widgets-filament', FilamentWidget);

// Fleet Health uses a System extension, while the overlay watches every printer.
import FilamentHealthSection from './filament-sensors/components/fleet/FilamentHealthSection.svelte';
import FilamentMonitor from './filament-sensors/components/overlays/FilamentMonitor.svelte';
defineMpuElement('mpu-core-widgets-fleet-filament-health', FilamentHealthSection);
defineMpuElement('mpu-core-widgets-filament-monitor', FilamentMonitor);

// Quick access chip
import FilamentChip from './filament-sensors/components/chips/FilamentChip.svelte';
import FilamentChipPicker from './filament-sensors/components/chips/FilamentChipPicker.svelte';
defineMpuElement('mpu-core-widgets-chip-filament', FilamentChip);
defineMpuElement('mpu-core-widgets-chip-filament-picker', FilamentChipPicker);


/** JOBS QUEUE */
//Widget
import JobQueueWidget from './job-queue/components/widgets/JobQueue/JobQueueWidget.svelte';
defineMpuElement('mpu-widgets-job-queue', JobQueueWidget);
import JobQueueFleetPanel from './job-queue/components/fleet/JobQueueFleetPanel.svelte';
defineMpuElement('mpu-core-widgets-fleet-job-queue', JobQueueFleetPanel);
