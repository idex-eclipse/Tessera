# Host architecture

Tessera is a web UI for printers running Klipper/Moonraker. The host is the UI
orchestrator; everything substantive (temperatures, files, cameras, console) is done
by **plugins**. It needs no backend to work: the host is a static Svelte 5 (runes) + Vite +
TypeScript application that talks straight to Moonraker and keeps its settings in
`localStorage`. The one exception is optional and runs on demand: the
[`tessera-ext` service](deployment.md#the-tessera-ext-service-installing-from-the-ui)
installs registry plugins when you press a button in the UI.

## Roles

| Component | Role | What it does NOT do |
|---|---|---|
| **Host** | printer tabs, sidebar, plugin slot, dashboard grid, Settings, theme, language, persistent surfaces (banners, overlays, chips, right panel, fleet) | does not read temperatures/status for its own UI, does not parse the Moonraker protocol, does not store printer business data. The one exception is the opaque [fleet index](#fleet-index) |
| **MoonrakerProxy** | the connection pool (one WebSocket per printer), snapshot/TTL cache, pub/sub, subscription dedup, poll | is not read by the host to render its own UI |
| **GuardAgent** | the preflight pipeline of `request()`: polls plugin guards | is not a bus; plugins do not talk to each other |
| **HotkeyManager** | listens to `keydown`, matches plugin and host hotkeys, resolves conflicts | does not make decisions for a plugin |
| **Plugin** | a self-contained contribution: pages, widgets, banners, overlays, chips, fleet panels, guards, hotkeys, extension points and contributions to them | does not talk to other plugins directly — only through [extension points](surfaces.md#10-extension-points) kept by the host |
| **Plugin SDK** | a thin wrapper: `PluginApi`, types, `defineMpuElement`, Svelte hooks | — |

## Diagram

```
HOST
header   : [menu] [Printer A][Printer B][+] (fleet tab)            [right panel]
sidebar  : Dashboard | plugin pages | Settings
main     : [banners (in flow)] + [edit toolbar, in edit mode] + [chip strip (in flow)]
           + ( dashboard grid  |  plugin page  |  Settings )
right    : the @core/system right panel (collapsible)
overlays : plugin windows (above main and right, below the offline overlay)
offline  : the connection-state overlay (above main, overlays and right)
fleet    : a full-screen drawer below the header, cards of all printers

pool: Map<printerUrl, MoonrakerProxy>      ← infrastructure, not host state
        │  api.moonrakerFor(id) (subscriptions + request + cache) │ HTTP directly for files/previews
        ▼                                                           ▼
   Moonraker (WebSocket + HTTP)  →  Klipper
```

## Application startup

The entry point is [`host/src/main.ts`](../../host/src/main.ts):

1. The stores are created in this order: `settings` → `printerManager` → `registry` →
   `ui` → `i18n` → `loader` (+ `guardAgent`) → `router`. Then `createAppContext` builds the action registry, keyboard manager and other host services before plugin activation.
2. The **core plugins** (`loader.registerCorePlugin(manifest, module)`) and their
   locales are registered. This is static code in the host bundle; they are not
   written to `localStorage`.
3. `await loader.loadEnabledPlugins()` — loads **remote plugins** from
   `mpu:v2:plugins`: `fetch` the manifest → `import(entry)` → merge locales →
   sanitize → registry → guards. A failure of one plugin does not block the others.
4. `App.svelte` provides the context, starts the keyboard listener and renders the shell.

Offline **does not break loading**: connections come up in the background.

### AppContext

An object with dependencies that `App.svelte` puts into the Svelte context:
`settings`, `printerManager`, `registry`, `ui`, `i18n`, `loader`, `router`,
`actions`, `hotkeys`, `fleetIndex`, `editor`, `extensions`, `notifications`. Host components get it through `getAppContext()`. Plugins **do not see**
it: they have only `PluginApi`.

## The core layer ([`host/src/core/`](../../host/src/core))

| File | Responsible for |
|---|---|
| `types.ts` | the single source of storage types and public contracts (re-exports `plugin-sdk/src/types`) |
| `surfaces.ts` | the table of contribution kinds (`pages`, `widgets`, `overlays`, `banners`, `collapsedBanners`, `chips`, `printerPanels`, `hotkeys`, `rightPanel`): validators, labels, the "persistent surface" flag |
| `plugin-loader.svelte.ts` | loading/installing/removing/enabling remote plugins; normalizing and sanitizing contributions; registering guards |
| `plugin-registry.svelte.ts` | the contribution registry (`getPages/Widgets/Overlays/Banners/CollapsedBanners/Chips/PrinterPanels/Hotkeys/RightPanel`) and the user's per-printer preferences |
| `plugin-api-factory.ts` | creating `PluginApi` for a plugin |
| `plugin-api-cache.ts` | the single `PluginApi` cache: one api per plugin until the manifest changes |
| `moonraker-proxy.ts` | the proxy pool, WebSocket, caches, subscriptions, polling |
| `guard-agent.ts` | the guard pipeline |
| `notification-center.svelte.ts` | the notification center: history, dedup, ignore filter, toasts, the open flag |
| `guard-notification.ts` | turning the guard agent's fail-closed events into notifications |
| `hotkeys.ts` | pure logic: parsing combinations, matching events, conflicts |
| `hotkey-manager.svelte.ts` | the `keydown` listener, context (route/page/fleet), overrides |
| `host-hotkeys.ts` | the host's keys: navigation, and undo/redo in dashboard edit mode |
| `settings-store.svelte.ts` | `localStorage`: printers, plugins, ui, printer and plugin settings |
| `settings-sync.svelte.ts` | sync flags and settings migration between modes |
| `printer-manager.svelte.ts` | the printer registry, the active printer, attaching proxies |
| `router.svelte.ts` | the hash router |
| `ui-store.svelte.ts` | theme, accent, panel sizes, fleet, applying attributes to `<html>`; the narrow-window flag (`isNarrow`, `NARROW_BREAKPOINT`) and the transient side-panel overlay (`mobilePanel`) |
| `narrow-width.ts` | the Svelte action that tells whether an element (the work area, the dashboard) is narrower than the breakpoint |
| `host-i18n.svelte.ts` | dictionaries and `t()`, language change, RTL |
| `auth-store.svelte.ts` | Moonraker tokens, the sign-in overlay |
| `extensions-catalog.svelte.ts` | reading `/extensions/index.json` |
| `legacy-settings.ts` | detecting obsolete `localStorage` keys |
| `default-layout.ts`, `default-chips.ts` | the default dashboard and chip strip composition |
| `layout-utils.ts` | grid geometry: `findFreeSpot`, `settle`, `moveInStack`, `setHeight` |
| `layout-editor.svelte.ts` | the dashboard edit session: edit history, undo/redo, discarding changes |
| `banner-layout.ts`, `chips-layout.ts`, `collapse-on-scroll.ts` | when banners and chips collapse: by available height and on scroll |
| `fleet-index.svelte.ts`, `fleet-filter.ts` | the fleet index and the search and filters built on it |
| `extensions-installer.svelte.ts` | installing registry plugins through the `tessera-ext` service |
| `storage.ts` | the storage interface, with an in-memory implementation for tests |

### The contribution registry

A single store organized by surface kind; all lists hold `{ pluginId, contribution }`
pairs in registration order. Core plugins register before remote ones. Remote plugins
load concurrently and register as each one finishes, so **their order is not
guaranteed**. The registry does two things:

1. answers "which contributions are registered";
2. stores the user's per-printer preferences: page visibility, widget provider
   choice, dashboard layout, chips.

There are no priorities or "best provider": **what to show is decided only by the
user** (or by the plugin — for banners and overlays).

### The plugin loader

For every manifest:

1. `prepareManifest` — copies the contributions so as not to mutate the original object;
2. `normalizeContribs` — for the legacy `component`/`headerComponent` fields wraps the
   module's Svelte export into a Custom Element (`mpu-auto-…`) and substitutes
   `iconSvg` from `pageIcons`;
3. `sanitizeSurfaceContributions` — drops invalid contributions per the `surfaces.ts`
   table with a warning (pages and widgets have no validator there and are not checked);
   `rightPanel` is accepted only from `@core/system`;
4. `activate` — loader state + registry + guards (a single path for core, remote and
   install/enable alike).

### PluginApi and its cache

`getPluginApi(ctx, pluginId)` returns the same `PluginApi` for a plugin until its
manifest object changes (hot update). Stability matters: `PluginElementHost`
re-creates the Custom Element when `api` or `params` changes. For a not-yet-loaded plugin (pages,
widgets) an api with a stub manifest is allowed.

## Surfaces and their rendering

All surfaces are rendered the same way:
[`PluginElementHost`](../../host/src/components/plugin-element-host.svelte) creates an
element by tag, sets the `api` and `params` properties and adds it to the DOM.
[`PluginSurface`](../../host/src/components/PluginSurface.svelte) is a thin wrapper
that fetches `api` from the cache by itself.

| Host component | Surface |
|---|---|
| `PluginSlot` | a plugin page |
| `Dashboard` / `WidgetContainer` / `PluginWidgetRenderer` | widgets |
| `PluginBanners` | banners |
| `PluginOverlaysLayer` | overlays |
| `QuickAccessPanel` / `AddChipDialog` | chips |
| `FleetMode` | fleet panels |
| `AppRightPanel` | the right panel |

Details and the `params` contracts are in [surfaces.md](surfaces.md).

## Routing

A hash router. It supports deep links, F5 and back/forward.

| URL | Route |
|---|---|
| `#/` | the active printer's dashboard |
| `#/p/:printerId` | a printer's dashboard |
| `#/p/:printerId/:pageId?query` | a plugin page (query → `params`) |
| `#/settings[/section]` | Settings |
| any other path, such as `#/dashboard?edit=1` | the active printer's dashboard, with the query kept |

Changing the active printer from the hash is part of the router; a click on a printer
tab leads to that printer's dashboard.

## Multi-printer support

- The host has a printer registry; one of them is *active* (the tab).
- The proxies of all printers live at the same time; switching the tab does not drop them.
- Plugin API: `moonrakerFor(id)` / `settingsFor(id)` always bind operations to an
  explicit configured printer.
- **Fleet mode** is a drawer below the header that covers main, the sidebar and the
  right panel. Opening fleet does *not* change the active printer. A closed fleet is
  unmounted.
- The `fleetOpen` state persists between sessions.

## Connection state

- A status badge on the printer tab (from the proxy's `readyState`).
- The **offline overlay** is shown over the UI when the active printer is
  unreachable: status, a Retry button, the time of the last connection. The user can
  switch to another printer without closing the overlay. The overlay shows only
  infrastructure status and does not read printer data.
- The overlay is **not shown on host pages** (Settings), so a wrong printer URL can
  always be fixed; its **Open settings** button leads there from any other page. There
  is deliberately no close button: plugins would be left with a dead connection.
- The Klipper banner (in `@core/system`) is a separate thing: firmware state, not
  connection state.

## Fleet index

Search and filters in fleet mode (by printer name, by the file being printed, by
"printing / idle / Klipper error") need data the host does not have. This is the
data channel from plugin to host for fleet mode (the other one, write-only, is the
[notification center](#notification-center)), and it is deliberately narrow:

- A fleet panel or persistent plugin overlay publishes
  `api.fleet.publish(printerId, { tags, searchText })` and withdraws it with
  `api.fleet.retract(printerId)` when its state disappears or the surface unmounts.
- `tags` are `{ id, labelKey, icon?, order? }`; `searchText` is a plain string.
- The host **stores and compares strings only**. It does not know what `printing`
  or a file name means: it lists published tags as checkboxes in a filter popover
  (label via `i18n.t(labelKey)`) and matches the search query against the printer
  name and `searchText`. The user can match any or all selected tags, or negate
  the entire selected group: NOT (any) shows printers with none of the tags;
  NOT (all) shows printers missing at least one tag. A printer with no published
  tags qualifies for a negated result. An empty selection does not filter,
  regardless of the NOT switch. Search is combined with the tag result using AND.
  The result bar explains the selected tag rule and shows the current count.
- Records are keyed by (plugin, printer); several plugins can publish for one
  printer and the host merges them. Unchanged records are deduplicated, and records
  of removed printers are dropped.
- Filtered-out cards are hidden with CSS, never unmounted, so panels keep their
  subscriptions.

The system plugin publishes the tags `printing`, `idle` and `klippy-error` and the
name of the file being printed from its fleet status panel. See
[plugin-api.md](plugin-api.md#fleet).
Config publishes its editor and Klipper restart tags from a persistent overlay so
they remain current while Fleet is closed.
History publishes the latest finished print's outcome from its Fleet panel. Its
failed tag includes cancelled and interrupted jobs; an active print does not hide
the preceding finished outcome. These tags last only while Fleet is open.
Core Widgets publishes a camera-stream failure tag from its Fleet camera panel;
the checks and tag last only while Fleet is open, including with the panel hidden.
Its persistent filament monitor publishes disabled-sensor and missing-filament tags
for all configured printers, including while Fleet is closed. Core Widgets combines
these with its camera tag before publishing the plugin's single record per printer.

## Notification center

One place for everything the user should notice, whoever produced it. The host
([`notification-center.svelte.ts`](../../host/src/core/notification-center.svelte.ts))
owns the storage and the interface: toasts, the bell above the right panel's "Collapse
menu" button, the list beside the panel, the `N` hotkey. It does not know where a
notification comes from or what Klipper is.

- A plugin writes with `api.notifications.push({ severity, text, label?, printerId?, actions? })`
  and **reads nothing**: the center is not a channel between plugins. The author
  (`pluginId`) is set by the host, so a plugin cannot sign as another one.
- `actions` are opaque plugin-owned Custom Elements (at most two). The host mounts
  them with the author's `PluginApi` and string parameters in both the toast and the
  list; it does not interpret Klipper errors or store callbacks. Two independent
  instances may exist at once.
- The host itself writes the fail-closed events of the guard agent.
- `@core/system` is an ordinary producer for everything bound to Klipper: `!!` errors,
  shutdowns, TMC flags, host throttling, MCU and CAN problems, and the
  `M118 MPU_NOTIFY` macro echo for the user's own macros (see
  [plugin-api.md](plugin-api.md#notifications)).
- Dedup (100 ms), the history cap (200 groups), the toast cap (5 groups), the ignore
  patterns and the sound for `critical` live in the center and apply to every author
  alike. Dedup and stacking compare printer, author, severity, normalized text,
  label and sanitized actions; ignore patterns still match only text. Accepted
  repeats join one toast and history entry while less than 60 seconds have passed
  since the last accepted repeat. Repeats dropped by dedup do not extend that window.
  A group shows `×N`, moves to the top and becomes unread and visible again on a
  repeat; the bell counts unread groups. Critical sound plays for each accepted
  repeat. Patterns and the sound flag are device-global (`settings.ui.notifications`);
  the history lives in memory.
- Closing a toast, or using "Hide all" above multiple toasts, hides the pending
  popups and marks them read while keeping their history entries. Closing an entry
  in the list removes it and any matching toast; "Dismiss all" clears the entire
  history, even when the list is filtered.

## What is deliberately not in the host

- a shared bus between plugins, shared state, `emit/on` (the fleet index and the
  notification center above are one-way plugin → host publications, not a bus:
  plugins do not read each other's records);
- granular permissions, capabilities, priority, "best provider";
- request mutation by guards and guard priorities;
- auto-updating remote plugins from the network;
- a backend/server for storing settings.

## Development

```bash
npm run dev            # Vite dev server (host + serving extensions/)
npm run dev:mock       # Vite + two independent virtual Moonraker printers
npm run test:mock-browser # Chromium UI scenarios against the virtual printers
npm run build          # production build of the host into host/dist
npm run typecheck      # tsc --noEmit
npm run svelte-check   # checking .svelte files
npm test               # vitest (node and jsdom projects)
```

Tests live next to the code (`__tests__/`, `*.test.ts`). Most run in Node;
`*.dom.test.ts` use jsdom. Svelte effects (`$effect`) do not run in the Node
project, so code that must be testable there is moved into pure functions
(example: `hotkeys.ts` + an explicit `checkConflicts()` in the manager).

### Mock Moonraker for development

Run `npm run dev:mock` and open `http://127.0.0.1:5174`. The launcher starts a
separate Moonraker-like HTTP/WebSocket server for each virtual printer on ports
17125 and 17126. This dedicated UI origin seeds exactly two local printer records:
**Mock Ready** and **Mock Klipper Error**. It does not read printer URLs stored for
the ordinary dev origin. The command stops both mock servers with Vite.

The ready printer has three original G-code examples with metadata and SVG thumbnails,
config and log files, mixed print history, temperature and host monitoring samples,
a snapshot camera, bed mesh profiles and a 40-second simulated print. Printing,
heating, movement, file and webcam management, bed mesh calibration and manual Z
probing change in-memory state and send Moonraker-shaped deltas. Restart Klipper on
the error printer to recover it. Restart Moonraker to exercise a socket reconnect.
Camera image addresses are absolute so the UI can reach the separate printer port.
Unsupported RPC and G-code methods return errors; real camera streams, external
services, update actions and hardware-specific calibrations are not simulated.
Mock files and server state reset when the command restarts. Browser layout settings
on port 5174 may persist until that origin's site data is cleared.

`npm run test:mock-browser` starts the same UI and server, then uses Playwright with
Chromium to exercise built-in actions and verify their results. It checks page overflow
at 390, 768 and 1440 px and key screens in RTL. Install the browser once with
`npx playwright install chromium` if it is not already present. CI runs the command.

`tools/mock-moonraker/` separates printer state, request handlers and the Node
server from the Vite launcher. `createMockSessionStore()` creates isolated pairs and
expires idle pairs, so a future project site can route each visitor to its own
session without changing the scenario engine. Public site routing and hosting are
not part of the local command.

## Repository layout

```
host/            the host application (src/core, src/components, src/pages, src/i18n, src/styles)
plugin-sdk/      types, define-element, Svelte hooks
plugins/         core plugins (+ plugins/shared — shared UI bricks and parsers)
extensions/      the provisioning folder of remote plugins (+ index.json)
tools/           for development and CI: extensions-sync.cjs, registry-pack.cjs, pack-release.sh
deploy/          install.sh (menu: `tessera`, it also writes the nginx site), install-ext.sh and tessera-ext.py (`tessera-ext`, the service)
docs/            this documentation (ru/ and en/)
```

`plugins/shared/*` is the shared code of the core plugins (file table, editor,
dialogs, parsers). It is **not** a data channel between plugins but UI bricks that the
core plugins import statically. A remote plugin does not use this code: it is
self-contained and carries its dependencies in its bundle.

## Plugin-owned actions

The bootstrap creates the host context and action registry before module activation. The loader stages each generation, then publishes its operations. UI surfaces and the keyboard manager invoke the same owner-scoped executor. [Plugin-owned actions](plugin-api.md#plugin-owned-actions)
