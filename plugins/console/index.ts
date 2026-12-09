import { defineMpuElement } from '../../plugin-sdk/src/element/define-element';

import ConsolePage from './components/page/ConsolePage.svelte';
import ConsoleWidget from './components/widgets/Console/ConsoleWidget.svelte';
import ConsoleHeaderActions from './components/widgets/Console/ConsoleHeaderActions.svelte';

import terminalIcon from './icons/terminal.svg?raw';

export const pageIcons: Record<string, string> = {
  terminal: terminalIcon,
};

export { openConsole, setupConsoleActions } from './actions';

defineMpuElement('mpu-console-page', ConsolePage);
defineMpuElement('mpu-console-widget', ConsoleWidget);
defineMpuElement('mpu-console-widget-header', ConsoleHeaderActions);