/** Page selection is module state so action shortcuts can follow the active file table. */

export const CONFIG_TABS = ['logs', 'docs', 'config_examples'] as const;
export type ConfigTab = (typeof CONFIG_TABS)[number];

/** The left table is config; the right table shows one secondary root. */
export type ConfigPane = 'left' | 'right';

export const pageUi = $state<{ tab: ConfigTab; pane: ConfigPane }>({
  tab: 'logs',
  pane: 'left',
});

/** Selecting a secondary tab also makes that pane the search target. */
export function setTab(tab: ConfigTab): void {
  pageUi.tab = tab;
  pageUi.pane = 'right';
}

export function setActivePane(pane: ConfigPane): void {
  pageUi.pane = pane;
}

/** Return the currently focused table's search scope. */
export function activeSearchScope(): string {
  return pageUi.pane === 'right' ? `page:${pageUi.tab}` : 'page:config';
}
