import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ commit: vi.fn(), directSet: vi.fn() }));

vi.mock('../../../../plugin-sdk/src/svelte/index', async () => ({
  useWidget: () => ({ printer: { id: 'target' } }),
  useI18n: () => ({ t: (key: string) => key }),
  ExtensionPoint: (await import('../../leds/__tests__/ext-point-stub.svelte')).default,
}));
vi.mock('../data/use-limits.svelte.ts', () => ({
  useLimits: () => ({
    meta: { ready: true, defaults: { velocity: 200, accel: 3000, scv: 5, mcr: 0.5 } },
    limits: { velocity: 100, accel: 2000, scv: 2, mcr: 0.3 },
    setLimit: state.directSet,
  }),
}));
vi.mock('../actions', () => ({
  createLimitCommitter: () => ({ commit: state.commit, dispose: () => {} }),
  invokeLimitsAction: vi.fn(),
}));
vi.mock('../../../shared/klippy-state/use-klippy-state.svelte', () => ({
  useKlippyState: () => ({ ready: true }),
}));
vi.mock('../../../shared/accordion/use-accordion-state.svelte.ts', () => ({
  useAccordionState: () => ({ isOpen: () => true, toggle: vi.fn() }),
}));
vi.mock('../../../shared/accordion/SectionAccordion.svelte', async () => ({
  default: (await import('./section-stub.svelte')).default,
}));
vi.mock('../../../shared/responsive/observe-widget-box', () => ({
  observeWidgetBox: () => ({ destroy: () => {} }),
}));

import LimitsWidget from '../components/widgets/Limits/LimitsWidget.svelte';

describe('Limits slider extension events', () => {
  it('routes replacement commits and resets through the field Actions', () => {
    state.commit.mockReset();
    state.directSet.mockReset();
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(LimitsWidget, { target });
    try {
      flushSync();
      const hosts = target.querySelectorAll('.sf-host');
      expect(hosts).toHaveLength(4);
      hosts[2]!.dispatchEvent(new CustomEvent('mpu:slider-commit', {
        bubbles: true, composed: true, detail: { value: -1 },
      }));
      hosts[3]!.dispatchEvent(new CustomEvent('mpu:slider-commit', {
        bubbles: true, composed: true, detail: { value: 70 },
      }));
      hosts[3]!.dispatchEvent(new CustomEvent('mpu:slider-reset', { bubbles: true, composed: true }));
      expect(state.commit.mock.calls).toEqual([['scv', 0], ['mcr', 0.7], ['mcr', 0.5]]);
      expect(state.directSet).not.toHaveBeenCalled();
    } finally { unmount(component); target.remove(); }
  });
});
