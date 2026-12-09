# Settings and storage

Tessera has no backend of its own. Settings live in the browser's `localStorage`
(the synchronous working copy) and are **mirrored in the Moonraker database** of the
printer, so they survive a browser change (see [Mirror in Moonraker](#mirror-in-moonraker)).
The schema is versioned with the `mpu:v2:` prefix.

In the Add printer dialog, enter an IP address, `IP:port`, or an explicit
`http://` or `https://` URL. An IP address without a scheme uses HTTP; without
a port it uses Moonraker's direct port `7125`. Explicit URLs keep their scheme
and port, so `https://printer.local` uses the normal HTTPS port. Test connection
checks the same address that Add saves. HTTPS requires a certificate trusted by
the browser and Moonraker access from Tessera's origin.

## localStorage keys

| Key | Content |
|---|---|
| `mpu:v2:printers` | `[{ id, name, url }]` — the printer registry |
| `mpu:v2:activePrinter` | the active printer's `id` |
| `mpu:v2:plugins` | remote plugins: `[{ manifestUrl, enabled, printerIds, source, installedVersion }]` |
| `mpu:v2:ui` | device UI: theme, language, `dir`, panel sizes, background, accent, fleet, hotkey overrides |
| `mpu:v2:custom-font` | one uploaded WOFF2, WOFF, TTF or OTF font (up to 1 MiB), as a data URL and file name; mirrored separately |
| `mpu:v2:editor-colors` | config editor syntax colors: `{ v: 1, light: { <token>: '#rrggbb' }, dark: { … } }` — only the tokens the user changed; applied as CSS variables `--tok-<token>` (editor header → settings button) |
| `mpu:v2:settings:<printerId>` | printer settings: page visibility, widget providers, dashboard layout, chips |
| `mpu:v2:settings:GLOBAL` | the same, shared by all printers (if dashboard sync is on; see below) |
| `mpu:v2:plugin-settings:<printerId>:<pluginId>` | a plugin's settings for a printer (`api.settingsFor(printerId)`) |
| `mpu:v2:plugin-settings:GLOBAL:<pluginId>` | a plugin's settings shared across the device (sync on) |
| `mpu:v2:settingsSync` | `{ plugins: { <pluginId>: boolean }, dashboard: boolean }` — sync flags |
| `mpu:v2:auth:<printerId>` | the Moonraker authorization token for a printer |

Core plugins are **not written** to `mpu:v2:plugins`: they are built into the host
bundle.

### `mpu:v2:plugins`

| Field | Description |
|---|---|
| `manifestUrl` | the manifest URL (absolute or relative to the host's origin) |
| `enabled` | whether the plugin is enabled |
| `printerIds` | empty — on all printers; otherwise only on those listed (applies to chips and hotkeys) |
| `source` | `'catalog'` or `'url'` — where it was installed from |
| `installedVersion` | the version at install time (for the "update available" badge) |

### `mpu:v2:ui`

```ts
interface UiState {
  theme: 'light' | 'dark';
  highContrast: boolean;            // independent of the light/dark theme
  fontScale: number;                 // 80–150 in steps of 10; default 100
  letterSpacing: number;             // extra tracking: 0–12% of an em, in steps of 2
  glyphWidth: number;                // optical ink extension: 0–6% of an em, in steps of 1
  locale: string;
  dir: 'ltr' | 'rtl';
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  rightPanelCollapsed: boolean;
  rightPanelWidth: number;
  bgImage: string | null;          // data URL of the user's background
  accent: string | null;           // accent color, '#rrggbb'
  fleetOpen?: boolean;
  fleetPanels: { pluginId: string; contributionId: string; visible: boolean;
                 x: number; y: number; w: number; h: number; autoHeight?: boolean }[];
  fleetPanelsCustomized: boolean;
  fleetPanelOverrides: Record<string, { synced: boolean; panels: FleetPanelLayoutItem[] }>;
  hotkeyOverrides: Record<string, string | null>;   // "<pluginId>:<id>" → combination | null
}
```

The font key is separate from `ui`, so changing appearance settings does not upload
the font again. The file is included in settings export/import and mirrored to
Moonraker; without Moonraker it remains available in this browser. Code and G-code
keep their monospaced fonts.

Fleet panel coordinates use a 12-column card grid. The shared `fleetPanels` template
applies to printers with layout sync enabled (the default). When sync is switched off
for a printer, its current layout is copied into `fleetPanelOverrides[printerId]` and
edited independently. Turning sync on preserves that private layout for later.
Older entries that only contain order and visibility are restored as full-width rows.
`autoHeight` applies only to panels that span all 12 columns. The saved `h` remains
the fixed-height fallback; each printer measures its own content when fitting is on.

### `mpu:v2:settings:<printerId>`

```ts
interface PrinterSettingsState {
  pages: Record<string, boolean>;               // page visibility (by page id); no key = visible
  widgetProviders: Record<string, string>;      // type → provider (written when providers > 1)
  dashboardLayout: DashboardWidgetLayoutItem[]; // { instanceId, type, provider, x, y, w, h }
  dashboardLayoutCustomized?: boolean;          // false → a "virtual" default layout
  quickChips: QuickChipLayoutItem[];            // { instanceId, type, provider, id, label? }
  quickChipsCustomized?: boolean;
  quickChipsLayout: 'grid' | 'scroll';          // wide dashboard; missing/invalid → grid
}
```

Until the user changes the layout, the host shows the *default* set (it is not
written to storage and adapts to the installed plugins); the first change fixes the
layout and sets the `…Customized` flag. Reset clears the flag, and so can undo or
discard in dashboard edit mode when they return to the default state.
The chip layout preference is independent of the default chip set, is stored per
printer, and participates in the editor's undo, redo and discard history.

---

## Plugin settings (`api.settingsFor`)

For a plugin this is simply a "key → JSON value" store (see
[plugin-api.md](plugin-api.md#settings)). Useful to know about storage:

- One JSON object per "printer + plugin" pair is stored in `localStorage`. Values
  must be JSON-serializable.
- Writing is synchronous; changes immediately notify `onChange` subscribers
  (including other instances of your plugin on other surfaces).
- The host keeps an in-memory cache; the cache key, like the storage key, accounts
  for the sync mode.

### Synchronization between printers (sync)

Settings → Plugins: each plugin has a **sync** toggle (off by default).

| Mode | Where the settings live |
|---|---|
| sync off | `mpu:v2:plugin-settings:<printerId>:<pluginId>` — separate per printer |
| sync on | `mpu:v2:plugin-settings:GLOBAL:<pluginId>` — one set for all printers on the device |

The plugin knows nothing about the mode: the API is the same. On switching, data is
carried over like this (the switch is performed on the **active** printer, and the
transfer concerns its set):

- **turning on** copies the active printer's settings into the shared set, but only
  if the shared set is still empty (existing shared settings are not overwritten);
- **turning off** writes the shared set into the active printer's set (overwriting
  it); the other printers' sets stay as they were before sync was enabled.

`onChange` subscribers get the update at the moment of the switch, without a page
reload. Later writes notify only subscriptions made after the switch, so re-subscribe
if your plugin toggles sync while it runs.

Consequence for developers: **anything you write through `api.settingsFor(printerId)` may end up shared
across all printers** (table columns, sortings, user prefs). Do not store things
there that must be unique per printer (calibrations, a specific camera's URL), or
provide keys that include the printer identifier.

A separate `dashboard` flag in `mpu:v2:settingsSync` switches the whole printer settings
set (dashboard layout and chips, but also page visibility and widget providers) to the
shared `mpu:v2:settings:GLOBAL`. The store has `setDashboardSync`, but the UI has no
toggle for it yet.

### Recommendations

- Keys with an area prefix: `columns:page:gcodes`, `sort:widget:history`.
- Version the value format if it may change (`{ v: 2, … }`), and be able to read the
  old one.
- Do not put large data in settings (images, logs): this is `localStorage`
  (about 5 MB per origin for all keys together).
- Set defaults on read: `get(k) ?? default`.

---

## Export and import

Settings → About / Debug:

- **Export** saves the `mpu:v2:*` keys to JSON, except the Moonraker authorization
  tokens (`mpu:v2:auth:*`): after an import on another device, sign in again.
- **Import** writes the `mpu:v2:*` keys from the file into `localStorage` and
  reloads the page; foreign keys are skipped.

## Incompatible schema

On start the host looks for keys of old schemas (`mpu:v1:*` or `mpu:*` without
`v2`). If it finds any, it shows a "settings format changed" dialog: the user
exports the old data or resets it. There is no automatic migration — you will not
get old plugin settings back without configuring them again.

## Mirror in Moonraker

The host copies the synced keys into the `tessera` namespace of the Moonraker DB and
pulls newer copies back. `localStorage` is not replaced: it stays the working copy and
the fallback, so without a reachable Moonraker everything works as before, and
existing installations are migrated automatically (local keys that the DB has never
seen are published on the first start).

| Mirrored | Stays on the device only |
|---|---|
| `ui`, `custom-font`, `plugins`, `editor-colors`, `settings:*`, `plugin-settings:*` | `printers`, `activePrinter`, `auth:*` (tokens), `deviceId`, `settingsSync`, the background image (`ui.bgImage`) |

Where a key goes: per-printer keys (`settings:<id>`, `plugin-settings:<id>:*`) to that
printer's own DB, under a remote key that carries the local printer id
(`settings:<id>`). Device-wide keys (`ui`, `plugins`, `editor-colors`, `custom-font`,
`GLOBAL` sets) go to the DB of the printer that serves the page (the same origin, else
the first printer), under `dev:<deviceId>:<key>`.

The ids make the records **private to the browser that wrote them** (schema 3): both
the printer id and the device id are random per browser. Two devices that add the same
printer by hand get different ids and never see each other's records — theme,
dashboard layout and chips no longer clash. Sharing is an explicit choice: a settings
**import** copies the printer ids (but never the device id), so an imported browser
addresses the same per-printer records and keeps them in sync by `rev`, while `ui`
stays per device. Records of other printers and devices are ignored on read.

A record in the DB (`.` in the key is written as `%2E` because Moonraker reads a dot
as a path separator):

```json
{ "app": "tessera", "kind": "settings", "schema": 3, "key": "mpu:v2:settings:…",
  "rev": 7, "updatedAt": 1767225600000,
  "writer": { "deviceId": "…", "host": "192.168.1.20:8000", "userAgent": "…" },
  "data": { } }
```

`app`/`kind` mark the record as Tessera settings; `writer` tells which browser saved
it (a browser cannot learn its own IP and Moonraker does not report it, so the device
id, the host the page was opened on and the User-Agent are stored instead).

Rules:

- **Last write wins, ordered by `rev`.** A push first reads the remote `rev` and
  publishes `max(remote, local) + 1`; a pending local edit is never overwritten by an
  older remote copy.
- Writes are debounced (about 0.5 s) and retried while Moonraker is unreachable.
- Moonraker has no change notification for its DB, so other browsers pick changes up at
  start, when the window gets focus and on every printer switch — but only for records
  addressed to them (see the id rule above). Newer copies are applied in place (a
  changed plugin list needs a page reload, which the host does by itself).
- Export/Import skip `deviceId` and the mirror's bookkeeping; an import is pushed to the
  DB. Records in the namespace that are not marked `app: "tessera"` are ignored.
- Records written before schema 3 (id-less shared keys) are adopted once under the
  same revision rules, republished under the addressed keys and deleted from the DB.
  Devices that upgrade split apart from that point on; update Tessera on all devices
  so none of them republishes the old shared keys.

## What the host keeps outside localStorage and the Moonraker DB

Nothing else. Printer data (files, history, temperatures) lives in Moonraker/Klipper; the
host does not duplicate it and does not read it for its own UI. The fleet search
index (tags and the name of the file being printed, published by fleet panels) is
kept in memory only and is never persisted.

## Plugin-owned actions

Action shortcuts use the same device-wide overrides, export and import. An override survives plugin removal and applies when the same binding ID returns. Settings asks for confirmation before saving a conflicting assignment. [Plugin-owned actions](plugin-api.md#plugin-owned-actions)
