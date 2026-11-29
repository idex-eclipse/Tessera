<p align="center">
  <strong>English</strong> · <a href="./README.ru.md">Русский</a>
</p>

<p align="center">
  <img src="host/public/logo.svg" width="128" alt="Isometric tesseract" />
</p>

<h1 align="center" id="top">Tessera</h1>

<p align="center">
  <strong>Modular web UI for Klipper / Moonraker 3D printers.</strong><br/>
  A plugin-based dashboard: the host orchestrates, plugins contribute tiles,<br/>
  and everything you see is a mosaic of independent, glanceable surfaces.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: GPL-3.0-or-later" src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg" /></a>
  <img alt="Svelte 5" src="https://img.shields.io/badge/svelte-5-ff3e00.svg" />
  <img alt="Vite" src="https://img.shields.io/badge/vite-6-646cff.svg" />
  <img alt="TypeScript" src="https://img.shields.io/badge/typescript-strict-3178c6.svg" />
  <img alt="No backend required" src="https://img.shields.io/badge/backend-not%20required-informational.svg" />
  <a href="https://github.com/idex-eclipse/Tessera/releases/latest"><img alt="Latest stable release" src="https://img.shields.io/github/v/release/idex-eclipse/Tessera?label=stable" /></a>
</p>

<p align="center"><a href="#installer-one-liner">Install on your printer</a></p>

---

> *Read this first: I'm not a programmer, and not a frontend developer. Tessera was
> fully built with AI. Expect rough edges, unconventional choices, and the
> occasional bug I haven't met yet. Issues and pull requests are genuinely welcome; if
> something looks strange, there is usually a documented reason a couple of files away.*

---

## Table of Contents

- [Tessera](#top)
- [Features](#features)
  - [Dashboard & widgets](#dashboard-widgets)
  - [Quick-access chip strip](#quick-access-chip-strip)
  - [Calibration suite](#calibration-suite)
  - [Files, editor, preview](#files-editor-preview)
  - [System & notifications](#system-notifications)
  - [Console](#console)
  - [Multi-printer & personalization](#multi-printer-personalization)
  - [Hotkeys](#hotkeys)
- [Requirements](#requirements)
- [Installation](#installation)
  - [One-liner (Armbian / Debian)](#installer-one-liner)
  - [Installer menu: `tessera`](#installer-menu)
  - [Extensions](#installing-extensions)
  - [Manual / development](#manual-development)
  - [First launch](#first-launch)
- [For developers](#for-developers)
  - [Documentation](#documentation)
  - [Architecture in one paragraph](#architecture)
  - [Plugin model](#plugin-model)
  - [Guards](#guards)
  - [Hotkeys API](#hotkeys-api)
  - [Remote plugins & delivery](#remote-plugins-delivery)
  - [Where settings live](#where-settings-live)
  - [Project structure](#project-structure)
- [Licensing](#licensing)
- [Acknowledgments](#acknowledgments)

---

Tessera runs in the browser and connects directly to Moonraker over one WebSocket per printer. Two optional services on the printer host let you install extensions and update Tessera itself from the browser.

The UI is built from **plugins**: the host provides the shell (printer tabs, sidebar, dashboard grid, settings, theming, notification surfaces) and every functional block — temperature graphs, macros, calibration wizards, file tables — is a plugin contribution. Third-party plugins are first-class citizens: they are loaded as Custom Elements and can be written in **any framework**.

<a id="features"></a>
## Features

<a id="dashboard-widgets"></a>
### Dashboard & widgets

A drag-and-drop grid of autonomous widgets, arranged per printer:

- **Temperature** — live multi-heater chart (temp / target / power), per-sensor chips, click-to-isolate series; a table or compact **cards** view (automatic by the widget's width), plus an optional per-heater **on-time timer**
- **Status** — print progress, layer & ETA, pause / resume / cancel, speed & flow factors
- **Macros** — buttons with automatic parameter forms parsed from your macro bodies (defaults pre-filled, required fields flagged)
- **Tools** — jog cross/rows, extrude & retract, force move, motors off, IDEX carriage modes (PRIMARY / COPY / MIRROR / experimental DIRECT-mode from [Dmitry Butyugin's fork of Klipper for IDEX printers](https://github.com/dmbutyugin/klipper/tree/generic-cartesian)), active-tool awareness, plus one-tap **QGL** / **Z-tilt** buttons when those commands are available
- **Limits** — velocity, acceleration, square-corner velocity and minimum cruise ratio on the fly
- **Outputs** — fan sliders and output-pin control (PWM and digital), plus read-only indicators for Klipper-managed auto-fans (heater_fan / controller_fan / temperature_fan)
- **LEDs** — adjust brightness and color for a light or individual pixels on an addressable strip
- **Camera** — live MJPEG/HLS views, multiple streams
- **Filament** — runout sensor status and enable/disable
- **Job queue** — reorder, start, manage queued prints
- **Console, jobs table, G-code preview, calibrations, bed mesh** — the main pages are available as widgets too

Each widget subscribes to the printer data it needs through the Moonraker proxy. Plugins run in the same browser page as the host.

Sliders pick one or two columns by the widget's own width. When blocks do not fit by height they go under accordions that remember their state, separately for wide and narrow dashboards.

**Editing the layout:** open **Settings → Edit layout**. Drag a widget and resize it from its edges; on a touch screen dragging starts with a long press, so a swipe still scrolls the page. On a narrow dashboard each card gets up/down buttons and a ruler with a thumb that changes the height row by row. The toolbar stays in view above the chip strip. Undo and redo (`Ctrl+Z`, `Ctrl+Y`) and **Discard changes** cover the layout and the chips together.

<p><img src="docs/screenshots/Dashboard-edit.png" alt="Dashboard layout editor with chip ordering controls and two resizable widget tiles" width="100%" /></p>

<a id="quick-access-chip-strip"></a>
### Quick-access chip strip

A persistent strip under the banners keeps the most urgent controls one tap away on **every page** — mid-print, on the jobs screen, in settings:

- **Temperature chips** — current value, target badge, heating/cooling trend, tap-to-set popover (optional heater on-time timer)
- **Macro chips** — run instantly, or open the parameter form
- **Output chips** — fan/pin state with spinning-fan feedback; preset buttons (0/25/50/75/100 %, binary pins 0/100) + fine slider
- **LED chips** — switch the whole strip or selected pixels on and off and restore their previous colors
- **Tuning chips** — pressure advance, retraction, flow and speed factor, with a live preview of the exact G-code that will be sent
- **Live Z chip** — step-adjust the running Z-offset (0.005–0.05 mm), bake it into the probe, save to config
- **Filament chips** — detected / empty / off at a glance, toggle from the popover
- **Power chips** — Moonraker power devices, **tap the chip itself to toggle** (lights, printer power, enclosure fan) — works even when Klipper is not ready, and respects server-side `locked_while_printing`

Chips survive navigation and printer switches. In dashboard edit mode you add them from per-provider accordion pickers, reorder them with buttons or by dragging, and remove them with explicit controls; removed or renamed devices show an explicit *unavailable* state instead of silently decaying. Touch and stylus reordering are supported through the same host-wide drag-and-drop polyfill used by other editable surfaces.

<p><img src="docs/screenshots/Dashboard.png" alt="Dashboard" width="100%" /></p>

<a id="calibration-suite"></a>
### Calibration suite

One page, four tabs, one consistent panel language — every action shows a read-only preview of the G-code it will run, and **sends exactly that preview**:

- **Input shaper** — `TEST_RESONANCES` / `SHAPER_CALIBRATE` with live fitted/recommended readouts, a runs table with apply-to-config, and an optional shell-command pipeline that renders resonance PNG graphs straight into your config folder
- **Belt tension** — auto-detected from kinematics (CoreXY / Delta / generic cartesian), comparative graph in a single run
- **Probe & Z offset** — auto-detected probe type (eddy current / probe / bltouch / endstop), calibration wizard, accuracy runs table, manual-probe overlay, multi-chip eddy selection
- **Heaters (PID)** — autotune with live temperature/power chart and Kp/Ki/Kd cards; the deviation monitor runs in the background for every heater on every configured printer, even while the page is closed, and links each alert back to the exact heater
- **Bed mesh** — sector-based 2D widget with average deviation per cell, uniform X/Y scale, axis rulers, click-to-zoom and right-click-to-zoom-out; full mesh tooling includes 3D surface visualization with vertical exaggeration, profile management, Z-tilt / QGL / screws-tilt tools, and TEST_Z refinement overlay

Long-running calibrations survive tab switches and printer switching — activity is tracked from Moonraker's g-code store, so a tune started in another client is visible here too.

<p><img src="docs/screenshots/Calib1.png" alt="Probe section" width="100%" /></p>

<p><img src="docs/screenshots/Calib2.png" alt="Heater section" width="100%" /></p>

<a id="files-editor-preview"></a>
### Files, editor, preview

- **Universal file table** across jobs / config / logs: extended G-code metadata (filament, time, thumbnails, printed/queued status), column manager with drag-to-reorder, per-printer sort & columns, context menus
- **Print history** — open a job to compare the slicer estimate with the actual print time or leave a note. **Print again** is available when the printer is idle and the original G-code file is still present and unchanged. The **Statistics** tab shows the printer’s failure rate and filament usage by material.
- **G-code preview** — 2D and 3D viewers with live print-progress overlay, layer scrubbing, **follow-print** mode, and **exclude object** controls. The 3D viewer renders extrusion as solid filaments rather than plain lines, while travel moves stay as thin guides. Exclude-object UI appears when Klipper actually reports print objects — i.e. during an active print — and every exclusion is irreversible and confirmation-guarded.

<p><img src="docs/screenshots/Gcode-preview.png" alt="3D toolpaths colored by line type with the layer slider set to the last layer" width="100%" /></p>

- **3MF inspector** — open OrcaSlicer / Bambu-lineage projects in the browser: inspect plates, slice summaries and filament slots, preview thumbnails, and **extract the embedded G-code** for printing (raw `.3mf` is never uploaded to Moonraker)

<p><img src="docs/screenshots/3MF.png" alt="3MF upload dialog" width="100%" /></p>

#### Config & G-code editor

Open multiple files in tabs with Klipper, G-code and Jinja highlighting, a section index, find/replace, line numbers and bracket pairing. Jump from a macro call to its definition, or edit it in place. Minimize the editor to visit another page or printer and return to your unsaved edits.

**Saving Klipper configs.** Compare a file with its backup and bring individual changes back into the editor. **Save all & Restart** saves the edited configs and restarts Klipper once. If startup fails, a notification takes you to the backup comparison so you can choose what to restore.

<p><img src="docs/screenshots/Config-compare.png" alt="IDEX.cfg beside its backup with a changed section highlighted and a control to restore that block" width="100%" /></p>

<a id="system-notifications"></a>
### System & notifications

- **Right panel** (always available): emergency stop, service restarts, power devices, host shutdown/reboot, upload-and-print, Moonraker accounts
- **Notification center** — owned by the host and open to every plugin (`api.notifications.push`): toasts + a filterable side panel, aggregated across all configured printers with per-printer badges; fed by Klipper responses, shutdowns, **TMC driver flags** (over-temperature / stall, edge-detected), **host throttling and MCU link / CAN bus problems** (debounced), guard denials, plugin notifications, and your own Klipper macros (`M118 MPU_NOTIFY …`)
- **Machine page** with tabs (`Alt+1/2/3`) and a health strip (host · MCU · drivers) above them:
  - **System** — system info, SD card, live host load charts
  - **Monitoring** — host throttling / under-voltage (Raspberry Pi) and CPU temperature; per-MCU load, retransmit and round-trip charts, CAN bus state; TMC driver status table with decoded flags and "seen earlier" history
  - **Storage & updates** — storage, database, update manager with commit history and rollback
- **Klipper state banner** — distinct from connection status: firmware errors and startup are shown where they belong. Collapsed, it shows the error title, or the state, file and progress of a print

<a id="console"></a>
### Console

A view over Moonraker's g-code store with command autocomplete (including **macro-parameter mode**: type `MACRO ` and get `NAME=` suggestions with types and defaults), a built-in G/M-code catalog with parameter signatures, regex message filters, and reverse/autoscroll preferences.

<p><img src="docs/screenshots/Console.png" alt="Console" width="100%" /></p>

<a id="multi-printer-personalization"></a>
### Multi-printer & personalization

- **Printer tabs** with per-printer dashboard layout, chip strip, widget providers, page visibility and plugin settings
- **Warm switching** — per-printer hook cores are kept alive across tab changes and fleet drawer cycles, so returning to a printer restores live data without a cold resubscribe flash
- **Fleet mode** — tap the chevron tab hanging under the header to slide open a drawer showing every printer's camera, print status, tool position, and temperatures in a live card grid. Each card is read-only and talks to its own printer; tap **Activate** to jump to that printer's dashboard. Panels are plugin-contributed (`printerPanels` in the manifest), so third-party plugins can add their own fleet cards.
- **Fleet search & filters** — the drawer header has a search box (printer name or the file being printed) and filter buttons (printing / idle / Klipper error) with counters. On narrow screens the buttons collapse to icons; the layout is RTL-ready. The search data comes from the fleet panels themselves (`api.fleet`); the host does not interpret it.
- **Fleet panel editor** — the drawer header includes an **Edit panels** action: reorder fleet panels with drag-and-drop and hide/show them per device. The layout is stored in `mpu:v2:ui` and applied consistently across printer cards. Reordering uses CSS `order` rather than moving DOM nodes, so Custom Elements are not remounted and keep their content and height.

<p><img src="docs/screenshots/Fleet-overview.png" alt="Fleet Overview with two printers side by side, one on standby and the other in Klipper shutdown" width="100%" /></p>

- **Offline overlay** — infrastructure-only (never reads business data); you can switch printers without dismissing it
- **Settings sync** — each plugin can share one set of preferences across printers on this device. To share a printer’s dashboard, chips and per-printer plugin settings with another browser, import a settings export there. Both browsers then use that printer’s settings in Moonraker. Appearance stays specific to each device.
- **Settings export and import** — in **Settings → About / Debug**: a JSON file with your preferences, without authorization tokens
- **Appearance & accessibility** — light and dark themes with optional high contrast, custom accents and backgrounds. Adjust text size from 80% to 150%, change letter spacing or upload your own font.
- **i18n** — English & Russian, RTL-ready layout
- **Narrow screens** — in a window up to 768px the side panels open as full-width overlays. Banners, chips and the dashboard follow the width of the work area, so they can go narrow on a wide window too: the dashboard becomes one column (each widget keeps its row height), banners are collapsed by default, and chips start closed and open as a two-row scrolling strip; both collapse on scroll down. On a wide screen banners and chips collapse only when they take too much height. Settings shows a list of tabs, and a tab opens in its place with a back button. Pages and widgets adapt to their own width

<a id="hotkeys"></a>
### Hotkeys

Keyboard navigation plus shortcuts contributed by plugins, all remappable in **Settings → Hotkeys**:

- **Navigation** — `F` toggles fleet mode, `Ctrl+1` … `Ctrl+9` jump to the printer with that number, `Ctrl+←` / `Ctrl+→` cycle through printers, `Ctrl+↑` / `Ctrl+↓` cycle through sections, `D` opens the dashboard, `R` / `L` toggle the right panel and the left menu, `N` the notification center
- **Editing the layout** — `Ctrl+Z` undoes a step, `Ctrl+Y` or `Ctrl+Shift+Z` redoes it
- **Plugin shortcuts** — a plugin declares them in its manifest with a scope: *global* (everywhere), *dashboard* (only on the dashboard) or *plugin* (only on that plugin's own page)
- **Layout-independent** — letters and digits match the physical key, so `Ctrl+K` works on a Russian layout too; modifiers are `Ctrl`, `Alt`, `Shift`, `Cmd`/`Meta`, and `Mod` means Cmd on Apple platforms and Ctrl elsewhere
- **Conflict-safe** — if two shortcuts collide, **both are disabled** with a console warning and a mark in Settings (the same key is fine for *dashboard* + *plugin*, or for two different plugins' own pages)
- **Typing-safe** — bare keys and `Shift+key` never fire while you type in a field; `Ctrl`/`Alt`/`Cmd` combos do by default, and a shortcut can opt out with `allowInInputs: false`, as `Ctrl+arrows` and `Ctrl+Z` do
- **Yours to change** — rebind, disable or reset any shortcut (host or plugin); overrides are stored device-wide

Some combinations are claimed by the browser or OS before the page sees them (for example `Ctrl+1…9` tab switching in some browsers, or `Ctrl+←/→` Spaces switching on macOS) — rebind those in Settings.

<a id="requirements"></a>
## Requirements

- **Klipper** + **Moonraker** on the printer host (recent versions; Moonraker with file, update and device-power APIs)
- A modern evergreen browser (Custom Elements, ES modules, `DecompressionStream` for 3MF)
- On the host: a regular user with `sudo` (the installer refuses to run as root), `curl`, `tar`, `gzip`, `sha256sum`, `nginx`, `python3` ≥ 3.7, `ca-certificates`. The installer adds missing packages on Debian-family systems; elsewhere install them yourself. Node.js is for development only

Optional companions:

| Component | Enables |
|---|---|
| `gcode_shell_command` Klipper extension | shaper / belt PNG graphs (install manually via kiauh) |
| crowsnest / mjpegstreamer / ustreamer | camera widgets |
| Spoolman (via Moonraker) | optional `tessera/spoolman` plugin from the [tessera-ext](https://github.com/idex-eclipse/Tessera-Ext) registry: spool per tool, pre-print filament check |
| Load cell in the nozzle + Klipper `pa_tester` | optional `tessera/pa-tester` plugin from the [tessera-ext](https://github.com/idex-eclipse/Tessera-Ext) registry: Pressure Advance tab in Calibrations with a live load cell graph |
| Load cell in the nozzle + Klipper `autopa` and/or `kapat` | optional `tessera/pa-autotune` plugin from the [tessera-ext](https://github.com/idex-eclipse/Tessera-Ext) registry: PA Autotune tab in Calibrations with the web UI of the installed provider |

<a id="installation"></a>
## Installation

<a id="installer-one-liner"></a>
### One-liner (Armbian / Debian)

```bash
(tmp="$(mktemp)" && trap 'rm -f "$tmp"' EXIT && \
  curl -fsSL https://raw.githubusercontent.com/idex-eclipse/tessera/main/deploy/install.sh \
    -o "$tmp" && bash "$tmp")
```

The installer opens a kiauh-style menu. Choose **1) Install** and answer four
questions: installation directory, nginx port, Moonraker address and Klipper config
directory. The branch and "plugins by URL" come from **S) Settings**: defaults are
`main` and *blocked*. Install will:

1. install system dependencies (`curl`, `tar`, `nginx`, `python3`) if missing;
2. download the prebuilt UI of the chosen branch into `~/tessera` and check its sha256. Nothing is built on the printer;
3. write an nginx site (`sites-available/tessera` + symlink in `sites-enabled`) modeled on the kiauh/fluidd pattern: SPA fallback, no-cache `index.html`, gzip, unlimited upload size, `location /extensions/` for plugin provisioning, `location /tessera-api/` for the UI install service, and reverse-proxies `/websocket` + `/printer|api|access|machine|server/` to Moonraker. Note that the first printer Tessera creates connects to `<host>:7125` directly, not through this proxy. If Moonraker refuses that connection, add the UI's address to `cors_domains` in `moonraker.conf`, or set the printer's URL to `http://<host>:8000` to go through the proxy;
4. create `tessera-shell.cfg` (shaper/belt graph shell commands) in your Klipper config dir and include it in `printer.cfg` **only if** the `gcode_shell_command` extension is detected. Otherwise it prints the manual kiauh install instructions and leaves the include out, so a missing extension can never brick your config on restart;
5. create the `tessera` and `tessera-ext` commands and enable the selected services for installing extensions and updating Tessera from the browser. In **Settings → About → Update**, you can update the current branch or switch to another published build.
6. remind you to `FIRMWARE_RESTART` when ready.

<a id="installer-menu"></a>
### Installer menu: `tessera`

After installation the same menu is the `tessera` command. The temporary installer
file is removed automatically. Navigation works like kiauh: type a letter or number, then press
Enter.

```
╔═══════════════════════════════════════════════════════╗
║ ~~~~~~~~~~~~~~~~~~~ [ Main Menu ] ~~~~~~~~~~~~~~~~~~~ ║
╟──────────────────┬────────────────────────────────────╢
║  1) [Install]    │   Tessera: Installed               ║
║  2) [Update]     │    Branch: main                    ║
║  3) [Remove]     │    Commit: e79351f (2026-10-31)    ║
║                  │     nginx: port 8000               ║
║                  ├────────────────────────────────────╢
║  S) [Settings]   │ Plugins by URL: blocked            ║
║  E) [Extensions] │     Extensions: 1 installed        ║
╟──────────────────┴────────────────────────────────────╢
║                        Q) Quit                        ║
╚═══════════════════════════════════════════════════════╝
```

| Item | What it does |
|---|---|
| **1) Install** | first installation (see above) |
| **2) Update** | shows the installed commit and the commit of the branch's published build. *Update Tessera* downloads the build and rewrites the nginx/Klipper config without asking anything. *Reinstall* downloads the build again even if it is current |
| **3) Remove** | complete uninstall. It lists everything first and asks for confirmation: nginx site and logs, the `[include]` in `printer.cfg` (backup: `printer.cfg.tessera-bak`), `tessera-shell.cfg`, both commands, the service units, `~/tessera`, `install.conf`, the addresses and tokens of plugin services, and the nginx upgrade map unless another site uses it. Installed extensions can be kept in `~/tessera-extensions-backup`. Packages (nginx, python3) and your `shapers/` graphs stay |
| **S) Settings** | choose a branch with a published build, allow plugins by URL, and turn browser-based extension installation and Tessera updates on or off |
| **E) Extensions** | the plugin manager, see [Extensions](#installing-extensions) |

<details>
<summary><strong>Settings file, environment variables, non-interactive use</strong></summary>

The installer keeps its answers in `~/.config/tessera/install.conf`, so Update asks
nothing. For an installation made before the menu existed, the values are detected
from `build-info` or git, the nginx config and `extensions/policy.json`.

Commands without the menu: `tessera install | update | reinstall | remove | extensions`.
Without a terminal, or with `TESSERA_NO_PROMPT=1`, a bare run installs or updates
without questions (CI).

Environment variables override `install.conf`:

| Variable | Default | Purpose |
|---|---|---|
| `TESSERA_DIR` | `~/tessera` | build + extensions directory |
| `TESSERA_BRANCH` | `main` | branch with a published build |
| `TESSERA_REPO` | upstream repo | forks |
| `TESSERA_PORT` | `8000` | nginx port for the UI (asked again on conflict) |
| `TESSERA_MOONRAKER` | `127.0.0.1:7125` | Moonraker upstream for the proxy |
| `TESSERA_KLIPPER_CFG` | `~/printer_data/config` | Klipper config dir (set it by hand for multi-instance setups) |
| `TESSERA_KLIPPER_DIR` | `~/klipper` | used to detect `gcode_shell_command` |
| `TESSERA_ALLOW_REMOTE_PLUGINS` | previous choice (`0` on first install) | `1` = allow installing UI plugins by URL (turns off the CSP) |
| `TESSERA_UI_INSTALL` | previous choice (`1` on first install) | `0` = plugins through `tessera-ext` only, no service for the UI |
| `TESSERA_UI_UPDATE` | previous choice (`1` on first install) | `0` disables Tessera updates from the browser |
| `TESSERA_ARCHIVE` | none | install from a local archive (`tools/pack-release.sh`): forks, offline |
| `TESSERA_SKIP_NGINX=1` | off | bring your own reverse proxy |
| `TESSERA_SKIP_KLIPPER_CFG=1` | off | web UI only, touch no Klipper config |
| `TESSERA_NO_PROMPT=1` | off | fully non-interactive (CI) |

More: [docs/en/deployment.md](docs/en/deployment.md#installing-the-host-deployinstallsh).

</details>

<a id="installing-extensions"></a>
### Extensions

Optional plugins are installed from the [tessera-ext](https://github.com/idex-eclipse/Tessera-Ext)
registry, which holds each plugin's open sources and prebuilt archives. A plugin is
downloaded, checked against its sha256 and unpacked into `~/tessera/extensions/`; nothing is
built on the printer. The easiest way is in the UI: **Settings → Plugins → Plugin registry**.
The manager selects the newest release compatible with this Tessera and its dependencies.
**Install** also enables the plugin in the current browser. To install from a terminal, use `tessera-ext`:

```bash
tessera-ext                     # menu: Install / Update / Remove (or E) in the `tessera` menu)
tessera-ext install spoolman    # or directly
tessera-ext branch dev          # registry branch, e.g. unreleased versions (menu: S) Settings)
```

After a **terminal installation**, open **Settings → Plugins → Refresh → Install** to enable the plugin in this browser. After updating an extension, reload the page to use its new code. [Extension installation guide](docs/en/deployment.md#from-the-plugin-registry-recommended).

<a id="manual-development"></a>
### Manual / development

```bash
git clone https://github.com/idex-eclipse/tessera.git
cd tessera
npm install
npm run dev        # vite dev server + /extensions/ middleware
npm run build      # production bundle → host/dist
npm run typecheck  # tsc --noEmit
npm run svelte-check
npm run test       # vitest
```

Serve `host/dist` with any static server and reverse-proxy Moonraker's API and
WebSocket to the same origin (see `deploy/install.sh` for the reference nginx
config).

<a id="first-launch"></a>
### First launch

1. Open `http://<printer-host>:8000`.
2. Tessera has already created a first printer, `MyPrinter`, at `<host>:7125`. Change its URL in **Settings → Printers** if Moonraker is elsewhere, and add more printers with **[+]** in the printer tabs.
3. Tessera connects and lights up only the widgets, chips and pages your printer actually has — feature detection is per printer.

<a id="for-developers"></a>
## For developers

<a id="documentation"></a>
### Documentation

Full developer documentation lives in [`docs/en`](docs/en/README.md) (Russian: [`docs/ru`](docs/ru/README.md)):

| | |
|---|---|
| [Plugin development guide](docs/en/plugin-development.md) | manifest, Custom Element contract, build rules, lifecycle, pitfalls |
| [Surfaces](docs/en/surfaces.md) | pages, widgets, banners, overlays, chips, fleet panels, hotkeys |
| [PluginApi](docs/en/plugin-api.md) | the full API reference |
| [Moonraker proxy](docs/en/moonraker-proxy.md) | requests, subscriptions, cache, polling, errors, auth |
| [Guards](docs/en/guards.md) · [Hotkeys](docs/en/hotkeys.md) | pre-flight request checks · keyboard shortcuts |
| [Settings](docs/en/settings.md) · [i18n & theming](docs/en/i18n-and-theming.md) · [Deployment](docs/en/deployment.md) | storage, translations & CSS variables, installing plugins and the host |
| [Architecture](docs/en/architecture.md) | how the host is put together |

<a id="architecture"></a>
### Architecture in one paragraph

The **host** is a deliberately dumb orchestrator: printer tabs, sidebar, dashboard grid, settings, theme, locale, and the persistent surfaces (banners, chip strip, overlays, right panel). It never parses Moonraker's protocol and never reads business data to draw its own chrome (the single exception is the opaque fleet index: tags and search text that fleet panels publish for fleet search and filters, which the host stores and compares but never interprets). **MoonrakerProxy** pools one WebSocket per printer with snapshot caching, subscription de-duplication and poll-on-demand. **GuardAgent** wraps every plugin `request()` in a declarative pre-flight chain and is target-printer aware, so fleet/multi-printer actions are checked against the printer being addressed. **Plugins** are autonomous contributions — pages, widgets, chips, overlays, banners, printer panels — that subscribe to the proxy themselves and never talk to each other. Per-printer data hooks are pooled through a **core-keeper**: cores are created lazily, reference-counted, and kept alive after consumers unmount, so plugin state survives navigation and fleet drawer cycles. The **SDK** is a thin hook layer. All contribution kinds (pages, widgets, overlays, banners, chips, printer panels, hotkeys) go through one registry table, a single per-plugin API cache serves every surface, and a **HotkeyManager** resolves keyboard shortcuts across host and plugins. There is no backend, no shared state bus, and no plugin-to-plugin channel, by design.

<a id="plugin-model"></a>
### Plugin model

Remote plugins declare the minimum Plugin API version they use in their manifest (for example, `"pluginApi": "1.0"`). Tessera 1.1.0 supports Plugin API 1.0 and 1.1.

```ts
interface PluginManifest {
  id: string; name: string; version: string; entry: string;
  pluginApi?: string;                // required for remote plugins on stable 1.x hosts
  pages?: PageContribution[];        // sidebar entries, receive route query as params
  widgets?: WidgetContribution[];    // dashboard tiles (+ optional headerElement)
  chips?: ChipContribution[];        // quick-access strip: element + pickerElement
  overlays?: OverlayContribution[];  // floating windows (visibility = plugin's call)
  banners?: BannerContribution[];    // in-flow blocks above main
  collapsedBanners?: CollapsedBannerContribution[]; // collapsed banner view
  rightPanel?: RightPanelContribution; // unique slot — accepted from @core/system only
  printerPanels?: PrinterPanelContribution[]; // fleet cards: one instance per printer
  hotkeys?: HotkeyContribution[];    // keyboard shortcuts: global / dashboard / plugin-page scope
  guards?: GuardContribution[];      // pre-flight request interception
  locales?: string[];
  defaultSettings?: Record<string, unknown>;
}
```

Surfaces are rendered as **Custom Elements**; the host injects the plugin API and params as properties (`api`, `params`). Core plugins use Svelte 5 runes via a context auto-wrapper; **remote plugins can be written in any framework** — the contract is CE + property injection (battle-tested with a React 18 plugin).

The plugin API gives you:

```ts
api.moonrakerFor(printerId) // guarded request(), subscribe(), onNotify(), poll(),
                            // httpBaseUrl, readyState and auth token for an explicit printer

api.settingsFor(printerId)  // namespaced get/set/onChange for an explicit printer
                            // (or device-global when sync is enabled)

api.i18n                    // t(key, params), live locale
api.theme                   // current theme
api.fleet                   // publish tags and search text for fleet search and filters
api.services                // proxy to the plugin's own HTTP services (no CORS needed,
                            // the token stays on the printer)
api.setActivePrinter(id)    // switch the active printer
api.guards.resume(...)      // continue a frozen request chain
api.printers               // printer registry (read-only); onPrintersChange
api.onPrinterChange / onLocaleChange / onThemeChange
```

**Printer panels** (`printerPanels`) are Custom Elements that render once per printer while fleet mode is open. The host injects `params.printerId`; the panel reads its data through `api.moonrakerFor(printerId)` and persists preferences through `api.settingsFor(printerId)`. Each panel instance is isolated — unmounting one card does not affect others, and closing the drawer tears down all subscriptions cleanly.

The fleet drawer can reorder and hide these panels per device. The host keeps the DOM in stable registration order and changes visual order with CSS `order`, so panels are not remounted when the user drags them. This preserves Custom Element internal state and avoids zero-height collapse artifacts.

Core plugins ship four fleet panels today:

- camera (`@core/widgets`)
- print status (`@core/system`)
- tool position (`@core/widgets`)
- temperatures (`@core/widgets`)

Third-party plugins can contribute their own fleet panels using the same
contract.

<a id="guards"></a>
### Guards

Guards are declarative matchers on the request **method string** (e.g. `printer.gcode.script`, `printer.print.start`). The host builds a chain from all matching guards minus the initiator's own (anti-recursion), walks it sequentially, and each handler returns `allow`, `deny` (with attribution) or `freeze` — a parked request the guarding plugin resumes via token after showing its own overlay. Handlers receive the target printer id, so multi-printer and fleet actions can be validated against the printer actually being addressed. Timeouts are fail-closed (10 s decision, 10 min park) and surface in the notification center. Guards never mutate requests, have no priorities beyond registration order, and are a **pre-flight check of local actions, not a security boundary** — prints started from other clients are invisible to them by design.

<a id="hotkeys-api"></a>
### Hotkeys API

Shortcuts are declarative, like guards:

```json
{ "hotkeys": [ { "id": "acme-refresh", "scope": "plugin", "keys": "Alt+R",
                 "handler": "refreshHandler", "titleKey": "acme.hotkey.refresh" } ] }
```

`handler` names an export of the plugin module with the signature `(api, event) => void | Promise<void>`. `scope` is `global`, `dashboard` or `plugin`. The host owns the listener, scope resolution, conflict detection (colliding shortcuts are disabled together) and the user's rebinding UI; the plugin just reacts. See the [hotkeys reference](docs/en/hotkeys.md).

<a id="remote-plugins-delivery"></a>
### Remote plugins & delivery

Four layers, no auto-updates in the browser — **files on disk are the source of truth**
(analogous to Klipper extras):

1. **Provisioning** — `extensions/<id>/` on the host (dev: vite middleware; prod: nginx `location /extensions/`). Reviewed plugins come from the [tessera-ext](https://github.com/idex-eclipse/Tessera-Ext) registry in the UI or through `tessera-ext`: prebuilt archives checked against sha256, nothing is built on the printer;
2. **Discovery** — same-origin catalog `/extensions/index.json`, regenerated by `tessera-ext sync`; plus an advanced *Add by URL* mode with a trust confirmation and an `external` badge;
3. **Loading** — fetch manifest → resolve entry against the manifest URL → `import()` → merge locales → sanitize contributions;
4. **Enablement** — enable a plugin per printer and check its installed version. *Update* refreshes the manifest. Reload the page to run updated plugin code.

Remote plugin build rules (vite lib-mode): define `process.env.NODE_ENV`, keep runtime dependencies bundled (bare imports don't resolve in browser `import()`), and keep `manifest.entry` in sync with the built filename.

<a id="where-settings-live"></a>
### Where settings live

The browser keeps its working copy in `localStorage` under `mpu:v2:*`. Tessera mirrors dashboard layouts, chips and per-printer plugin settings in that printer’s Moonraker database. It mirrors device preferences separately for each browser. The printer list, active printer, access tokens and background image stay on the device. [Settings and storage](docs/en/settings.md#mirror-in-moonraker).

<a id="project-structure"></a>
<details>
<summary><strong>Project structure</strong></summary>

```
tessera/
├── host/src/
│   ├── core/        # proxy pool, guard agent, loader, registry, settings store, i18n
│   ├── pages/       # dashboard grid, settings sections
│   ├── components/  # layout, tabs, sidebar, slots, overlays/banners/chips hosts
│   ├── i18n/        # host locales (en, ru)
│   └── styles/      # global.css — the single source of theme variables
├── plugin-sdk/src/  # types, svelte hooks, define-plugin, CE define-element
├── plugins/
│   ├── shared/      # UI bricks + pure parsers (file table, editor, highlight,
│   │                #   macro-params, header-help, klippy-state, slider, color-picker,
│   │                #   3MF inspector, uPlot core, core-keeper, loader, accordion,
│   │                #   responsive, exclude-objects) — never a data bus
│   ├── widgets-core/  # temperature, macros, tools, limits, outputs,
│   │                  #   LEDs, camera, filament, job-queue + their chips + fleet panels
│   ├── calibrations/  # shaper / belts / probe / heaters / mesh + livez chip
│   ├── system/        # status widget and fleet panel, right panel, banner,
│   │                  #   notifications, machine page, power chip
│   └── console · jobs · history · config · gcode-preview
├── extensions/      # remote-plugin provisioning folder (index.json generated)
├── tools/           # for development and CI: extensions-sync.cjs, registry-pack.cjs, pack-release.sh
├── deploy/          # install.sh (menu: `tessera`), install-ext.sh and tessera-ext.py (`tessera-ext`, the service), tests/
└── docs/            # developer documentation (en/, ru/)
```

</details>

<a id="licensing"></a>
## Licensing

- **GNU GPL v3.0 or later** (`GPL-3.0-or-later`) for the whole repository. Forks and distributions (appliance images, pre-loaded boxes) must stay open. This matches the Klipper/Moonraker ecosystem.

<a id="acknowledgments"></a>
## Acknowledgments

[Klipper](https://www.klipper3d.org/) and [Moonraker](https://github.com/Arksine/moonraker) firmware/API ecosystems; [Mainsail](https://mainsail.xyz/) and [Fluidd](https://fluidd.xyz/) for UX inspiration; [Svelte](https://svelte.dev/), [Vite](https://vitejs.dev/), [uPlot](https://github.com/leeoniya/uPlot) and [three.js](https://threejs.org/) under the hood.

---

<p align="center">
  <em>Tessera — modular UI for modular printers.</em>
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.ru.md">Русский</a>
</p>
