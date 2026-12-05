#!/usr/bin/env bash
# Exercise the standalone installer's Klipper edit without touching a printer.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
KLIPPER_INCLUDE='[include tessera-shell.cfg]'
KLIPPER_COMMENT='# Tessera shell graphs (extension found)'
# The downloaded installer has no test entrypoint; load only the edit function.
source <(sed -n '/^ensure_klipper_include() {/,/^}/p' "$REPO/deploy/install.sh")

tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
# Keep fixture failures short enough to spot in CI logs.
fail() { printf 'FAILED: %s\n' "$1" >&2; exit 1; }
# Count only exact include lines, including those after SAVE_CONFIG.
include_count() { grep -Fxc "$KLIPPER_INCLUDE" "$1" || true; }

cfg="$tmp/printer.cfg"
cat > "$cfg" <<'CFG'
[printer]
kinematics: cartesian
#*# <---------------------- SAVE_CONFIG ---------------------->
#*# [heater_bed]
#*# control = pid
CFG
cp "$cfg" "$tmp/original.cfg"
ensure_klipper_include "$cfg"
[ "$(include_count "$cfg")" = 1 ] || fail 'include count after install'
[ "$(grep -nFx "$KLIPPER_INCLUDE" "$cfg" | cut -d: -f1)" -lt "$(grep -n 'SAVE_CONFIG' "$cfg" | cut -d: -f1)" ] || fail 'include follows SAVE_CONFIG'
cmp -s <(sed -n '/^#\*# <.*SAVE_CONFIG/,$p' "$cfg") <(sed -n '/^#\*# <.*SAVE_CONFIG/,$p' "$tmp/original.cfg") || fail 'generated data changed'
cp "$cfg" "$tmp/installed.cfg"
ensure_klipper_include "$cfg"
cmp -s "$cfg" "$tmp/installed.cfg" || fail 'repeat install changed the config'

# An older installer may have appended these lines after generated data.
cp "$tmp/original.cfg" "$cfg"
printf '%s\n%s\n' "$KLIPPER_COMMENT" "$KLIPPER_INCLUDE" >> "$cfg"
ensure_klipper_include "$cfg"
cmp -s "$cfg" "$tmp/installed.cfg" || fail 'misplaced include was not repaired'

printf '[printer]\nkinematics: cartesian\n' > "$cfg"
ensure_klipper_include "$cfg"
ensure_klipper_include "$cfg"
[ "$(include_count "$cfg")" = 1 ] || fail 'include count without SAVE_CONFIG'

# Replacing the target must not replace a printer.cfg symlink itself.
ln -s "$cfg" "$tmp/linked.cfg"
printf '[printer]\nkinematics: cartesian\n#*# <--- SAVE_CONFIG --->\n#*# value = 1\n' > "$cfg"
ensure_klipper_include "$tmp/linked.cfg"
[ -L "$tmp/linked.cfg" ] || fail 'printer.cfg symlink was replaced'
[ "$(include_count "$cfg")" = 1 ] || fail 'linked config missing include'

printf 'Klipper include checks passed.\n'
