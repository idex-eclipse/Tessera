<script lang="ts">
  import Icon from './icons/Icon.svelte';
  import { runUiAction, type UiActionBridge } from './action-controls';

  /** Compact fleet panels use one consistent, touch-friendly action surface. */
  let { label, icon, onclick, actionBridge, actionId = 'fleet-open' }: {
    label: string;
    icon: string;
    onclick: () => void;
    /** Optional owner route for the card button. */
    actionBridge?: UiActionBridge;
    actionId?: string;
  } = $props();

  /** The button itself identifies the Fleet card's printer view. */
  function activate(event: MouseEvent): void {
    runUiAction(actionBridge, event.currentTarget as HTMLButtonElement, actionId, onclick);
  }
</script>

<button type="button" onclick={activate} aria-label={label} title={label}>
  <Icon name={icon} size={20} />
  <span>{label}</span>
</button>

<style>
  button {
    width: 100%;
    height: 100%;
    min-height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-sm);
    padding-inline: var(--space-md);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
    transition: background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast);
  }
  button:hover,
  button:focus-visible {
    border-color: var(--accent);
    background: var(--bg-surface-hover);
    color: var(--accent);
  }
  span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
