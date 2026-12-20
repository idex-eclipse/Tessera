import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

import type { ActionDefinition, PluginApi, PluginManifest } from '../../../plugin-sdk/src/types';
import * as consoleActions from '../../console/actions';
import { consoleManifest } from '../../console/manifest';
import * as configActions from '../../config/actions';
import { configManifest } from '../../config/manifest';
import * as previewActions from '../../gcode-preview/actions';
import { gcodePreviewManifest } from '../../gcode-preview/manifest';
import * as historyActions from '../../history/actions';
import { historyManifest } from '../../history/manifest';
import * as jobsActions from '../../jobs/actions';
import { jobsManifest } from '../../jobs/manifest';
import * as systemActions from '../../system/actions';
import { systemManifest } from '../../system/manifest';
import * as widgetActions from '../../widgets-core/actions';
import { widgetsCoreManifest } from '../../widgets-core/manifest';

const pluginsDir = fileURLToPath(new URL('../..', import.meta.url));

// Add a plugin here when its buttons and shortcuts have completed the Action API migration.
const migrated: Array<{ dir: string; manifest: PluginManifest; actions: Record<string, unknown> }> = [
  { dir: 'console', manifest: consoleManifest, actions: consoleActions },
  { dir: 'gcode-preview', manifest: gcodePreviewManifest, actions: previewActions },
  { dir: 'config', manifest: configManifest, actions: configActions },
  { dir: 'history', manifest: historyManifest, actions: historyActions },
  { dir: 'jobs', manifest: jobsManifest, actions: jobsActions },
  { dir: 'system', manifest: systemManifest, actions: systemActions },
];

/** Lists source files recursively while leaving tests and generated output out of the contract. */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    if (name === '__tests__' || name === 'dist') return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

/** Narrows a compiler node without depending on Svelte's large AST union. */
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Traverses markup and embedded expressions, including callbacks in the script. */
function visit(value: unknown, fn: (node: Record<string, unknown>) => void, seen = new WeakSet<object>()): void {
  if (value === null || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) visit(item, fn, seen);
    return;
  }
  const node = record(value)!;
  fn(node);
  for (const child of Object.values(node)) visit(child, fn, seen);
}

/** Finds statically named ActionView.invoke calls in an expression or function. */
function invokes(value: unknown): string[] {
  const ids: string[] = [];
  visit(value, node => {
    if (node.type !== 'CallExpression') return;
    const callee = record(node.callee);
    const property = record(callee?.property);
    if (callee?.type !== 'MemberExpression' || property?.name !== 'invoke') return;
    // Extension-point handlers belong to the contributing plugin, not this owner's action registry.
    if (record(record(callee.object)?.property)?.name === 'extensions') return;
    const first = Array.isArray(node.arguments) ? record(node.arguments[0]) : null;
    ids.push(first?.type === 'Literal' && typeof first.value === 'string' ? first.value : '<dynamic>');
  });
  return ids;
}

/** Reads the literal action ID from a use:controls.button or use:controls.change binding. */
function boundId(attribute: Record<string, unknown>): string | null {
  const expression = record(attribute.expression);
  if (expression?.type !== 'ObjectExpression' || !Array.isArray(expression.properties)) return null;
  for (const item of expression.properties) {
    const property = record(item);
    const key = record(property?.key);
    const value = record(property?.value);
    if (key?.name === 'id' && value?.type === 'Literal' && typeof value.value === 'string') return value.value;
  }
  return null;
}

/** Collects the manifest and runtime action IDs using the same synchronous setup as the host. */
function actionIds(plugin: (typeof migrated)[number]): Set<string> {
  const ids = new Set((plugin.manifest.actions ?? []).map(action => action.id));
  const setup = plugin.actions[plugin.manifest.setupActions ?? ''];
  expect(typeof setup, `${plugin.dir}: setupActions export`).toBe('function');
  const api = { actions: { register(definition: ActionDefinition) {
    ids.add(definition.id);
    return () => { ids.delete(definition.id); };
  } } } as unknown as PluginApi;
  (setup as (api: PluginApi) => () => void)(api);
  return ids;
}

/** Reports structural escapes from the Action API for one migrated component. */
function markupProblems(source: string, ids: Set<string>, ownerBridge = false): string[] {
  const ast = parse(source, { modern: true });
  const problems: string[] = [];
  const functions = new Map<string, Record<string, unknown>>();
  /** Shared controls call their owner's bridge instead of a Svelte use directive. */
  const usesOwnerBridge = (value: unknown): boolean => {
    let found = false;
    visit(value, node => {
      if (node.type !== 'CallExpression') return;
      const callee = record(node.callee);
      if (callee?.type === 'Identifier' && ['act', 'runUiAction'].includes(String(callee.name))) found = true;
    });
    return found;
  };
  visit(ast, node => {
    if (node.type === 'FunctionDeclaration') {
      const name = record(node.id)?.name;
      if (typeof name === 'string') functions.set(name, node);
    }
  });
  visit(ast, node => {
    if (node.type !== 'RegularElement' && node.type !== 'Component') return;
    const name = node.name;
    const attributes = Array.isArray(node.attributes) ? node.attributes.map(record).filter(x => x !== null) : [];
    const attribute = (key: string) => attributes.find(item => item.name === key);
    const directives = attributes.filter(item => item.type === 'UseDirective');
    const binding = (suffix: string) => directives.find(item => typeof item.name === 'string' && item.name.endsWith(suffix));
    const event = (key: string) => attribute(`on${key}`) || attributes.find(item => item.type === 'OnDirective' && item.name === key);
    const typeValue = attribute('type')?.value;
    const inputType = Array.isArray(typeValue) ? record(typeValue[0])?.data : undefined;
    if (name === 'button' || name === 'input' && (inputType === 'checkbox' || inputType === 'radio') || name === 'select') {
      if (ownerBridge) {
        const click = event('click');
        const change = event('change');
        if (name === 'button' && (!click || !usesOwnerBridge(click))) problems.push('<button> bypasses owner actions');
        if (name !== 'button' && change && !usesOwnerBridge(change)) problems.push(`<${name}> bypasses owner actions`);
        return;
      }
      const required = name === 'button' ? '.button' : '.change';
      const use = binding(required);
      if (!use) problems.push(`<${name}> has no action ${required} binding`);
      else {
        const id = boundId(use);
        if (!id || !ids.has(id)) problems.push(`<${name}> binds an unregistered action: ${id ?? '<dynamic>'}`);
      }
      if (event('click') || event('change')) problems.push(`<${name}> has a direct click/change handler`);
    }
    if (name === 'a' && event('click') && !invokes(event('click')).length) {
      problems.push('<a> intercepts a click without invoking an action');
    }
    if ((name === 'HeaderHelp' || name === 'KlipperErrorHelp') && !attribute('bindTrigger') && !attribute('actionBridge')) {
      problems.push(`<${name}> has no action trigger`);
    }
    if (name === 'ConfirmDialog') {
      if (attribute('actionBridge')) return;
      const callback = record(record(attribute('onConfirm')?.value)?.expression)?.name;
      if (typeof callback !== 'string' || !invokes(functions.get(callback)).length) {
        problems.push('<ConfirmDialog> confirms without invoking an action');
      }
    }
  });
  for (const id of invokes(ast)) if (!ids.has(id)) problems.push(`invokes an unregistered action: ${id}`);
  return problems;
}

describe('Action API contract of migrated built-in plugins', () => {
  it('covers Camera without treating the other Core Widgets as migrated', () => {
    expect(widgetsCoreManifest.pluginApi).toBe('1.3');
    const ids = actionIds({ dir: 'widgets-core', manifest: widgetsCoreManifest, actions: widgetActions });
    const root = join(pluginsDir, 'widgets-core', 'camera');
    const problems: string[] = [];
    for (const path of files(root)) {
      if (!path.endsWith('.svelte')) continue;
      const source = readFileSync(path, 'utf8');
      problems.push(...markupProblems(source, ids).map(problem => `${relative(pluginsDir, path)}: ${problem}`));
    }
    expect(problems).toEqual([]);
  });

  it('covers Filament controls without requiring the remaining Core Widgets', () => {
    const ids = actionIds({ dir: 'widgets-core', manifest: widgetsCoreManifest, actions: widgetActions });
    const root = join(pluginsDir, 'widgets-core', 'filament-sensors');
    const problems: string[] = [];
    for (const path of files(root)) {
      if (!path.endsWith('.svelte')) continue;
      const source = readFileSync(path, 'utf8');
      problems.push(...markupProblems(source, ids).map(problem => `${relative(pluginsDir, path)}: ${problem}`));
    }
    const chip = readFileSync(join(root, 'components/chips/FilamentChip.svelte'), 'utf8');
    const picker = readFileSync(join(root, 'components/chips/FilamentChipPicker.svelte'), 'utf8');
    expect(chip).toContain('invokeFilamentAction');
    expect(picker).toContain('bindTrigger={bindSection}');
    expect(readFileSync(join(pluginsDir, 'widgets-core/index.ts'), 'utf8')).toContain("export { setupWidgetsCoreActions } from './actions'");
    expect(problems).toEqual([]);
  });

  it('keeps every shortcut and manifest handler in the action registry', () => {
    for (const plugin of migrated) {
      expect(plugin.manifest.pluginApi, plugin.dir).toBe('1.3');
      const ids = actionIds(plugin);
      // The loader imports index.ts, so exports from actions.ts must also be re-exported there.
      const entry = readFileSync(join(pluginsDir, plugin.dir, 'index.ts'), 'utf8');
      const actionExport = entry.match(/export\s*\{([^}]+)\}\s*from\s*['"]\.\/actions(?:\.ts)?['"]/s)?.[1] ?? '';
      const exports = new Set(actionExport.split(',').map(name => name.trim()).filter(Boolean));
      expect(exports.has(plugin.manifest.setupActions ?? ''), `${plugin.dir}: setupActions entry export`).toBe(true);
      for (const action of plugin.manifest.actions ?? []) {
        expect(typeof plugin.actions[action.handler], `${plugin.dir}:${action.id} handler`).toBe('function');
        expect(exports.has(action.handler), `${plugin.dir}:${action.id} entry export`).toBe(true);
      }
      for (const hotkey of plugin.manifest.hotkeys ?? []) {
        expect(hotkey.handler, `${plugin.dir}:${hotkey.id} legacy handler`).toBeUndefined();
        expect(ids.has(hotkey.action ?? ''), `${plugin.dir}:${hotkey.id} action`).toBe(true);
      }
    }
  });

  it('routes buttons, discrete inputs, links and confirmations through registered actions', () => {
    for (const plugin of migrated) {
      const root = join(pluginsDir, plugin.dir);
      const ids = actionIds(plugin);
      const problems: string[] = [];
      for (const path of files(root)) {
        const name = relative(pluginsDir, path);
        const source = readFileSync(path, 'utf8');
        if (name !== `${plugin.dir}/actions.ts` && /\bactions\.register\s*\(/.test(source)) {
          problems.push(`${name}: registers an action outside actions.ts`);
        }
        if (path.endsWith('.svelte')) {
          problems.push(...markupProblems(source, ids, ['config', 'history', 'jobs', 'system'].includes(plugin.dir)).map(problem => `${name}: ${problem}`));
        }
      }
      expect(problems, plugin.dir).toEqual([]);
    }
  });

  it('rejects direct button handlers and unknown action IDs', () => {
    const ids = new Set(['known']);
    expect(markupProblems('<button onclick={() => run()}>Run</button>', ids)).toContain('<button> has no action .button binding');
    expect(markupProblems('<button onclick={() => run()}>Run</button>', ids)).toContain('<button> has a direct click/change handler');
    expect(markupProblems('<button use:controls.button={{ id: "missing" }}>Run</button>', ids)).toContain('<button> binds an unregistered action: missing');
    expect(markupProblems('<input type="checkbox" onchange={() => run()} />', ids)).toContain('<input> has no action .change binding');
    expect(markupProblems('<select onchange={() => run()}></select>', ids)).toContain('<select> has a direct click/change handler');
  });
});
