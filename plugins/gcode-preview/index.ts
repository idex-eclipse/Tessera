import { defineMpuElement } from '../../plugin-sdk/src/element/define-element';

import GCodePreviewPage from './components/page/GCodePreviewPage.svelte';
import GCodePreviewWidget from './components/widgets/GCodePreview/GCodePreviewWidget.svelte';
import GcodePreviewHeaderActions from './components/widgets/GCodePreview/GCodePreviewHeaderActions.svelte';

import cubeIcon from './icons/cube.svg?raw';

export const pageIcons: Record<string, string> = {
  cube: cubeIcon,
};

export { openPreview, setupPreviewActions } from './actions';

defineMpuElement('mpu-gcode-preview-page', GCodePreviewPage);
defineMpuElement('mpu-gcode-preview-widget', GCodePreviewWidget);
defineMpuElement('mpu-gcode-preview-header', GcodePreviewHeaderActions);
