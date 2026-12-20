# PluginApi reference

`PluginApi` is the only object through which a plugin talks to the host. The host
puts it into the `api` property of each of the plugin's Custom Elements. Types
are in [`plugin-sdk/src/types.ts`](../../plugin-sdk/src/types.ts).

All getters read the current state on every access (printer, theme, language),
so you can keep the `api` object for as long as you like.

Stable plugin API 1.0 requires an explicit printer ID for Moonraker and settings.
The beta shortcuts `moonraker()` and `settings` were removed, and 0.x plugins are
not imported by a 1.x host.

```ts
interface PluginApi {
  readonly pluginId: string;
  readonly manifest: PluginManifest;

  // printers
  readonly printer: PrinterInfo;            // active (sugar)
  readonly printers: PrinterInfo[];         // the whole registry, read-only
  setActivePrinter(id: string | null): void;
  onPrinterChange(cb: (printer: PrinterInfo) => void): () => void;
  onPrintersChange(cb: (printers: PrinterInfo[]) => void): () => void;

  // Moonraker
  moonrakerFor(printerId: string): MoonrakerProxyHandle;

  // settings
  settingsFor(printerId: string): PluginSettingsApi;

  // environment
  i18n: { t(key, params?): string; readonly locale: string };
  readonly theme: { current: 'light' | 'dark' };
  onLocaleChange(cb: (locale: string, dir: 'ltr' | 'rtl') => void): () => void;
  onThemeChange(cb: (theme: 'light' | 'dark') => void): () => void;

  // fleet search and filters
  readonly fleet: {
    publish(printerId: string, entry: FleetIndexEntry): void;
    retract(printerId: string): void;
  };

  // notification center (write only, 0.10)
  readonly notifications: { push(n: NotificationInput): void };

  // proxy to the plugin's external services from manifest.services (0.13)
  readonly services: PluginServicesApi;

  // guards
  guards: { resume(token: string, decision: 'accept' | 'deny', reasonKey?: string): void };
}

interface NotificationInput {
  severity: 'critical' | 'error' | 'info';
  text: string;          // already translated
  label?: string;        // short source caption, translated; defaults to the plugin name
  printerId?: string;    // defaults to the active printer
  actions?: NotificationActionInput[]; // up to two plugin-owned elements (0.14)
}

interface NotificationActionInput {
  element: string;       // registered Custom Element tag
  params?: MpuParams;    // string values only
}

interface FleetTag { id: string; labelKey: string; icon?: string; order?: number }
interface FleetIndexEntry { tags: FleetTag[]; searchText: string }

interface PrinterInfo { id: string; name: string; url: string }
```

---

## Identification

| Member | Description |
|---|---|
| `pluginId` | your plugin's `manifest.id` |
| `manifest` | the prepared (sanitized) manifest. Invalid contributions are already removed; `component` has already been replaced by `element` |

---

## Plugin-owned actions

Core Widgets 4.0.0 routes Camera widget controls, dialogs and the Fleet camera selector through actions. Camera save and delete use the printer captured at invocation; the viewer's local arrow and Escape keys invoke the same actions without adding dashboard-wide hotkeys.
Its Filament Sensors widget, chip and chip picker also use actions. Sensor G-code runs on the printer captured at invocation; the chip's Enter, Space and Escape keys remain local to that chip.
The Jobs Queue widget and Fleet dialog use actions for their controls and queue commands. Commands and returned queue status stay with the printer captured at invocation; failed clear requests leave confirmation open. Jobs Queue declares no hotkeys.
The LEDs widget, header, chip, picker and Fleet panel also use actions. G-code and per-printer template visibility use the captured printer; color dragging and slider drafts stay local until a value is committed. Local Escape closes LED menus through a view action, without adding global hotkeys.
The Limits widget uses printer actions for committed and reset slider values, including values sent by a replacement slider. Its section toggles use view actions. Each field retains its latest committed value while an earlier request is busy; pending values are dropped when the printer changes or the widget unmounts. Limits has no hotkeys.
The Macros widget, header, chip and chip picker use actions for their controls. Macro runs and per-printer settings stay on the originating printer; menus, confirmation and picker selection use the mounted view. Parameter entry and drag movement remain local until submitted. The chip's Enter, Space and Escape keys invoke local actions; Macros adds no global hotkeys.
The Outputs widget, chip and chip picker also use actions. Committed fan and pin values use the captured printer; section, popover and picker controls use the mounted view. Slider movement stays local, and the last committed value of each output is retained while its printer action is busy. Enter, Space and Escape remain local to the chip; Outputs adds no global hotkeys.
The Temperature widget, header, chip, chip picker and Fleet panel use actions for committed targets, chart controls, hold time and menus. Printer commands and saved settings use the printer captured by the action; menus and picker controls use the mounted view. Target drafts stay local, and the newest committed target per sensor waits while its printer action is busy. A failed chip target leaves its editor open. Enter, Space and Escape remain local to the chip; Temperature adds no global hotkeys.
The Tools widget, header, Tuning chip and picker use actions for commands and controls. Motion, homing, extrusion and Force Move are never replayed after a busy result. Printer settings and tuning commands use the captured printer; rapid tuning commits retain the newest value per field. Tuning editors stay open on command failure. Local coordinate Enter and chip Enter, Space and Escape use actions without adding global hotkeys. Fleet Position is read-only.

Jobs 5.0.0 routes its shortcuts, built-in file tables, 3MF inspector and Fleet dialog controls through actions. System 6.0.0 routes its existing shortcuts, Machine page, right panel, status surfaces, power chip and Fleet controls through the same API. Printer operations stay bound to the printer selected when the action begins.

Plugin API 1.3 lets a plugin share an operation between its own buttons and keyboard bindings. Console, G-code Preview, Calibrations and History use this across their surfaces. Calibrations also routes its chips, overlays and Fleet Health section through actions: printer commands use the printer captured at invocation, while tab and display controls use their mounted view. Config 5.0.0 routes its shortcuts and commands from the file tables, editor, image viewer, banners and recovery notifications through actions. History 5.0.0 routes its page, print card, table and Fleet statistics controls through actions. Native text editing and pointer movement remain local input. Preview shortcuts remain page-scoped and act on one mounted view; widget controls invoke actions in their own view. Contributions to another plugin belong to the separate extension-point contract.

```json
{
  "pluginApi": "1.3",
  "actions": [
    { "id": "refresh", "target": "printer", "titleKey": "acme.refresh", "handler": "refresh" }
  ],
  "hotkeys": [{ "id": "refresh", "action": "refresh", "scope": "plugin", "keys": "Alt+R" }]
}
```

```ts
/** Queries the printer selected at invocation, including after asynchronous work. */
export async function refresh(api: PluginApi, ctx: ActionContext, signal: AbortSignal) {
  if (!ctx.printerId || signal.aborted) return;
  const handle = api.moonrakerFor(ctx.printerId);
  const info = await handle.request('printer.info');
  if (!signal.aborted) displayInfo(ctx.printerId, info);
}

/** Connect a mounted button and release its subscription on unmount. */
function bindRefresh(api: PluginApi, button: HTMLButtonElement) {
  const view = api.actions.view(button);
  const render = () => { button.disabled = !view.state('refresh').enabled; };
  const click = () => { void view.invoke('refresh'); };
  render();
  const off = api.actions.onChange(render);
  button.addEventListener('click', click);
  return () => { off(); button.removeEventListener('click', click); };
}
```

The manifest handler receives `(api, context, signal)`. The optional `isEnabled` export receives `(api, context)` and must return a boolean synchronously. Use the stable local ID (lowercase letters, digits and hyphens, starting with a letter). The host supplies the owner. Translate `titleKey` and optional `descriptionKey` through the plugin locale. An action may have any number of buttons and named bindings.

For runtime operations set `manifest.setupActions` to a synchronous module export receiving `api`. It runs once on enable, before a page is opened, and may return a cleanup function. Call `api.actions.register({ id, titleKey, target, execute, isEnabled? }, bindings?)` from setup or from a mounted UI. Here `execute(context, signal)` and `isEnabled(context)` close over the plugin API. Each binding references that action. Registration returns an idempotent disposer. A duplicate ID throws and leaves the previous operation running. Disable or reload revokes the whole generation, including listeners. Call `api.actions.invalidate()` when plugin data changes availability.

```ts
/** This plugin mounts a single editor. Its shortcut exists only while that editor is open. */
function mountEditorAction(api: PluginApi, input: HTMLInputElement) {
  const view = api.actions.view(input);
  const remove = api.actions.register({
    id: 'select-text', target: 'view', titleKey: 'acme.selectText',
    isEnabled: ctx => ctx.viewId === view.id && input.value.length > 0,
    execute: () => input.select(),
  }, [{ id: 'select-text', action: 'select-text', scope: 'plugin', allowInInputs: true }]);
  const changed = () => api.actions.invalidate();
  input.addEventListener('input', changed);
  return () => {
    input.removeEventListener('input', changed);
    remove();
  };
}
```


Targets are `app`, `printer` and `view`. The host captures `printerId`, `pageId`, `viewId` and a copy of the string map passed to `invoke(id, params)`. A printer target requires a configured printer. A view target requires a live, visible plugin surface. Resolve views after mounting. Select rows by stable item IDs in params. Use the captured printer for every subsequent request, setting and notification. Switching tabs does not retarget running work.

A pending action is busy per app, printer or view according to its target. The returned Promise resolves to `done`, `busy`, `unavailable`, `cancelled` or `failed`. Return the actual Promise from the handler. Unmounting cancels view operations. Unregistering cancels outstanding operations of that registration. Check the abort signal before later side effects. Requests already delivered to Moonraker keep their normal semantics.

## Printers

### `printer`

The active printer: `{ id, name, url }`. A getter: it returns a fresh object each
time. **With no active printer** — `{ id: '', name: '', url: '' }`.

### `printers`

The whole printer registry (a read-only copy). Order = tab order.

### `setActivePrinter(id)`

Changes the active printer in the host (switches the tab). The page address
(hash) is not rewritten by the host in this case; clicking a printer tab, unlike
this call, navigates to that printer's dashboard. `null` clears the active printer.

### `onPrinterChange(cb)` → `unsubscribe`

The callback receives the new active printer. It also fires when the active
printer's URL changes, with the same `id`. It is **not called** when the active
printer is cleared (`null`) or renamed (use `onPrintersChange` for renames). It is
not called immediately on subscription — read the initial value from `api.printer`.

### `onPrintersChange(cb)` → `unsubscribe`

Any registry change: add, rename/URL change, removal, import. The callback
receives the whole current list.

---

## Moonraker

### `moonrakerFor(printerId)`

A full-featured handle (with guards) of any printer, regardless of the active one.
Use it in fleet mode and whenever a plugin works with several printers.

Semantics:

- the printer must exist, otherwise an `unknown printerId` exception is thrown;
- the handle object is **stable** between calls (cached per plugin) — you can keep
  it in module state;
- the handle is bound to `printerId` but resolves `url` lazily → the handle object
  survives a URL change in Settings and the Retry button. **Registrations do not:**
  both replace the connection, and `subscribe`, `onNotify`, `onReady` and `poll` made
  earlier stop working, with no event about it. A URL change reaches you through
  `onPrinterChange` for the active printer (see
  [moonraker-proxy.md](moonraker-proxy.md#connection-state));
- after the printer is **removed** the handle is inert: `request` is rejected,
  `subscribe`/`onNotify`/`poll` are no-ops, `readyState === 'closed'`. The
  connection is not brought up again.

The complete description of `MoonrakerProxyHandle` is in [moonraker-proxy.md](moonraker-proxy.md).

---

## Settings

A plugin's settings are arbitrary JSON values under string keys in `localStorage`
(see [settings.md](settings.md)). There are two storage modes, controlled by the
user (the plugin's sync toggle):

- **sync off (default)** — separate settings per printer;
- **sync on** — one set of settings for all printers on the device.

The API is the same in both modes, and the host picks the namespace.

```ts
interface PluginSettingsApi {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  onChange(cb: (key: string, value: unknown) => void): () => void;
}
```

### `settingsFor(printerId)`

Returns a specific printer's settings. A non-existent `printerId` throws, and the
returned object is stable. Stable plugin API 1.0 has no active-printer settings shortcut.

### `onChange` specifics

The callback is invoked as **`cb('', allSettings)`**: the key is always an empty
string and the value is the **whole** settings object of the plugin. The host does
not tell you which key changed.

```ts
api.settingsFor(printerId).onChange((_key, all) => {
  const next = (all as Record<string, unknown>).theme;
  if (next !== current) { /* ... */ }
});
```

### In practice

- Set defaults on read: `api.settingsFor(printerId).get('limit') ?? 50`
  (`manifest.defaultSettings` is currently not applied by the host).
- Do not compare the `key` argument of `onChange`: it is always `''`. Re-read the keys you
  care about. Built-in plugins use `useSetting` / `watchSettings`
  ([plugin-development.md](plugin-development.md#reading-settings-reactively-core-plugins)).
- Name keys with an area prefix (`columns:page:gcodes`).
- Store compact values. Everything sits in `localStorage` (the browser limit is
  about 5 MB per origin).
- Do not store secrets: settings end up in the Settings → About / Debug export
  (only the host's own authorization tokens are left out of it). A token or API key of an
  external service belongs in [`api.services`](#services): it is kept on the printer and
  never returns to the browser.

---

## Fleet

<a id="fleet"></a>

`api.fleet` lets a **fleet panel** (see [surfaces.md](surfaces.md#6-fleet-panels))
or a persistent plugin overlay feed the search box and filter popover of fleet mode.
It is a plugin → host data
channel (the other one is [`api.notifications`](#notifications), write only; the rest are signals: `mpu:banner-expand`, `mpu:banner-collapse`,
`mpu:auth-logout`); the host stores the values and never interprets them.

```ts
api.fleet.publish(printerId, {
  tags: [{ id: 'printing', labelKey: 'acme.filter.printing', icon: 'print', order: 0 }],
  searchText: 'benchy.gcode',
});
api.fleet.retract(printerId);   // when the state disappears or the surface goes away
```

- `tags` — one checkbox per distinct `id` across all printers, with a counter.
  The label is `i18n.t(labelKey)`; `icon` is a name from the shared icon set;
  `order` sorts the options. Users choose whether any (OR, the default) or all
  (AND) selected tags must match. Search text is AND-ed with the tag result.
  The mode and selection reset when fleet mode closes; Reset clears the selection
  and search while keeping the mode until then.
- `searchText` — matched as a case-insensitive substring. The host already matches
  the printer name itself, so put only extra text here (for example the file being
  printed).
- `publish` replaces the previous record of **your plugin** for that printer;
  identical records are ignored, so it is cheap to call from an effect. Unknown
  printers are ignored. Limits: 16 tags, 512 characters of text.
- A persistent overlay can publish printer-specific state while Fleet is closed;
  retract it when that state disappears or the overlay unmounts.
- Do not publish what is not useful for search or filtering — the index is shared,
  not a storage.

---

## Notifications

<a id="notifications"></a>

`api.notifications` puts a message into the **host notification center**: a toast, a
badge on the bell above the right panel's "Collapse menu" button, and an entry in the
list. It is available with `pluginApi: "0.10"` and newer.

```ts
api.notifications.push({
  severity: 'error',                                   // 'critical' | 'error' | 'info'
  text: api.i18n.t('acme.heater.drift', { heater }),   // already translated
  label: api.i18n.t('acme.heater.source'),             // optional
  actions: [{ element: 'acme-heater-help', params: { heater } }], // optional, 0.14
});
```

- Only writing exists. A plugin cannot read, list or subscribe to notifications: the
  center is not a channel between plugins. The author is set by the host, so the
  entry is signed with your plugin's name when there is no `label`.
- `text` is translated by the caller at the moment of the call and is not retranslated
  when the language changes. Newlines become spaces; over 240 characters it is cut
  with `…`. An empty text is dropped.
- `label` is a short caption of the source (at most 40 characters), for plugins
  that report several kinds of events.
- `printerId` attributes the message to a printer; by default it is the active one.
  A background monitor that watches several printers must pass it explicitly.
- Events with the same printer, plugin, severity, normalized text, label and
  sanitized actions within 100 ms are deduplicated. Later matching events join one
  toast and history entry while each accepted repeat arrives within 60 seconds of
  the previous one. The group shows its occurrence count; deduplicated events do
  not count or extend the window. The user can filter messages by regular expression
  and enable a sound for `critical`; both apply to all plugins.
- With `pluginApi: "0.14"`, `actions` may contain at most two registered Custom
  Elements owned by the publishing plugin. The host passes the author's `PluginApi`
  and a copied map of string `params`, but does not interpret the action or keep a
  callback. Malformed and unavailable elements are omitted without dropping the
  notification. The toast and history may mount independent instances at the same
  time, so an action must not rely on singleton component state. Sanitized actions
  participate in deduplication and stacking; ignore filters still use only text.
- Do not use it for chatter: each distinct group adds a toast and a history entry,
  and a repeat can bring a hidden group back. Report what the user must notice
  (an alarm, a failure), not progress.

### From Klipper macros: `M118 MPU_NOTIFY`

A Klipper macro, which is not a plugin, can raise a notification too:

```
M118 MPU_NOTIFY <critical|error|info> <text>
```

Klipper echoes `M118` as `echo: MPU_NOTIFY …` in `notify_gcode_response`, and
`@core/system` turns that line into a notification (the caption is "Klipper macro").
The severity is case-insensitive, and the text is the rest of the line. This is an
input from outside the browser and works only while `@core/system` is enabled and the
printer is connected. A plugin should use `api.notifications.push`, not this route.

---

## Services

<a id="services"></a>

`api.services` reaches an **external HTTP service** of the plugin (Obico, a camera
server, a cloud API) through a proxy on the printer. It is available with
`pluginApi: "0.13"` and newer. Use it when the browser cannot call the service itself:

- the service sends no CORS headers, so a request from the Tessera page fails;
- the page is served over HTTPS and the service speaks plain `http://` (mixed content);
- the request needs a secret (token, API key) that should not live in the browser.

The proxy is part of the `tessera-ext` service of this Tessera host
([deployment.md](deployment.md#the-tessera-ext-service-installing-from-the-ui)). It is shared by
all printers of the host and is authorized with the Moonraker of the printer that serves the
host, like installing plugins.

**1. Declare the service in the manifest.** The proxy reads the declaration from the
*installed* manifest; a request can never change the header or the paths.

```json
"pluginApi": "1.0",
"services": [
  { "name": "obico", "authHeader": "X-Api-Key", "allowPaths": ["api/v1/", "media/"] }
]
```

| Field | Meaning |
|---|---|
| `name` | unique within the plugin, `[a-z0-9][a-z0-9-]{0,31}` |
| `authHeader` | header that carries the secret (`X-Api-Key`, `Authorization`, …); none — the service takes no secret. Headers the proxy owns (`Host`, `Cookie`, `Content-Type`, `Accept`, …) are refused |
| `authPrefix` | text before the secret, e.g. `"Bearer "`; default none |
| `allowPaths` | 1–20 path prefixes the proxy forwards, relative to the service address, no leading `/`, no `..`; a prefix without a trailing `/` matches a whole path segment |

An invalid declaration is ignored as a whole: the service then does not exist for the proxy.

**2. Let the user set the address and the secret** (your settings UI):

```ts
interface PluginServicesApi {
  status(name: string): Promise<ServiceStatus>;
  configure(name: string, config: { url: string; secret?: string }): Promise<ServiceStatus>;
  remove(name: string): Promise<void>;
  fetch(name: string, path: string, init?: ServiceRequestInit): Promise<Response>;
}
interface ServiceStatus { name: string; configured: boolean; url: string | null; hasSecret: boolean }

await api.services.configure('obico', { url: 'http://192.168.1.20:3334', secret: token });
const { configured, hasSecret } = await api.services.status('obico');
```

- The address is `http(s)://host[:port][/base]`, without a login, query or fragment; private
  addresses are allowed (a self-hosted service lives in the LAN). The trailing `/` is removed.
- The secret is printable ASCII, at most 4096 characters. It is **write only**: `status` tells
  whether one is saved, never its value. `configure` without `secret` keeps the saved one, `''`
  clears it. Show an empty password field with "saved" next to it instead of the value.
- The user can do the same in a terminal: `tessera-ext service set <plugin> <name> <url>`.

**3. Make requests:**

```ts
const res = await api.services.fetch('obico', 'api/v1/printers/');
if (res.ok) printers = await res.json();

await api.services.fetch('obico', `api/v1/printers/${id}/`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ action_on_failure: 'PAUSE' }),
});
```

- `path` is relative to the service address: no leading slash, already percent-encoded, may
  carry `?query`. Its decoded path must match an `allowPaths` prefix at a whole segment
  boundary. The proxy sends a canonical encoded path and refuses double-encoded escapes.
- The answer of the service comes back as a `Response` **whatever its status** (a 404 of the
  service is a 404 `Response`). Redirects are not followed: the proxy refuses them, so check
  trailing slashes in your paths.
- Only `Accept`, `Accept-Language` and `Content-Type` reach the service; the proxy adds the
  secret. The Moonraker token, cookies and other headers never leave the printer.
- Methods: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`. Request body up to 1 MiB, answer up to
  16 MiB, 30 s timeout. Answers are served with `Content-Security-Policy: sandbox`: show images
  from them through `URL.createObjectURL(await res.blob())`; `<img src>` to the proxy does not
  work, every request needs the plugin header the host adds.

**Errors.** When the proxy itself refuses or is missing, the promise rejects with a
`ServiceError` (recognise it by `name === 'ServiceError'`; plugins import SDK types only):

| `status` | Meaning |
|---|---|
| `0`, `unavailable: true` | this Tessera has no proxy: dev server, `tessera-ext` service turned off, a Tessera older than 0.13 |
| `401` | not logged in to the host's Moonraker |
| `403` | the path is outside `allowPaths` |
| `404` | the service is not declared, or the plugin is not installed through `tessera-ext` (plugins added by URL have no proxy) |
| `409` | the service is not set up yet: ask the user for the address |
| `502` | the service is unreachable, redirected, or answered more than 16 MiB |
| `503` | the host was installed before 0.13: the proxy cannot save settings until `tessera update` |

The plugin id only keeps services of different plugins apart: all plugins run in the same
page, so this is not an isolation boundary between them.

---

## Environment

### `i18n`

```ts
api.i18n.t('hello.title');
api.i18n.t('hello.greeting', { name: 'Voron' });  // "Hello, {name}" → "Hello, Voron"
api.i18n.locale;                                  // 'ru'
```

All dictionaries, the host's and every plugin's, merge into one catalog per locale,
and the last registered value of a key wins, so prefix your keys. A key is looked up
in the locale, its base language, then `en`. If the key is found nowhere, `t` returns
**the key itself**. Substitutions are `{name}`, with `string | number` values. Details are in
[i18n-and-theming.md](i18n-and-theming.md).

### `onLocaleChange(cb)` → `unsubscribe`

`cb(locale, dir)` on a language change. `dir` is `'ltr'` or `'rtl'`.

### `theme`

`api.theme.current` is `'light' | 'dark'` (a getter). CSS variables are almost
always enough for styling; you need the theme if you draw in `canvas`/WebGL and
resolve colors yourself.

### `onThemeChange(cb)` → `unsubscribe`

`cb(theme)` on a theme or high contrast change; `theme` remains `'light' | 'dark'`.
A change of the user's *accent color* does not
raise an event — read `--accent` through `getComputedStyle` when drawing.

---

## Guards

### `guards.resume(token, decision, reasonKey?)`

Called by a guard plugin **after** its handler returned `{ action: 'freeze' }` and
the user made a decision:

- `'accept'` — the chain continues from the next guard; if there are no more
  guards, the request goes to Moonraker;
- `'deny'` — the request is rejected with your guard's attribution (`reasonKey`
  becomes part of the reason).

`token` is the one the handler received as its second argument. An unknown or
expired token is ignored (the host writes a console warning). More in
[guards.md](guards.md).

---

## Extensions

`api.extensions` is the owner side of [extension points](surfaces.md#10-extension-points):
`list`, `resolve`, `onChange`, `mount`, `invoke`, `choice` / `setChoice`, `openChooser`.
Every `pointId` is an id of a point declared by **your** plugin. A contribution mounted
through `mount` gets the extension's own api, not yours. Svelte owners use
`ExtensionPoint` from `@sdk/svelte`.

## Typical patterns

### Subscribe and re-subscribe when the printer changes

```ts
let unsubscribe = () => {};

function bind() {
  unsubscribe();
  if (!api.printer.id) return;                       // no active printer
  unsubscribe = api.moonrakerFor(api.printer.id).subscribe(
    { extruder: ['temperature', 'target'] },
    (delta) => render(delta.extruder),
  );
}

bind();
const offPrinter = api.onPrinterChange(bind);

// in disconnectedCallback:
unsubscribe(); offPrinter();
```

### Working with a specific printer (fleet)

```ts
const handle = api.moonrakerFor(printerId);
const off = handle.subscribe({ print_stats: ['state', 'filename'] }, render);
```

### Reacting to a printer removal

```ts
api.onPrintersChange((printers) => {
  if (!printers.some((p) => p.id === myPrinterId)) teardown();
});
```
