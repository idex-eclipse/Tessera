# Surfaces (plugin contributions) reference

A "surface" is a place in the host's UI where a plugin can mount its Custom
Element. The host owns the place itself (layout, z-order, showing/hiding the
container); the plugin owns the content.

| Surface | Manifest | Where it lives | Who decides whether to show it | Remote |
|---|---|---|---|---|
| [Page](#1-pages) | `pages[]` | the main area, a sidebar entry | the user (Settings → Pages) | yes |
| [Widget](#2-widgets) | `widgets[]` | the dashboard grid | the user (dashboard layout) | yes |
| [Banner](#3-banners) | `banners[]` | top of main, in flow | the **plugin** | yes |
| [Collapsed banner](#collapsed-view) | `collapsedBanners[]` | the row of a collapsed banner | the **plugin** | yes |
| [Overlay](#4-overlays) | `overlays[]` | above main and the right panel | the **plugin** | yes |
| [Chip](#5-quick-access-chips) | `chips[]` | the strip under the banners | the user (edit mode) | yes |
| [Fleet panel](#6-fleet-panels) | `printerPanels[]` | a printer card in fleet mode | the user (panel editor) | yes |
| [Hotkey](#7-hotkeys) | `hotkeys[]` | global | the user (Settings → Hotkeys) | yes |
| Right panel | `rightPanel` | the column on the right | — | **no** (`@core/system` only) |
| [Extension](#10-extension-points) | `extensions[]` | a point of another plugin | the owner places it; mode and the user decide | yes |

Layers, top to bottom:

```
auth overlay          — 900, login prompt (host only)
toasts                — 550, notification center (host only)
notification center   — 450, the list beside the right panel (host only)
host dialogs          — 300, confirmations and settings dialogs
printer tabs menu     — 250
fleet mode            — 200, full-screen drawer
offline-overlay       — 100, connection status (host only; hidden on Settings)
plugin overlays       — 60, modal windows
side panels, narrow   — 40, menu and right panel over the content
right panel           — 30, the column on the right
edit toolbar, narrow  — 10, pinned while the page scrolls
banners               — in flow at the top of main (push content down)
chip strip            — in flow under the banners
main content          — dashboard / plugin page / Settings
```

## General rules for all surfaces

1. **One contribution — one Custom Element.** The `element` field is the tag the
   plugin registered in its module.
2. **The host passes `api` and `params`** as properties (see
   [plugin-development.md](plugin-development.md#4-the-custom-element-contract)).
3. **The host does not read business data.** Everything a surface shows, it gets
   from Moonraker itself. The only exception is the opaque fleet index (tags and
   search text that fleet panels publish; the host never interprets them — see
   [architecture.md](architecture.md#fleet-index)).
4. **A single visual language** — the panel (see
   [i18n-and-theming.md](i18n-and-theming.md#panel-language)).
5. The host mounts the element when the surface appears on screen and unmounts it
   when it disappears. Release subscriptions in `disconnectedCallback`. **When the
   `params` object changes the host replaces the element with a new one**, so state
   held inside it is lost: a banner on a change of `mode`, `route` or `narrow`, a chip
   on `edit` or `narrow`, a widget body on the route query or `narrow`. Keep what must
   survive in settings or at module level.
6. For pages and widgets, `id`/`type` are global names — use a plugin prefix.

---

## 1. Pages

```json
{
  "pages": [
    { "id": "acme-hello", "titleKey": "hello.title", "icon": "file",
      "element": "acme-hello-page" }
  ]
}
```

| Field | Description |
|---|---|
| `id` | page identifier; **globally unique** (see below) |
| `titleKey` | i18n key of the name in the sidebar |
| `icon` | name of a built-in host icon (the "file" icon by default) |
| `iconSvg` | a custom icon: an SVG string. You may omit it from the manifest and export `pageIcons: Record<string,string>` from the module instead — the loader substitutes `pageIcons[icon]` |
| `element` | the page's CE tag |

**Route:** `#/p/<printerId>/<pageId>?<query>`. The page receives the query as
`params` (`?file=a.gcode` → `params.file`). This is how deep links work: another
plugin (or the user) can send someone to your page with
`#/p/<printer>/<pageId>?file=…`.

**Visibility.** The pages of all registered plugins appear in the sidebar. The
user can hide a page for a specific printer in Settings → Pages. A page is visible
by default.

**The page title** is not drawn by the host: the name is set by the sidebar entry;
inside the page use panel headers.

**Layout.** A page occupies main below the banners and chips and scrolls there; on a
narrow screen main scrolls as a whole, banners and chips included. The
recommended structure is a vertical stack of panels. A grid of several
independently scrolling panels is acceptable if they form one working surface
(example: the console — log + command reference).

**Identifier.** A page is looked up by `id` among *all* plugins and visibility is
stored by the bare `id`: two plugins with the same page `id` conflict.

---

## 2. Widgets

```json
{
  "widgets": [
    {
      "type": "acme-gauge",
      "provider": "acme/hello",
      "titleKey": "hello.gauge",
      "element": "acme-gauge-widget",
      "headerElement": "acme-gauge-header",
      "defaultSize": { "w": 4, "h": 3 },
      "minSize": { "w": 2, "h": 2 }
    }
  ]
}
```

| Field | Description |
|---|---|
| `type` | the widget kind (`temperature-graph`, `camera`, …) |
| `provider` | the concrete implementation; usually `manifest.id` |
| `titleKey` | i18n key of the title; **the title is drawn by the host** in the card header |
| `element` | the widget body CE |
| `headerElement` | a CE the host puts in the card header to the right of the title (buttons, toggles), or on a second line when it does not fit; `params` = `{}` |
| `defaultSize` | size in grid cells when added; 4×3 by default |
| `minSize` | minimum size on resize; 2×2 by default |

### type and provider

A widget is a **`type` + `provider`** pair. Several plugins can offer different
providers for one `type`; the user chooses the provider in the widget card (the
switch appears only if there is more than one provider). If no choice was made,
the first registered one is used. To *replace* a built-in widget, register the same
`type` with your own `provider`.

The choice applies only to the default dashboard. A customized layout stores the
`provider` of each placed widget, so there the switch changes nothing: remove the
widget and add it again with the other provider.

The types from which the host assembles the default dashboard:
`tools`, `temperature-graph`, `console`, `outputs`, `jobs-table`,
`gcode-preview`, `bed-mesh`, `camera`, `macros`.

### Grid

12 columns, row height `--grid-row-height` (80px); when the dashboard itself is
narrower than 768px (not the window: the sidebar and right panel count) the grid
becomes a single column, and a widget still occupies its `h` rows, so its height
is always definite. The layout is stored per printer
(`dashboardLayout`) and edited in `#/dashboard?edit=1` mode.

### Parameters

The widget body receives `params` = the dashboard route's query parameters (for
example `preview: <file>` on a preview deep link) plus `narrow` (see
[Narrow screens](#9-narrow-screens)). In edit mode the host shows placeholder cards
instead, so the body and `headerElement` are not mounted.

### Widget design

A widget is a smaller page: the same panel visual language, higher content
density, secondary things hidden, actions in the header (via `headerElement`) or
moved into a menu / opening the full page.

---

## 3. Banners

```json
{ "banners": [ { "id": "acme-warn", "element": "acme-warn-banner" } ] }
```

A banner is a block in the flow at the top of main. Banners of all plugins stack
in registration order and **push** the content down (they do not cover it).

- **The plugin decides visibility.** The host always mounts the element; when
  there is nothing to report, the element must render *nothing* (empty content
  without height).
- `params = { mode, route, narrow }`:
  - `mode` — `'expanded'` or `'collapsed'`: `'collapsed'` while the host shows the
    [collapsed view](#collapsed-view) instead of this banner. On a wide screen also
    while scrolled down (threshold 32px, back to `'expanded'` at the top), although
    the banner stays on screen then;
  - `route` — `'dashboard'` | `'plugin-page'` | `'settings'`;
  - `narrow` — `'true'` | `'false'`, see [Narrow screens](#9-narrow-screens).
- The `scope` field is declared in the type but is not applied by the host —
  filter by `params.route` yourself.
- **Manual control.** A banner can request the expanded or collapsed state with
  bubbling events:

  ```js
  this.dispatchEvent(new CustomEvent('mpu:banner-expand',   { bubbles: true, composed: true }));
  this.dispatchEvent(new CustomEvent('mpu:banner-collapse', { bubbles: true, composed: true }));
  ```

  `expand` shows this banner in full even when the host would collapse it, like a tap
  on its collapsed row; `collapse` returns it to what the host decides. This does not
  affect other banners. On a wide screen they also hold `mode`, which is shared by all
  banners: after `expand` until the user scrolls back to the top, after `collapse`
  until the next `expand`.
- A banner **does not duplicate** the offline overlay: a banner is the state of
  Klipper/the plugin, the offline overlay is the connection to Moonraker.

### When the host collapses banners

The host tries to keep banners visible and removes them step by step, measuring against
the height of main. Each step applies only if the previous one was not enough:

| Step | Condition | Result |
|---|---|---|
| 1 | a banner is taller than 35% | that banner is collapsed |
| 2 | the banners together take more than 40% | **all** of them are collapsed, so the styles do not diverge |
| 3 | the collapsed rows take more than 25% (two or more banners) | all of them go under a closed "Banners (N)" accordion |

On a narrow screen banners are always collapsed by default, and two or more are always
under the accordion (see [Narrow screens](#9-narrow-screens)).

A tap on a collapsed row expands only that banner; a thin button attached to its bottom
edge collapses it back. For that the host removes the bottom margin and bottom corner
radius of the element's root, so keep your banner's frame on the root. The state changes are animated, so a banner must not rely on its height being
final the moment it is shown.

### Collapsed view

```json
{
  "banners": [ { "id": "acme-warn", "element": "acme-warn-banner" } ],
  "collapsedBanners": [
    { "id": "acme-warn-collapsed", "banner": "acme-warn", "element": "acme-warn-banner-collapsed" }
  ]
}
```

While a banner is collapsed, the host shows a row with its collapsed view instead.
`banner` is the `id` of a banner of the same plugin; a contribution pointing to an unknown
banner is dropped with a warning.

- `params = { route, narrow }`. Like the banner, the element is always mounted.
- It is shown only while its banner has a non-zero height; render *nothing* when
  there is nothing to report.
- It is **display-only**: one line, no chrome of its own (the row provides it). A click
  bubbles up to the host and expands the banner; call `stopPropagation()` if you
  really need a control of your own.
- A banner without a collapsed view gets a row with the plugin's name.

---

## 4. Overlays

```json
{ "overlays": [ { "id": "acme-dialog", "element": "acme-dialog-overlay" } ] }
```

An overlay is a floating window (usually modal) above main and the right panel,
below fleet mode, the offline overlay and host dialogs. The typical case: a dialog the plugin opens based on
printer state (for example, confirming a manual probing step).

**How an overlay differs from an ordinary pop-up window.** A pop-up window (a
popover, or a dialog inside a page or widget) can only be shown by the plugin on
its own page, while its element is mounted. An overlay is a persistent surface: its
element is always mounted, so the plugin can show the window **on any page**
(unless a higher layer covers it) — for example, the manual-probing dialog appears even if the
user is on the console page at that moment. If a window only needs to exist inside
your own page, you do not need an overlay.

A side effect: since an overlay is always mounted, it is also a good place to start
background plugin logic that must live independently of pages (for example,
tracking the state of all printers for guards — see [guards.md](guards.md)).
Declare hotkeys for overlay actions that work on any page with `scope: 'global'`.
For keys active only inside a marked modal editor, use contextual `plugin` bindings
(see [hotkeys.md](hotkeys.md#modal-editor-bindings)).

How it works:

- The host mounts a **permanent layer** `position: fixed; inset: 0` with
  `z-index: var(--z-plugin-overlays, 60)`. The layer and its item wrapper have
  `pointer-events: none`, while **everything inside the wrapper, your element and its
  descendants, gets `pointer-events: auto`**.
- The element is always mounted (params `{}`); showing/hiding the content is the
  **plugin's own** job. When the window is closed the element must render nothing
  (otherwise its descendants would intercept clicks on the UI under the layer).
- For a modal window, make your own `position: fixed` backdrop and dialog inside the
  element, with a `z-index` within your layer.
- An overlay is for pop-up windows, not for persistent content.

A typical skeleton:

```js
class AcmeDialog extends HTMLElement {
  #open = false;
  connectedCallback() {
    this.#off = this.api.moonrakerFor(this.api.printer.id).subscribe({ manual_probe: ['is_active'] }, (d) => {
      this.#open = d.manual_probe?.is_active === true;
      this.#render();
    });
  }
  #render() {
    this.innerHTML = this.#open
      ? `<div class="backdrop"><div class="dialog">…</div></div>`
      : '';                                 // closed → empty
  }
}
```

---

## 5. Quick-access chips

A chip is a miniature glanceable element of the strip under the banners: a state +
one action. The strip is a "mosaic" of chips arranged by the user.

```json
{
  "chips": [
    {
      "type": "gauge",
      "provider": "acme/hello",
      "titleKey": "hello.chip.gauge",
      "element": "acme-gauge-chip",
      "pickerElement": "acme-gauge-picker"
    }
  ]
}
```

| Field | Description |
|---|---|
| `type` | chip type inside the plugin (`temperature`, `macro`, …) |
| `provider` | usually `manifest.id` |
| `titleKey` | section title in the add dialog |
| `element` | the chip's own CE |
| `pickerElement` | the CE catalog of available items for the add dialog |

### Model

The host stores **placement descriptors only** (`mpu:v2:settings:<printerId>`, key
`quickChips`): `{ instanceId, type, provider, id, label? }`. `id` is the key of
an "item" inside your plugin (sensor name, macro, device); the host does not
interpret it. What items exist and how they look is up to the plugin.

### Chip (`element`)

- `params = { chipId, chipLabel?, edit: '1' | '0', narrow: 'true' | 'false' }`. `chipId` is
  that same item `id`; `chipLabel` is the user's label.
- The chip root stretches to the full slot height (**80px**), width follows
  content; limit it on the plugin side (`max-width` + `text-overflow: ellipsis`).
- When the chips take more than 25% of the height of main on a wide screen, the host
  folds them into a closed "Quick access" accordion (never in edit mode). Unlike on a
  narrow screen, scrolling does not close it.
- Reveal the action with a **popover**, not by expanding the chip in place
  (otherwise the strip reflows). Open it **downward** by default (the strip sits under the
  banners and the header): `shouldOpenAbove()` and `shouldAlignToEnd()` from
  `plugins/shared/popover-align.ts` decide the side and the alignment (LTR/RTL).
  The strip can scroll at any viewport width, so the popover must always use
  `position: fixed` to escape its clipping area. `placeChipPopover()` from the same file
  takes the chip's rectangle and the estimated popover size, and returns a CSS style
  string for it.
- When `edit === '1'` (dashboard edit mode) the host draws its own affordances
  (frame, "+", close buttons, order buttons, drag-and-drop). The chip must not perform
  actions in this mode.
- A chip showing *Klippy not ready* must not accept pointer or keyboard actions.
  Remove it from the tab order and close any controls opened before Klippy lost readiness.
- No item (a sensor disappeared) → draw the *missing* state: a dashed border and
  muted text.
- A chip's printer commands use `api.moonrakerFor(printerId).request()`, so guards see them. With Action API, take `printerId` from the invocation context.

Core Widgets 4.0.0 routes the built-in Filament Sensors widget, chip and picker through
plugin-owned actions. Sensor commands use the printer captured when the control was used;
the chip's Enter, Space and Escape keys stay local to its popover.

### Picker (`pickerElement`)

- `params = { edit: '1', placed: '<JSON array of ids>' }` — `placed` contains the
  `id`s of already-placed items of **this type and provider**; the picker may hide
  or dim them.
- The picker lists the available items and reports a choice with a bubbling event:

  ```js
  el.dispatchEvent(new CustomEvent('mpu:chip-pick', {
    bubbles: true, composed: true,
    detail: { id: 'extruder', label: 'Hotend' },   // label is optional
  }));
  ```

  The host takes `type` and `provider` from the section wrapper, not from the
  event. The event is consumed by the add dialog; this is not a plugin bus.

### Other

- A plugin with a disabled/removed provider leaves a "ghost" *provider missing*
  tile in the strip; in view mode a strip consisting only of ghosts is hidden.
- Chips are shown only for plugins that apply to the active printer (the plugin
  record's `printerIds`).
- The default chip set is a host decision: `temperature` for `extruder` and
  `heater_bed` from `@core/widgets`, `livez` from `@core/calibrations`; third-party
  plugins are not part of it.

---

## 6. Fleet panels

Fleet mode is a full-screen host drawer with a grid of cards for all printers.

```json
{ "printerPanels": [ { "id": "acme-state", "element": "acme-state-panel",
                       "titleKey": "hello.fleet.state",
                       "defaultSize": { "w": 6, "h": 1 } } ] }
```

- The element is created **one instance per configured printer**.
  `params = { printerId }`. The `params` object is stable between re-renders —
  otherwise the CE would be re-created.
- Read your printer's data through `api.moonrakerFor(params.printerId)` and
  settings through `api.settingsFor(params.printerId)`.
- The stable API has no active-printer shortcuts: use the explicit panel printer ID.
- Panels occupy cells in a 12-column grid inside each card. The fleet grid editor
  lets the user drag panels, resize them from any side or corner (down to one row),
  and choose which panels appear through the labelled Panels button in the card
  header. Arrow keys move a focused panel; Shift+arrows
  resize it. Each card header has a "Sync layout" checkbox in edit mode. It is on
  by default: synced cards use one shared template, while an unsynced card keeps
  its own layout. `titleKey` supplies the panel's name in the editor. Panel borders
  are shown only while editing. Resize handles cover each entire side and highlight
  on hover. The grid size is centered, and the providing plugin ID appears at the
  upper left in LTR order.
- Optional `defaultSize` sets the size only when a panel is first added or the
  fleet layout is reset. The host clamps positive integer values to width 4–12
  and height 1–16. Existing saved layouts are never rewritten when a plugin
  changes its default.
- History contributes a 4×1 Statistics button. It opens the same printer and
  filament statistics shown on the History page for that card's printer.
- History's Fleet panel also publishes success or failure filters for the newest
  finished job. Cancelled and interrupted jobs count as failures; the filters stay
  current while Fleet is open even if the panel or card is hidden.
- Panels may offer actions for their own printer. Send requests through
  `api.moonrakerFor(params.printerId)` and read printer-specific settings through
  `api.settingsFor(params.printerId)`. Guards must check `ctx.targetPrinterId` rather than the active
  printer (see [guards.md](guards.md#target-scoped-guards)).
- To take part in the fleet **search and filters**, publish an index from the panel
  with `api.fleet.publish(params.printerId, { tags, searchText })` (in an
  `$effect`/`connectedCallback`) and call `api.fleet.retract(params.printerId)` when
  the panel is removed. See [plugin-api.md](plugin-api.md#fleet).
- A persistent overlay can publish the same printer-specific index when its state
  must remain available while Fleet is closed; retract it when no tag remains.
- Closing fleet = unmounting: subscriptions and streams are released. Cache what is
  expensive to re-create (at module level).
- Bundled Core Widgets 3.4.0 checks every enabled camera while Fleet is open, even
  when the camera panel is hidden. A failed stream adds the **Camera stream
  unavailable** filter for that printer; recovery or closing Fleet removes it.
  MJPEG, snapshots and HLS are checked. `iframe` and WebRTC remain unknown because
  the built-in player cannot reliably verify them. Hidden panels remain mounted
  even when a card has no visible panels, so Fleet-scoped checks continue.
- Bundled Core Widgets 3.5.0 adds **Filament sensor disabled** when any configured
  sensor is off and **Filament not detected** when any enabled sensor reports no
  filament, including while the printer is idle. Its existing persistent monitor
  keeps these filters current while Fleet is closed; they disappear when Klipper
  is not ready. Both filters can apply to one printer with different sensors.
- Bundled Core Widgets 3.6.0 adds **Queue is not empty**, **Queue has more than 3
  jobs**, and **Queue is paused** filters. The Jobs Queue Fleet panel updates them
  for its printer while Fleet is open, even when the panel or card is hidden.
  The count covers waiting jobs only; pause can match an empty queue. Unknown or
  unavailable queue status removes these filters, as does closing Fleet.
- The panel's height follows its grid size; content that exceeds it scrolls inside
  the panel. A full-width (12-column) panel has a "Fit content height" checkbox in
  edit mode. When enabled, each printer card grows that panel to fit its own
  content to pixel precision and shifts panels below it; disabling it restores the
  saved grid height. Panels that normally use `height: 100%` for fixed cards can
  use `height: var(--fleet-panel-content-height, 100%)` so they expose their
  intrinsic height when fitting is enabled. The bundled camera reserves a 16:9
  frame even before its image or video provides dimensions.
  The host draws the card header (printer name, connection status,
  "Activate").

---

## 7. Hotkeys

Details are in [hotkeys.md](hotkeys.md). In short:

```json
{ "hotkeys": [ { "id": "acme-refresh", "scope": "plugin",
                 "keys": "Alt+R", "handler": "refreshHandler",
                 "titleKey": "hello.hotkey.refresh" } ] }
```

Scopes: `global` (everywhere), `dashboard` (dashboard only), `plugin` (only on the
owning plugin's page). The handler is a module export
`(api, event) => void | Promise<void>`.

---

## 8. Right panel (for reference)

A unique slot. The host accepts `rightPanel` **only** from `@core/system`; from any
other plugin the contribution is rejected with a console warning. Remote plugins
cannot use the right panel.

---

## 9. Narrow screens

The breakpoint is **768px** (`NARROW_BREAKPOINT` in `ui-store`), measured in two places:

- The side panels follow the *window*: narrow at a width ≤ 768px (`ui.isNarrow`).
- Banners, chips and widgets follow the *work area*: narrow when its content box is
  under 768px (`core/narrow-width.ts`). The padding of main and the open sidebars
  count, so a wide window can still be "narrow" for them.

Narrow mode means a *small area*, not a touch device: mouse, keyboard and hotkeys keep
working exactly as on desktop.

### `params.narrow`

Banners, collapsed views, chips, widget bodies and the right panel receive
`params.narrow` = `'true'` | `'false'` — a string, like the other `params`. Pages,
overlays, fleet panels, `headerElement` and pickers do not. When the value changes the
host replaces the element (see the [general rules](#general-rules-for-all-surfaces)),
so a new element always starts with the current value and `narrow` needs no live
tracking. It is a convenience flag: what fits inside your own surface depends on its
size, so use container queries for that (see below).

### What the host does by itself

- **Side panels** (menu and right panel) open over the content at full width under
  the header; at most one is open. The right panel always receives
  `collapsed: 'false'`; the saved "collapsed" state and width are ignored.
- **Mounting.** A side panel is mounted only while it is open. Anything that must
  work with the panel closed (background sources, hotkey handlers) must live in
  an always-mounted surface (an overlay) and must not depend on the panel's DOM.
  The notification center and its toasts are not such code: they belong to the host
  and are always mounted (see [`api.notifications`](plugin-api.md#notifications)).
  The `R` and `L` hotkeys toggle the right panel and the left menu: on a wide
  screen they collapse/expand them, on a narrow one they open/close the overlay.
- **Banners** are [collapsed](#collapsed-view) by default, even a single one; two or more
  are always under a closed "Banners (N)" accordion. A banner counts as visible when its
  height is non-zero, so keep rendering *nothing* when there is nothing to report.
- **Chips** are folded into a "Quick access" accordion (collapsed by default, open
  in edit mode). Open, they form a horizontally scrolling two-row strip. The chip height
  is unchanged (80px).
- **Collapsing on scroll.** Scrolling down (threshold 32px) collapses both banners and
  chips; only a tap on them expands them again, scrolling back to the top does not.
  Scrolling of page-level inner containers counts too, but not of small lists inside
  widgets or scrolling without user input (such as a console log following new lines).

### Adapting inside a plugin

Prefer container queries over `@media`: a page or widget may be narrow on a wide screen.
Make the surface root a container
(`:global(mpu-x) { display:block; container-type:inline-size }`) and query it:
`@container (max-width: 720px)` — stack columns, `480px` — compact. A dialog that is
`position: fixed` is not inside any container: make its panel one. Tables that must not
scroll sideways: `plugins/shared/responsive/card-table.css` turns a `table.card-table`
(with `data-label` on each `td`) into cards below 520px. Touch targets: use
`@media (pointer: coarse)`, not the window width. Core plugins have ready helpers, see
[plugin-development.md](plugin-development.md#shared-helpers).

### Editing the dashboard

Edit mode is opened from Settings → Edit layout (`#/dashboard?edit=1`). The toolbar sits
above the chip strip: on a wide screen it is outside the scrolling area, on a narrow one
it stays pinned. Changes are written at once, so **Save** only leaves the mode, and
**Discard changes** returns the widget layout and the quick chips to their state on
entry. Undo and redo cover both (see [hotkeys.md](hotkeys.md)).

- On a wide dashboard a card is dragged and resized from its edges. On touch, dragging
  starts with a long press (400 ms), so a swipe still scrolls the page.
- On a narrow dashboard cards are not dragged. Next to each card there is a ruler and
  up/down buttons, on the right of the card and on the left in RTL. The ruler's thumb
  changes the height row by row, from the widget's `minSize.h` to 16 rows.
- There is one layout for both modes, so the first up/down press stacks it into one
  column and overwrites the wide arrangement. Undo or discard brings it back.
- In edit mode every chip has order buttons on any device, and drag-and-drop works too.
- On a wide dashboard the chip editor also selects the strip layout per printer:
  **Wrap** (the default two-row grid) or **One row**. Both layouts scroll horizontally
  on overflow and keep the normal fixed gap between chips. The two-row grid uses the
  same column-first order as the narrow layout, and both chips in a column use the
  wider chip's width. A regular vertical mouse-wheel gesture scrolls either strip
  horizontally without Shift; at its ends, the gesture continues scrolling the page.
  On a narrow dashboard the two-row grid is always used.

### The Settings page

In the mobile mode (window ≤ 768px) or when the page itself is narrower than 560px, the
page shows the list of tabs, and a chosen tab replaces it and gets a back button
(`#/settings` is the list, `#/settings/<id>` is the tab). Otherwise the list sits beside
the tab, and `#/settings` opens General.

---

## 10. Extension points

A plugin can be **extended by other plugins**. The owner declares *extension points* —
what may be added to it, of which kind and in which mode — and places them wherever it
wants in its own pages, widgets or banners. An extension plugin declares *contributions*
to points of other plugins (or its own). The host keeps the registry, checks versions,
resolves conflicts and mounts each contribution **with the extension's own api**. Plugins
still never talk to each other directly.

```json
{
  "extensionPoints": [
    { "id": "tabs",   "kind": "tab", "mode": "append",      "version": 1, "titleKey": "acme.ext.tabs" },
    { "id": "shaper", "kind": "tab", "mode": "alternative", "version": 1, "titleKey": "acme.ext.shaper" }
  ]
}
```

```json
{
  "extensions": [
    { "point": "@core/calibrations#shaper", "kind": "tab", "version": 1,
      "id": "shaketune", "titleKey": "st.title", "element": "st-shaper",
      "available": "hasShakeTune" }
  ]
}
```

| Point field | Description |
|---|---|
| `id` | unique within the plugin, no `#` or `/`; the address is `<ownerPluginId>#<id>` |
| `kind` | `tab` \| `panel` \| `element` \| `action` — the contract of a contribution |
| `mode` | `append` (default) \| `alternative` \| `replacement`; `action` is append only |
| `version` | positive integer, the major version of the params/context contract |
| `max` | append only: how many contributions the point shows (unlimited by default) |
| `default` | alternative only: `extension` (default — the first available contribution) or `original` |
| `titleKey` | the point's name in host dialogs and Settings → Plugins |

| Contribution field | Description |
|---|---|
| `point` | `<ownerPluginId>#<pointId>` |
| `kind`, `version` | must equal those of the point; otherwise the contribution is rejected |
| `id`, `titleKey` | unique within the plugin (no `/`); the title is shown on tabs, panels and menus |
| `element` | CE tag for `tab`, `panel`, `element` |
| `headerElement` | `panel` only: CE in the panel header |
| `handler` | `action` only: module export `(api, context) => void \| Promise<void>` |
| `icon` | `action`: icon name for the menu item |
| `available` | module export `(api, params) => boolean \| Promise<boolean>`; none — always available |
| `order` | ordering among the point's contributions (lower first, default 0) |

### Kinds

| kind | The owner draws | The extension gives |
|---|---|---|
| `tab` | the tab button and the place for its body | `element` — the whole tab content |
| `panel` | the place; the host draws a panel shell (title + `headerElement` + body) | `element`, optional `headerElement` |
| `element` | a place in the flow, no chrome | `element`; renders *nothing* when there is nothing to show |
| `action` | a button or menu item from `api.extensions.list()` | `handler(api, context)`; context schema is documented with the point |

### Modes

| mode | Contributions | Owner's original | Choice |
|---|---|---|---|
| `append` | up to `max` | stays | — |
| `alternative` | any number | one of the variants | the user: right-click → host popover |
| `replacement` | exactly one | not rendered | none |

- **alternative**: right-click, a long press on touch (500 ms) or the ContextMenu key on
  the point opens the host's popover with "Original" and every available contribution. The
  choice is stored per printer (like the widget provider choice) and duplicated in
  Settings → Plugins. The host only reacts when the inner content did not call
  `preventDefault()` on `contextmenu`.
- **replacement**: put such points on large elements of your surfaces (widget body
  sections, page panels, a banner body). If the contribution is unavailable, the original is
  shown. Do not make emergency or print controls (E-stop, start/pause/cancel) replaceable.

### Availability, versions, sleeping

- `available` is called with the extension's api when the point is rendered, and again on
  `notify_klippy_ready`, `notify_config_changed` and reconnect. The host never reads the data.
- A version or kind mismatch rejects the contribution (console warning + Settings → Plugins).
- A contribution to a point whose owner is not loaded or disabled is *sleeping*, not an
  error: it binds as soon as the owner appears.
- The set of points is part of the **owner's version**, not of the
  [plugin API](plugin-development.md#plugin-api-version): a new point or point version
  raises the owner's `version` (built-in plugins included). An extension states the owner
  version it needs in [`dependencies`](plugin-development.md#dependencies)
  (`{ "@core/calibrations": "3.0.0" }`, a minimum). If the loaded owner is older, all
  contributions of that extension to the owner are rejected, and Settings → Plugins says
  what to update (Tessera for `@core/*`, otherwise the owner); `tessera-ext` refuses to
  install it on such a Tessera, or updates the owner from the registry.
- If the owner is loaded, satisfies `dependencies` (or there is no entry) but has no such
  point, the contribution is rejected the same way: the owner is older than it needs.

### Conflicts

A conflict is more applicable contributions than the point's capacity (`replacement`: 1,
`append`: `max`). It is detected statically (loaded + enabled + applies to the printer,
`available` is ignored). The host shows a dialog to pick the winners or keep the original;
**until it is resolved, all conflicting contributions of that point are disabled**.
"Later" postpones the dialog for the session; Settings → Plugins keeps a "Resolve" button.
A resolution is stored device-wide and is asked again when the set of candidates changes.

### Owner API

```ts
api.extensions.list(pointId, params?)        // active contributions (ExtensionRef[])
api.extensions.resolve(pointId, params?)     // { mode, original, active, options, conflict }
api.extensions.onChange(cb)                  // → unsubscribe
api.extensions.mount(container, ref, params?)// → { update(params), destroy() }
api.extensions.invoke(ref, context?)         // action
api.extensions.choice(pointId) / setChoice(pointId, ref | null)
api.extensions.openChooser(pointId, anchorEl | { x, y }, params?)
```

Render the original only when `resolve(pointId).original` is true. Svelte owners use the
SDK wrapper, which does all of the above:

```svelte
<script>
  import { ExtensionPoint } from '@sdk/svelte';
</script>

<ExtensionPoint point="shaper">
  {#snippet original()}<ShaperContent />{/snippet}
</ExtensionPoint>
<ExtensionPoint point="tabs" only={activeTabRef} />
```

### Other rules

- Hotkeys of an extension with `scope: 'plugin'` also work where its contribution is
  mounted; the page owner's hotkeys win on the same combination.
- Guards are not inherited: an extension declares guards for its own commands.
- Deep links to an extension tab: `?section=<extPluginId>/<id>`, resolved by the owner.
- Dependencies: the owners of the points an extension uses are its dependencies, with
  the minimal versions from `dependencies`. `tessera-ext install` installs or updates
  them from the registry (`requires` and `dependencies` in `registry.json`); `remove`
  refuses to remove a plugin others depend on without `--force`. `@core/*` come with
  Tessera: their versions are in `host/dist/core-plugins.json` of the build.
- Popups, menus and lightboxes of a contribution must live in the browser's **top layer**
  (`<dialog>.showModal()` or the Popover API: `popover="auto"` + `popovertarget`). A
  contribution is mounted inside the owner's page: its panels often have
  `overflow: hidden` and the page can be a size container (`container-type`), which
  clips an in-flow menu and turns `position: fixed` into "fixed to the container". The
  Shake&Tune plugin (Lit, `tessera-ext`) is the reference: its help is a `[popover]`
  positioned from JS, its graph lightbox a `<dialog>`.

### Points of the built-in plugins

`@core/calibrations` (all `version: 1`, no params; a contribution gets only its own api).
"Since" is the owner version to put in `dependencies`:

| Point | kind | mode | Since | Where |
|---|---|---|---|---|
| `tabs` | tab | append | 2.1.0 | page: extra tabs |
| `shaper` | tab | alternative | 2.1.0 | page: the whole Input Shaper tab |
| `panel-mesh-map`, `panel-mesh-profiles`, `panel-mesh-tools` | panel | replacement | 3.0.0 | Mesh tab: the bed map, profiles and tools panels |
| `panel-probe`, `panel-heaters` | panel | replacement | 3.0.0 | the Probe and Heaters tabs |
| `panel-shaper`, `panel-belts`, `panel-graphs` | panel | alternative | 3.0.0 | Input Shaper tab panels (they complement each other and Klipper's own calibration, so the user chooses, the original is not hidden for good) |
| `panels-mesh`, `panels-probe`, `panels-heaters`, `panels-shaper` | panel | append | 3.0.0 | extra panels at the end of the respective tab |
| `widget-livez`, `widget-probe`, `widget-pid` | element | replacement | 3.0.0 | bodies of the Calibrations widget tabs |
| `widget-tabs` | tab | append | 3.0.0 | extra tabs of the Calibrations widget |
| `widget-bed-mesh` | element | replacement | 3.0.0 | the whole content of the bed-mesh widget (its header stays) |
| `overlay-test-z`, `overlay-screws-tilt` | element | replacement | 3.0.0 | the whole overlay (backdrop and dialog); the plugin still decides **when** it is shown |

A replacement of `overlay-test-z` takes over the manual probe Accept/Abort controls: it
must provide them itself.

`@core/system` (all `version: 1`; a contribution gets only its own api):

System 6.0.0 routes its built-in controls and unchanged shortcut bindings through Plugin API actions. Upload & Print uploads G-code without Moonraker autostart, then uses guarded `printer.print.start` for the originating printer when printing was selected. A denied start leaves the file uploaded. The 3MF inspector follows the same order. U and P still operate the active right panel; E-stop has no shortcut or confirmation. Contributed controls keep their own extension-point contract.

| Point | kind | mode | Since | Where |
|---|---|---|---|---|
| `tabs` | tab | append | 4.0.0 | Machine page: extra tabs (deep link `?section=<extPluginId>/<id>`; no Alt+N hotkey) |
| `tab-overview`, `tab-monitoring`, `tab-maintenance` | tab | replacement | 4.0.0 | the whole body of a built-in tab (the tab button stays) |
| `panel-info`, `panel-sd`, `panel-charts` | panel | replacement | 4.0.0 | System tab: system information, SD card, process charts |
| `panel-host`, `panel-mcu`, `panel-tmc` | panel | replacement | 4.0.0 | Monitoring tab: host, MCUs, TMC drivers |
| `panel-storage`, `panel-database`, `panel-updates` | panel | replacement | 4.0.0 | Storage & updates tab: storage, database, updates |
| `panels-overview`, `panels-monitoring`, `panels-maintenance` | panel | append | 4.0.0 | extra panels at the end of the respective tab |
| `widget-status` | element | replacement | 4.0.0 | the whole content of the Status widget (its header stays) |
| `banner-status`, `banner-klipper-error` | element | replacement | 4.0.0 | the whole body of the print status and Klipper error banners; the plugin still decides **when** they are shown |
| `banner-status-collapsed`, `banner-klipper-error-collapsed` | element | replacement | 4.0.0 | the whole body of the collapsed banners |
| `banner-status-progress`, `banner-status-eta` | element | replacement | 4.0.0 | the progress bar with the percentage, and the ETA (while printing) |
| `banner-status-actions` | action | append | 4.0.0 | extra buttons next to Pause/Resume/Cancel while printing; context `{ state: 'printing' \| 'paused', filename: string }` |
| `panels-right` | panel | append | 4.0.0 | extra sections of the right panel after the built-in ones (expanded view only) |
| `fleet-health-sections` | element | append | 5.3.0 | extra sections of a printer card's Fleet Health popover; params `{ printerId: string }` |

`fleet-health-sections` contributions stay mounted for the lifetime of their Fleet panel,
including while its popover is closed. This lets a contribution observe its own
printer-bound state and update the indicator without requiring the user to open the popover.
The contribution should render a compact section, or render nothing when it has no details.
It must use the `printerId` parameter with printer-bound handles such as `moonrakerFor` and
`settingsFor`, rather than relying on the active printer.

To report aggregate health, the contribution dispatches a bubbling and composed
`mpu:fleet-health-report` custom event with
`detail: { severity: 'none' | 'warn' | 'crit'; count: number }`. `none` requires `count: 0`;
`warn` and `crit` require a positive integer count. System keeps the latest valid report per
contribution, clears it when the contribution unmounts, and clears and logs a malformed report.
The worst report is combined with System's own machine health; critical machine problems still
produce a critical indicator. System receives only severity and count—the contribution owns its
details, actions and navigation.

Bundled Core Widgets 3.3.0 contributes a read-only filament sensor section here. It shows the
current sensor states for that card's printer. A detected filament loss from an enabled sensor
during printing or pause raises a critical notification, and Fleet Health stays critical until
the sensor recovers or is disabled. A runout already present when the UI connects colors the
indicator without replaying a notification. The monitor stays active when Fleet is closed.
Core Widgets 3.5.0 also publishes the current disabled and missing-filament Fleet filters from
that monitor; the missing-filament filter does not depend on print state.
From Core Widgets 3.5.1, the Fleet Health section is hidden when that printer has no
configured filament sensors; the monitor still reports no filament issue to System.

Bundled Core Widgets 3.4.0 contributes a camera section while Fleet is open. It
lists enabled cameras whose streams failed a browser media check and reports one
`warn` issue per failed camera. The section renders nothing when no camera has a
confirmed failure. It uses the same results as the Fleet camera filter.

Bundled Calibrations 4.2.0 contributes a heaters section. It lists the card printer's active
heater deviation alerts — a sustained gap between temperature and target that usually means the
PID coefficients need re-tuning — and reports a critical summary while any alert is active.
Each row deep-links to that printer's Calibrations → Heaters tab. The section renders nothing
while every heater holds its target.

Not extensible on purpose: the E-stop button, upload & print, and the Pause/Resume/Cancel
buttons (see "Modes" above). Only a replacement of `banner-status` as a whole takes them over,
and then the contribution must provide print controls itself. A contribution in `panels-right`
is mounted in a narrow column, so it should lay out by its own width.

`@core/config` (all `version: 1`; a contribution gets only its own api), since owner version
`4.0.0`:

Config 5.0.0 sends its built-in file table, editor, image viewer, banner and recovery controls through Plugin API actions. Existing Config shortcut IDs and default combinations are retained. The shared controls use Config's actions only when mounted by Config; replacement extensions still own their own UI.

The built-in Config editor copies each `.cfg` or `.conf` file in Moonraker's `config`
root to `config/.backup/<relative path>.bak` before saving, creating matching subfolders.
A failed copy cancels the save; each later save replaces that file's backup. Backups
remain after Save & Restart. The editor's Compare button compares the
backup with the current buffer: a read-only backup beside the editable current file
on wide screens, and marked current lines on narrow screens. Edits remain in the
buffer when Compare is closed; Save is available during comparison. The backup pane
shows only its actual lines. In Compare, Return backup replaces the editor buffer;
each changed block can also be copied from the backup into that buffer using an
action between panes, or beside the changed line on narrow screens. These actions
do not write either file until Save; the next Save replaces `.bak` with the file's
state immediately before that save. A backup from an older Tessera build beside the
source file can still be compared.
The file menu also opens Compare. For changed Klipper `.cfg` and `.conf` tabs, Save all & Restart checks Klipper's
state before writing any dirty tab; an unavailable state cancels the save. If Klipper
is `ready`, Config creates a separate attempt copy for every dirty file before any
upload. A failed copy cancels the save. Each upload still gets its rolling `.bak`.
A failed upload stops the sequence without sending a restart; already saved tabs
keep their saved baseline and the remaining tabs stay dirty. New edits made during
the uploads also remain in the buffer and prevent the restart. After all saves, Config
sends one restart and shows a 100-second check, even after the editor
closes. Success requires an observed Klipper startup followed by `ready` before the
deadline. With no observed restart it reports an unconfirmed command; if startup
was observed but Klipper did not become ready, it offers comparison with the
primary attempt copy and an explicit restore of every file from that restart.
Config also posts an error notification with actions to open Config and restore
the complete pre-attempt versions. Restore first checks every deployed file for
later changes and saves each through the usual backup-first path, then
restarts Klipper and checks it again. The check is kept per printer in
`sessionStorage` and resumes after navigation or F5. An event missed during F5
cannot be inferred as a successful restart. For a Klipper startup `error`, Config
restarts the Klipper service through Moonraker; for `shutdown` or a normal state,
it sends a firmware restart. `moonraker.conf` keeps its separate Moonraker restart
path without Klipper monitoring. A missing command response does not hold the
editor open; an explicit command rejection appears in the Config table.

The built-in Config editor uses CodeMirror for `.cfg` files. Ctrl+click on a literal
macro call in a `gcode:` body opens an editable peek below the call; Ctrl+right-click
opens its file at the definition. Toolbar actions provide the same navigation without
a mouse. Calls are recognized in any section with a `gcode:` body, including
`[homing_override]`. The peek uses the same syntax colors as the main editor, and
holding Ctrl or Command hides completion suggestions.
For `SET_GCODE_VARIABLE`, completion lists only macros with `variable_*` options,
then the variables of the selected macro. For `SAVE_VARIABLE`, it lists names
currently loaded from `printer.save_variables.variables`; a new lowercase name
can still be typed. At `VALUE=`, a suggested Python literal shows the type of
the macro's initial value or the stored value. Missing or ambiguous values do
not get a guessed type. These suggestions also reach the optional builder.
Completion lists show every matching candidate and scroll when they exceed the popup height.
The editor commands are configurable in Settings → Hotkeys: Ctrl+P peeks a macro
at the caret, Ctrl+O opens its file, Ctrl+F searches, Ctrl+H replaces, Ctrl+S saves,
F1 opens section help, and Escape closes the innermost popup or editor. Ctrl is
Command on Apple platforms for the new editor commands. Their bindings work only
while the editor is active, except search, which also serves the Config file table.
Search highlights every matching text fragment in `.cfg`, other text files and
read-only logs; the match selected with Enter or the search arrows is emphasized.
When suggestions are open, Up and Down select an item and Enter or Tab inserts it.
Otherwise Tab inserts four spaces at the cursor, or prefixes each selected line
with four spaces; Shift+Tab removes up to four leading spaces. The caret follows
the light or dark theme. Macro toolbar actions use icons and compact to icons on
narrow screens. Definitions are searched in
all `.cfg` files under `config`; files outside
the `[include]` chain from `printer.cfg` are marked, and duplicate names prompt for a
choice. Edits in a peek stay in that file's buffer until Save, which uses the same
backup-first path. Since Config 4.2.0, the built-in editor is a plugin overlay,
with one in-memory session per printer. Minimize retains open files and unsaved
buffers across page and printer-tab switches. A banner shows the open tabs and
Save all & Restart and Close actions; selecting a tab reopens the overlay. The
host's collapsed banner row summarizes file and unsaved counts and expands the
full banner when selected. Both banner forms render nothing with no open files.
Config files, other editable text, read-only logs and images share the same tab
strip; opening a file already present selects its existing buffer. Browser
reload does not retain editor sessions. Each tab has a close button; a dirty tab
asks whether to save that file, discard it, or cancel. Closing the session from
either surface offers save all with the relevant restart, discard, or cancel;
a clean session closes immediately. Save writes only the active file. Save all
writes every dirty editable text file, leaving images and logs read-only.
Changed Klipper configs trigger one monitored Klipper restart; `moonraker.conf`
alone triggers a Moonraker restart. If both changed, only Klipper restarts and a
notification says Moonraker still needs a separate restart. Without changed
configs, Save all writes ordinary text and closes without restarting. A failed
write or newer edit prevents restart and keeps the session open.
Config 4.3.0 publishes two Fleet filters from its persistent overlay: any unsaved
editable text in that printer's editor, and an unresolved Klipper restart after a
config save. The latter covers a normal single-file save, a partially saved batch,
an in-progress restart check, and a failed or unconfirmed attempt. It excludes
`moonraker.conf`. A normal save remains flagged in `sessionStorage` until an
observed Klipper `startup` followed by `ready`, even after the editor closes or
the page reloads. A restart missed entirely during reload stays unconfirmed until
the next observed startup and ready. A failed or unconfirmed monitored attempt
remains flagged until the existing Dismiss action; a confirmed ready clears it
automatically.
The Config overlay has one top row for tabs across `.cfg`, `.conf`, other text,
logs and images. The entire row uses the stable surface hover background, and
vertical mouse-wheel movement scrolls the file tabs horizontally in the current
text direction when they overflow. Save all, Minimize, Close and Settings sit in
that row and wrap on narrow screens. These actions keep the editor's icon buttons
and become icon-only touch targets on narrow screens. The selected file's name
and tools occupy the next row;
Save stays at that row's inline end (right in LTR, left in RTL). Plain text
inputs receive the loaded buffer as their actual textarea value, including after
switching tabs. The filename width follows its text up to a cap.
When the session actions would occupy more than half the top row, they form a
two-column grid: Minimize and Close above Settings and Save all. Settings is
available for config text files and opens the former Colors controls. Buttons
fill columns sized to their longest labels while keeping the compact height of
the file actions; labels and icons stay intact.
In a single row the order is Settings, Minimize, Save all, Close; keyboard focus
follows the visible order in either layout.
Wrapped actions stay at the
row's inline end, and the color and device popovers fit within the viewport.
An extension replacing the built-in editor owns its file writes and does not inherit
this workflow.

| Point | kind | mode | Where |
|---|---|---|---|
| `page` | element | replacement | the whole content of the Config files page (both tables and the bottom panels) |
| `table-config`, `table-other` | element | replacement | the config files table / the logs, docs and samples table (the latter with its tab strip) |
| `panels-bottom` | panel | append | extra panels at the very bottom of the page (inside `page`) |
| `file-actions` | action | append | extra items in the context menu of a file or folder (shared file table, see below) |
| `file-editor` | element | replacement | the text editor dialog (shared file table) |
| `file-viewer` | element | replacement | the image viewer dialog (shared file table) |
| `macro-builder` | action | append, max 1 | a visual builder button inside a writable `.cfg` editor (Config 4.1.0) |

The `macro-builder` v1 action receives a single-use session. Its context contains
`printerId`, `path`, `revision`, `cursor` (UTF-16 buffer offset), `section` (the
current `[gcode_macro ...]` as `{ name, from, to, firstLine, lastLine, text }`, or
`null`), `createAt` (EOF offset for a new macro), `macroNames`, `commands`
(`{ name, params[] }`), `objects`, `suggest(value, cursor, variables, macroName)`, and
`applyEdit(replacement)`. `suggest` returns Config's existing command, parameter,
object, and Jinja suggestions with a replacement offset relative to the field;
the builder passes its current `{ name, value }` macro variables so Config can
also show the default value type. The plugin does not parse
or copy Config's completion rules.
The action may edit only the offered section or insert at `createAt`.
`applyEdit` returns `applied`, `stale`, or `closed`. Config checks the active file,
printer, buffer revision, and original text before one CodeMirror transaction.
Switching file tabs or closing the editor invalidates the session. The action must
not write the file through Moonraker; Config retains Save, backup, restart, and undo.
The optional `tessera/macro-builder` package declares `@core/config >= 4.1.0` and
loads Blockly only when the button is used. Its editor fills the viewport and
uses the host's light, dark, and high-contrast theme tokens, including live changes.
Since Macro Builder 0.1.3, comment blocks start with `#`, the toolbox keeps variable
command previews short, and placed blocks receive editable command templates.
Opening a command field leaves a caret instead of selecting all text; placing the
caret after `=` opens Config's suggestions without requiring a keystroke.
With focus outside text fields, Macro Builder 0.1.4 uses `C`, `M`, `Alt+C`, and
`L` to add a command, macro call, condition, or loop after the selected or last
edited block. The next insertion enters a newly added condition or loop body.

Not extensible on purpose: the tabs of the right table (they map to fixed Moonraker roots:
`logs`, `docs`, `config_examples`) and the rename/delete dialogs. Guards are not inherited: an
extension that edits or deletes files declares guards for its own commands.

`@core/history` (all `version: 1`; a contribution gets only its own api):

| Point | kind | mode | Since | Where |
|---|---|---|---|---|
| `page` | element | replacement | 4.0.0 | the whole content of the History page (tabs and bottom panels) |
| `tabs` | tab | append | 4.2.0 | extra full-height tabs after History and Statistics; deep link `?section=<extPluginId>/<id>` |
| `panel-stats` | element | replacement | 4.0.0 | the body of the combined Statistics tab |
| `panel-history` | element | replacement | 4.0.0 | the body of the History tab, including the print history table |
| `panels-bottom` | panel | append | 4.0.0 | extra panels at the very bottom of the page (inside `page`) |

The original page owns one full-height card with **History** and **Statistics** tabs; `tabs`
contributions follow them in the same row. The two replaceable built-in tab bodies are `element` points, not
`panel`; the outer tab card remains in the page. The shared file table points are not declared
here: the history table has no file operations. Erasing history and statistics stays protected
by the plugin's guard `history-owner-only`; an extension that calls `server.history.*` itself
declares guards for its own commands.

The History tab has no duplicate table title: search, refresh and column selection live in the
page-level tab row. The Statistics tab uses the same trailing area for Reset statistics.
History 5.0.0 routes its shortcuts, tab selection, table controls, print card and Fleet statistics
controls through Plugin API actions. Printer operations stay bound to the printer captured at
invocation; keyboard row activation and mouse clicks invoke the same table action. A column drag
previews locally and commits its new order through an action on drop.

In the original `panel-history`, activating a row opens the print card with the recorded
metadata, slicer estimate versus actual print time, a per-job note and **Print again**. The
action is available only while Moonraker reports that the same, unmodified G-code still
exists and no print is active; it uses `printer.print.start`, so guards declared by other
plugins still run. Notes are stored on that printer in the writable Moonraker database
namespace `tessera_history`, keyed by job id and validated against the job start time. The
Statistics tab splits the available width equally between two independently scrolling areas:
printer statistics in a two-column grid (including failure rate), and a filament table with
per-material counts and actual usage derived from the retained history. On narrow screens the
areas stack, and printer statistics becomes one column. `panel-stats` replaces this combined body.
`Alt+1` and `Alt+2` select the built-in tabs. `Alt+Left` and `Alt+Right` move across the
entire visible row, including contributed tabs, and reverse their logical step in RTL so the
physical arrow still points toward the selected tab. Browsers may reserve `Alt+Left` for Back.

`@core/jobs` (all `version: 1`; a contribution gets only its own api), since owner version
`4.0.0`:

Jobs 5.0.0 sends its existing shortcuts, built-in file tables and widget header, Fleet dialog,
and 3MF inspector commands through Plugin API actions. Existing shortcut IDs and defaults
remain intact. Printer commands use the printer captured when invoked; replacement extensions
own their controls.

| Point | kind | mode | Where |
|---|---|---|---|
| `widget-table` | element | replacement | the whole body of the Jobs widget (its header with the toolbar stays) |
| `page` | element | replacement | the whole content of the Jobs page (the table panel and the bottom panels) |
| `panel-table` | element | replacement | the file table panel of the page |
| `panels-bottom` | panel | append | extra panels at the very bottom of the page (inside `page`) |
| `file-actions`, `file-editor`, `file-viewer` | action / element | append / replacement | the points of the shared file table, see below; they serve both the widget and the page |

`panel-table` is an `element` point, not `panel`: the table draws its own card. The 3MF
inspector and its error toast are overlays and stay outside `page`, so the `?inspect=<path>`
deep link keeps working on a replaced page. Note that the file menu of the table carries
"Print": replacing `widget-table`, `page` or `panel-table` takes over that way to start a
print, and the replacement must provide its own controls and go through the guards (the plugin
refuses to print `.3mf` projects with `jobs-no-3mf-print`).

`@core/console` (all `version: 1`; a contribution gets only its own api), since owner version
`4.0.0`:

| Point | kind | mode | Where |
|---|---|---|---|
| `widget-console` | element | replacement | the whole body of the Console widget (its header with the actions stays) |
| `page` | element | replacement | the whole content of the Console page (both panels and the bottom panels) |
| `panel-console` | element | alternative | the console panel of the page (title, buttons, command input and log) |
| `panel-commands` | element | alternative | the command list panel of the page |
| `panels-bottom` | panel | append | extra panels under both panels, across the whole page width (inside `page`) |

The two panels are `element` points, not `panel`: both draw their own card, so a host panel
shell would double the chrome. They are `alternative`, so the user picks between the original
and a contribution (right-click, long press or the ContextMenu key). The console sends G-code:
replacing `widget-console`, `page` or `panel-console` takes over the built-in command input, so
the replacement must provide its own and go through the guards itself (they are not inherited).

`@core/gcode-preview` (all `version: 1`; a contribution gets only its own api), since owner
version `4.0.0`:

| Point | kind | mode | Where |
|---|---|---|---|
| `widget-preview` | element | replacement | the whole body of the G-code preview widget (its header with the actions stays) |
| `page` | element | replacement | the whole content of the G-code preview page |

Nothing finer is extensible on purpose: the viewer is a single canvas with its own controls.
The file to show comes in `?file=` (page) and `?preview=` (widget), as for the original.

`@core/widgets` (all `version: 1`; a contribution gets only its own api), since owner version
`3.0.0`. Ids are prefixed by widget, because one plugin owns all the widgets:

| Point | kind | mode | Where |
|---|---|---|---|
| `widget-temperature`, `widget-tools`, `widget-macros`, `widget-leds`, `widget-camera` | element | replacement | the whole body of the widget (Temperature, Tools, Macros, LEDs, Camera) |
| `header-temperature`, `header-tools`, `header-macros`, `header-leds`, `header-camera` | element | replacement | the header bar of the same widgets |
| `widget-outputs`, `widget-limits`, `widget-filament`, `widget-job-queue` | element | replacement | the whole body of the widget (these widgets have no header) |
| `temperature-sensors` | element | replacement | the sensor table or cards, with the "no printer" and "not ready" notices; the chart stays |
| `temperature-chart` | element | replacement | the chart |
| `temperature-extra` | panel | append | extra panels under the chart |
| `tools-move` | element | replacement | tool chips, dual carriage, step, jog pad or axis rows, home and position |
| `tools-extrude`, `tools-speed-flow`, `tools-pa`, `tools-retraction` | element | replacement | the body of the respective accordion section (the section header and its open state stay) |
| `tools-sections` | panel | append | extra accordion sections after the built-in ones |
| `camera-stream` | element | alternative | the camera stream; the original player stays one choice away (right-click or long press) |
| `camera-tabs` (since `@core/widgets` 3.1.0) | tab | append | extra views of the Camera widget; buttons appear in its header beside the built-in live camera tab |
| `slider` | element | replacement | every slider of the plugin, in widgets and chips (see below) |

The original `tools-extrude` section keeps separate length and speed settings for the manual
Extrude and Retract buttons. Until each Retract field is changed, it follows the matching
Extrude value (whose defaults are 10 mm and 5 mm/s). These controls send relative E moves;
the `tools-retraction` section instead changes Klipper's optional `[firmware_retraction]`
settings. In a narrow widget, each manual
move's fields appear above its button.
In a wide widget, the Retract button sits above Extrude between the parameter columns.

**Replace the header together with the body.** The buttons and menus of a header (the edit
mode of Macros, the view and column menus of Temperature, the camera list, and so on) drive
the state of the *original* body. If an extension replaces `widget-<name>` and leaves
`header-<name>` as is, the header keeps working on a body nobody shows. Replace both, or
accept a header that does nothing.

Many of these widgets send commands (movement, G-code, pins, limits): a replacement must go
through the guards itself, they are not inherited. `camera-stream` gets the camera as params
(strings): `uid`, `name`, `service`, `streamUrl`, `snapshotUrl`, `rotation`, `flipHorizontal`,
`flipVertical`, `targetFps`. The URLs are passed as stored, so a relative one is resolved
against `api.printer.url`. The two `panel` points use the host panel shell, whose look matches the
accordion sections of the widget.

`camera-tabs` mounts the selected contribution with its own plugin API and no params. Its
button is shown while the extension is enabled, even when no camera or external service is
configured. The live camera is selected by default; the choice lasts for the current session
per printer. A removed extension returns the widget to the live camera.

Core Widgets 4.0.0 uses plugin-owned actions for the built-in Camera controls and the Fleet
camera selector. The viewer's arrow and Escape keys stay local to the open viewer, while
camera save and delete retain the printer selected when the action began.

Core Widgets 4.0.0 also routes the built-in Jobs Queue widget and Fleet dialog through
plugin-owned actions. Queue commands and returned status stay on the originating printer;
the clear confirmation remains open if Moonraker rejects the request. Jobs Queue has no hotkeys.

The built-in LEDs widget, header, chip, picker and Fleet panel use the same Action API.
Committed color, power and template commands use the originating printer; local pixel
selection and Escape stay with their mounted surface. Rapid color changes retain the
latest committed value while a prior request is busy.

The built-in Limits widget uses printer actions for its four committed values and reset
buttons, including commits from a replacement `slider`. A section toggle uses a view action.
Commands are available only after Klippy and configuration defaults are ready. They stay on
the printer selected when invoked. While a field is busy, only its latest committed value is retained.
The minimum cruise ratio falls back to Klipper's `0.5` default; square corner velocity
can be set to zero. Limits has no hotkeys.

The built-in Macros widget, header, chip and picker use actions for all committed changes.
Macro runs and saved groups, item properties and ordering use the printer captured at
invocation; menus, confirmation and picker controls use their mounted view. A failed
macro request leaves its parameter menu or confirmation open. Drag movement is a local
preview until one printer action saves the final order. The chip keeps its existing
printing and paused availability rule; the widget still permits macros while printing.
Enter, Space and Escape stay local to the relevant surface. Macros has no global hotkeys.

The built-in Outputs widget, chip and picker use actions for commands and controls.
Committed fan and pin values use the printer captured at invocation; slider drafts stay
local. A failed preset keeps the chip popover open. Automatic fans remain read-only.
Digital `output_pin` controls use 0/1; PWM pins use 0 through Klipper's configured
`scale` (default 1). The last committed value per output is retained while a prior
command is busy. Outputs has no global hotkeys.

The built-in Temperature widget, header, sensor cards, chip, picker and Fleet panel
use actions for their interactive controls. Target G-code, chart visibility,
heater hold time and display settings use the printer captured at invocation;
menus and picker choices belong to their mounted view. A temperature fan target
uses Klipper's `SET_TEMPERATURE_FAN_TARGET TEMPERATURE_FAN=<name> TARGET=<value>`.
The newest committed target for each sensor waits while an earlier printer action
is busy; a widget drops pending targets on a printer switch, while a Fleet panel
keeps its own printer. A failed target leaves the chip editor open. The chip's
Enter, Space and Escape controls stay local; Temperature has no global hotkeys.

The built-in Tools widget, header, Tuning chip and picker use plugin-owned actions.
Motion, homing, extrusion and Force Move are single attempts: a busy Action never
replays them. Settings and tuning requests stay with the printer captured at
invocation; rapid tuning commits keep the newest value for each field. A failed
tuning request leaves its editor open. Coordinate Enter and the chip's Enter,
Space and Escape controls remain local to their mounted surfaces. Tools has no
global hotkeys; its Fleet Position panel only displays the card printer's position.

The built-in live player on the active printer reports one `error` notification
when its selected camera stream fails. Retries are silent until a successful frame
rearms the alert; a later failure reports again. Extension-provided players do not
report their status through the built-in player.

Not extensible on purpose: chips as a whole, fleet panels (the host gives them the card printer ID), the Macros groups and the
per-LED controls. A replacement of the widget body covers them.

#### Point of the shared slider

`SliderField` (`plugins/shared/slider-field`) is bundled into every plugin that embeds it and
talks to the host as that plugin, so its point lives in the manifest of each such plugin
(`sliderPoints('<i18nPrefix>')` from `plugins/shared/slider-field/extension-points.ts`). Today
only `@core/widgets` declares it: it covers Tools, Outputs, Limits and LEDs, and the Outputs and
Tuning chips. The slider of the layers in G-code preview is a separate component and is not
covered.

- `slider` replaces only the **look** of one slider (label, number field, reset button, range).
  The clamping to min/max, the guard against a stale value and the commands stay in the plugin.
- Params (strings): `label`, `value`, `min`, `max`, `step`, `unit`, `decimals`, `resettable`
  (`'true'` or `'false'`). They are updated while the value changes.
- An extension reports back with bubbling, composed events: `mpu:slider-commit` with
  `detail: { value: number }` (the value is clamped to min/max) and `mpu:slider-reset` (only
  when `resettable` is `'true'`).
- One point serves all sliders. `available(api, params)` can limit a contribution by `label`
  or `unit`, so a slider for "Speed" can differ from the one for "Flow".

#### Points of the shared file table

The file table (`plugins/shared/file-table`) is bundled into every plugin that embeds it and
talks to the host **as that plugin**, so its three points live in the manifest of each such
plugin (`fileTablePoints('<i18nPrefix>')` from `plugins/shared/file-table/extension-points.ts`
declares all three). A plugin that does not declare them keeps the built-in behavior. Today
`@core/config` and `@core/jobs` declare them.

- `file-actions` — context `{ root: string, path: string, isDir: boolean }` is passed to the
  handler. The same fields are passed to `available(api, params)` as **strings** (`isDir` is
  `'true'` or `'false'`), so an extension can limit its item to a root or a file name, e.g.
  `.cfg` files in `config`. Items are shown after the plugin's own ones. The point serves every
  table of the plugin, `root` tells them apart.
- `file-editor` — params `{ root, path, isDir, readonly }` (strings). Replaces the editor
  whatever opened it (a click on a file or the "Edit" item). The extension reads and saves the
  file itself through its api and dispatches a bubbling, composed `mpu:editor-close` event when
  the session ends. The file table still reads the file for its own editor, so when `available`
  resolves late the built-in editor may flash before the extension takes over.
- `file-viewer` — params `{ root, path, isDir }`; closes with `mpu:viewer-close`. Otherwise the
  same as `file-editor`.
- A dialog of a contribution must live in the browser's top layer (`<dialog>.showModal()`), see
  "Other rules".

## Plugin-owned actions

A plugin can bind its own page or widget button with `api.actions.view(element)` after mount. The host supplies the originating surface and target printer. The extension-point contract for external contributions is independent. [Plugin-owned actions](plugin-api.md#plugin-owned-actions)
