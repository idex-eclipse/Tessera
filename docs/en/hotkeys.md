# Hotkeys

The host routes `keydown` events to navigation commands and plugin bindings. Declare bindings in `manifest.hotkeys` or register them with a plugin action at runtime. Users can reassign or disable either kind in **Settings → Hotkeys**.

## Declaration

```json
{
  "hotkeys": [
    {
      "id": "acme-refresh",
      "scope": "plugin",
      "keys": "Alt+R",
      "handler": "refreshHandler",
      "titleKey": "acme.hotkey.refresh"
    }
  ]
}
```

| Field | Req. | Description |
|---|---|---|
| `id` | yes | identifier within the plugin |
| `scope` | yes | `global`, `dashboard` or `plugin` (see below) |
| `keys` | for `handler` | the default combination; must parse (see "Writing combinations") |
| `handler` or `action` | exactly one | entry-module handler export or local action ID |
| `titleKey` | no | i18n key of the description for Settings and About |
| `allowInInputs` | no | whether to fire inside input fields (see below) |
| `when` | no | since Plugin API 1.1, `editor` or `page-or-editor` for a `plugin`-scoped binding |

An invalid entry (unknown `scope`, unparsable `keys`, empty fields) is dropped on
load with a console warning.

The handler is a plugin module export:

```ts
import type { PluginApi } from '@sdk/types';

export async function refreshHandler(api: PluginApi, event: KeyboardEvent): Promise<void> {
  await reloadMyData(api);
}
```

- the first argument is your plugin's `PluginApi`;
- the second is the original `KeyboardEvent` (`preventDefault()` has already been
  called by the host);
- exceptions (and rejected Promises) are logged by the host and bother no one;
- if there is no export with that name, the host writes a warning once and ignores
  the hotkey.

## Scopes

| `scope` | Active when |
|---|---|
| `global` | everywhere: the dashboard, any page, Settings |
| `dashboard` | only when the dashboard is open |
| `plugin` | only on a page of the **owning plugin** |

Additionally:

- While fleet mode is open (it covers main), `dashboard` and `plugin` do not fire;
  `global` does.
- A plugin's hotkeys do not fire if the plugin does not apply to the active printer
  (the plugin record's `printerIds`).
- "A plugin's page" is determined by the host finding the page owner by the `id` in
  the current route.

### Modal editor bindings

For an editor on your plugin page, mark the dialog root with
`data-hotkey-editor-owner="<pluginId>"` and use `when: "editor"`. The host checks the
composed keyboard event path before calling `preventDefault()`. The binding is active
only inside that editor, so browser shortcuts keep working after it closes. Use
`when: "page-or-editor"` for a command that should work both on the page and inside
its editor, such as search. Both values require `scope: "plugin"`; other values are
rejected. Bare keys such as `F1` or `Escape` need `allowInInputs: true` to work in
the editor input. Editor bindings run before the editor's own keymap, so a user
reassignment remains effective. Other page, host and plugin hotkeys do not run from
inside a marked editor.

The optional Macro Builder uses a local Blockly editor keymap: `C` inserts a
command, `M` a macro call, `Alt+C` a condition, and `L` a loop. These canvas keys
do not run in text fields and are not Settings hotkey bindings. The editor owner
marker keeps `L` from toggling the host sidebar while the builder is open.

## Writing combinations

Format: `Modifier+Modifier+Key`, case-insensitive.

**Modifiers:** `Ctrl` (`Control`), `Alt` (`Option`), `Shift`, `Meta` (`Cmd`,
`Command`, `Win`, `Super`) and the platform **`Mod`** — `Cmd` on Apple platforms
(macOS, iPhone, iPad) and `Ctrl` on the others. Writing `Mod+…` is recommended for cross-platform actions.

**Keys:**

- letters and digits — `K`, `1` (including the numeric keypad);
- punctuation: `/`, `,`, `.`, `;`, `'`, `` ` ``, `-`, `=`, `[`, `]`, `\` — or by
  words `slash`, `comma`, `period`, `semicolon`, `quote`, `backquote`, `minus`,
  `equal`, `plus`;
- named: `Escape` (`Esc`), `Enter` (`Return`), `Tab`, `Space`, `Backspace`,
  `Delete` (`Del`), `Home`, `End`, `PageUp`, `PageDown`, `ArrowUp` (`Up`),
  `ArrowDown` (`Down`), `ArrowLeft` (`Left`), `ArrowRight` (`Right`), `F1`…`F12`.

Examples: `F`, `Alt+1`, `Ctrl+Shift+K`, `Mod+/`, `Shift+/`, `Ctrl+ArrowRight`, `Ctrl+=`.

The key is matched by its physical position, so the main-row `+` reports as `=`:
`Ctrl++` and `plus` parse, but fire only from the numeric keypad.

Invalid: an empty string, modifiers only (`Ctrl+Shift`), two main keys
(`Ctrl+K+L`), a repeated modifier, an empty part (`Ctrl++K`).

**Modifiers match exactly**: `Ctrl+K` does not fire when `Ctrl+Shift+K` is held.
Bare modifier events are ignored.

**Layout independence.** Letters, digits and punctuation are matched by the
*physical* key (`KeyboardEvent.code`), so `Ctrl+K` also works under the Russian
layout. Named keys (`F5`, `Escape`, arrows) are matched by the value of
`event.key`.

## Conflicts

Two entries with the same combination (after normalization) may be allowed or may
conflict — depending on the scopes:

| A \ B | `global` | `dashboard` | `plugin` |
|---|---|---|---|
| `global` | conflict | conflict | conflict |
| `dashboard` | conflict | conflict | allowed |
| `plugin` | conflict | allowed | different plugins — allowed, same plugin — conflict |

**A conflict is resolved by disabling both (all) sides** with a console warning
(`[hotkeys] Conflict on "…": …`). An entry that conflicts with only one of several
is disabled too. When the conflict goes away (a plugin is removed, the user
reassigned a key), the remaining entries come back to life by themselves.

Conflicts are computed over the *effective* combinations, i.e. after user
reassignments. The host's navigation keys take part in the check on equal terms with
plugin ones: the host gets no priority — a plugin that takes `F` disables both
itself and "fleet" (see below).

## Input fields

Action bindings require `allowInInputs: true` in editable fields. For handler bindings, if focus is in an `input`, `textarea`, `select` or `contenteditable`, by default
only combinations with `Ctrl`, `Alt` or `Meta` fire. Single keys and `Shift+key`
do not fire in input fields — that is normal text entry.

The `allowInInputs` field overrides the rule: `false` — do not fire in input fields
even with a modifier (needed for combinations that mean something in text:
`Ctrl+arrows` move by word), `true` — always fire.

The host also does not call the handler if the event is already handled
(`defaultPrevented`), on auto-repeat (`repeat`) and during IME input.

## The host's keys

| Keys | Action |
|---|---|
| `F` | open/close fleet mode |
| `Ctrl+1` … `Ctrl+9` | go to the dashboard of the printer with that number (nothing if there is none) |
| `Ctrl+→` | the next printer (wraps around) |
| `Ctrl+←` | the previous printer (wraps around) |
| `D` | go to the active printer's dashboard |
| `Ctrl+↓` / `Ctrl+↑` | the next / previous section in sidebar order (Dashboard → plugin pages → Dashboard) |
| `Ctrl+Z` (`Cmd+Z` on Apple platforms) | undo a step while editing the dashboard layout and quick chips |
| `Ctrl+Y`, `Ctrl+Shift+Z` (`Cmd+Shift+Z` on Apple platforms) | redo the step |
| `R` | show / hide the right panel |
| `L` | show / hide the left menu |
| `N` | show / hide the notification center |

A switch closes fleet so that the result is visible. `R` and `L` collapse/expand the
panels on a wide screen and open/close the full-width overlay on a narrow one
(see [surfaces.md](surfaces.md#9-narrow-screens)). In input fields only `Ctrl+1…9`
fire; the other keys stay with the field, so `Ctrl+Z` there is the field's own undo.

Undo and redo work only in edit mode; elsewhere the host leaves the event to the
browser. They still take part in the conflict check everywhere, so do not take these
combinations in plugins, like the others: both sides would be disabled.

To override a host key, use the key `@host:<id>` with these ids: `toggle-fleet`,
`printer-1` … `printer-9`, `printer-next`, `printer-prev`, `dashboard`,
`toggle-right-panel`, `toggle-notifications`, `toggle-sidebar`, `page-next`, `page-prev`, `layout-undo`,
`layout-redo`, `layout-redo-shift`, and on Apple platforms `layout-undo-cmd` and
`layout-redo-cmd`.

Platform limitations (the host cannot influence them): `Ctrl+1…9` is taken by the
browser in some browsers/OSes (tab switching), and `Ctrl+←/→` on macOS switch
desktops by default.

## User reassignment

Settings → Hotkeys shows all host and plugin keys, grouped by owner. For each you
can:

- **Change** — press a new combination (`Esc` cancels; while recording all hotkeys
  are suspended);
- **Disable / Enable**;
- **Reset** to the manifest value; "Reset all" — for all of them.

Overrides are stored in `mpu:v2:ui.hotkeyOverrides` (device-wide): the key is
`"<pluginId>:<hotkeyId>"` (`"@host:<id>"` for the host), the value is the new
combination or `null` (disabled). An invalid value is ignored and the default
combination stays. If a conflict arises after a reassignment, it is resolved by the
general rules (both are disabled) and the rows in Settings get a "conflict: …" mark.

This gives a rule for developers: **do not rely on your combination staying
unchanged.** `PluginApi` does not tell a plugin the effective combination, so do
not show it in your plugin's UI as a constant ("press Alt+R"); Settings → Hotkeys
provides the hint to the user.

## Recommendations

- Prefer `scope: 'plugin'` — it is the least conflict-prone option.
- Declare an overlay's actions (it is visible on any page) as `scope: 'global'` and
  make the handler a safe no-op while the overlay is not open. Remember that the host
  calls `preventDefault()` before the handler, so use combinations with a modifier
  (`Alt+…`) for such keys so that ordinary input is not intercepted.
- Use `Mod+…` for cross-platform actions.
- Do not take system and browser combinations (`Ctrl+T/W/N/R/L/Tab`, `F5`, `F12`,
  `Alt+←`): the browser may intercept the event before the page.
- Do not use single letters in `global`: they will not fire in text fields and most
  likely conflict with the host.
- Always set `titleKey`: without it Settings shows only the `id`.
- A handler should be fast and idempotent; start long operations and return a
  Promise without blocking the thread.

## Plugin-owned actions

For an action binding, use a local `action` ID in place of `handler`. Omit `keys` to offer an unassigned shortcut. Use distinct binding IDs for multiple shortcuts. Action bindings opt in to editable fields with `allowInInputs: true`. The host checks availability before consuming the event and leaves native button activation, IME and AltGraph input alone. Settings refuses reserved shortcuts and warns about combinations a browser may take. [Plugin-owned actions](plugin-api.md#plugin-owned-actions)
