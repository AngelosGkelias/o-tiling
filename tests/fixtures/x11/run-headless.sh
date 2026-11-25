#!/usr/bin/env bash
# Isolated headless GNOME Shell harness for the X11 window fixtures.
#
# Safety:
#   - private XDG data, config, cache, state, and runtime directories
#   - GSettings keyfile backend (never dconf, never the live session)
#   - private D-Bus session and a private headless Xwayland display
#   - aborts if Xwayland or its auth file is outside the private runtime
#
# Requirements: gnome-shell (Wayland), dbus-run-session, gcc, libX11 headers,
#               glib-compile-schemas, tsc (repo node_modules).
#
# usage:
#   tests/fixtures/x11/run-headless.sh [MODE ...]
#   MODES: normal fixed fixed-tall fixed-no-max-height min two-fixed
#          late-class late-class-fixed late-title-float late-dialog-type
#          late-fixed maximized-at-map fullscreen-at-map fullscreen-toggle
#          tile-via-unminimize fixed-toggle late-resize
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../.." && pwd)
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/o-tiling-x11.XXXXXXXX")
EXT_ID=o-tiling@oliwebd.github.com
MODES=("$@")
[ ${#MODES[@]} -eq 0 ] && MODES=(normal fixed late-title-float)

export XDG_RUNTIME_DIR=$ROOT/runtime
export XDG_DATA_HOME=$ROOT/data
export XDG_CONFIG_HOME=$ROOT/config
export XDG_CACHE_HOME=$ROOT/cache
export XDG_STATE_HOME=$ROOT/state
export GSETTINGS_BACKEND=keyfile
export NO_AT_BRIDGE=1
export XDG_CURRENT_DESKTOP=GNOME
export XDG_SESSION_TYPE=wayland
unset DISPLAY WAYLAND_DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS

mkdir -p "$ROOT"/{data,config,cache,state,runtime,bin}
chmod 700 "$ROOT/runtime"

gcc -O2 -Wall -Wextra -o "$ROOT/bin/ot-fixture-window" "$HERE/ot-fixture-window.c" -lX11
gcc -O2 -Wall -Wextra -o "$ROOT/bin/ot-window-probe" "$HERE/ot-window-probe.c" -lX11

BUILD=${OT_BUILD_DIR:-$ROOT/build}
if [ ! -f "$BUILD/extension.js" ]; then
    echo "compiling $REPO to $BUILD (no production files are touched)"
    (cd "$REPO" && pnpm exec tsc --outDir "$BUILD")
fi

EXT=$XDG_DATA_HOME/gnome-shell/extensions/$EXT_ID
mkdir -p "$EXT"
cp -r "$BUILD/"* "$EXT/"
cp "$REPO/metadata.json" "$REPO/stylesheet.css" "$EXT/"
cp -r "$REPO/schemas" "$EXT/schemas"
rm -f "$EXT/schemas/gschemas.compiled"
glib-compile-schemas "$EXT/schemas"
cp -r "$REPO/icons" "$REPO/keybindings" "$EXT/" 2>/dev/null || true

mkdir -p "$XDG_CONFIG_HOME/o-tiling"
printf '%s\n' '{"float":[],"log_on_focus":true}' > "$XDG_CONFIG_HOME/o-tiling/config.json"

gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "['$EXT_ID']"
gsettings set org.gnome.shell disable-extension-version-validation true
for key in log-level tile-by-default skip-overview active-hint gap-inner gap-outer smart-gaps show-title; do
    case "$key" in
        log-level) value=4;;
        tile-by-default|skip-overview) value=true;;
        active-hint|smart-gaps|show-title) value=false;;
        gap-inner|gap-outer) value=0;;
    esac
    gsettings --schemadir "$EXT/schemas" set "org.gnome.shell.extensions.o-tiling" "$key" "$value"
done

rm -f "$XDG_RUNTIME_DIR/gnome-shell-disable-extensions"

cat > "$ROOT/inner.sh" <<'INNER'
set -euo pipefail
ROOT=$1; shift
MODES=("$@")

export XDG_RUNTIME_DIR XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME
export GSETTINGS_BACKEND NO_AT_BRIDGE XDG_CURRENT_DESKTOP XDG_SESSION_TYPE
unset DISPLAY WAYLAND_DISPLAY
export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"

gnome-shell --headless --wayland --virtual-monitor 1920x1080 > "$ROOT/shell.log" 2>&1 &
SHELL_PID=$!
PIDS=()
cleanup() {
    for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
    kill "$SHELL_PID" 2>/dev/null || true
    for pid in "${PIDS[@]}"; do wait "$pid" 2>/dev/null || true; done
    wait "$SHELL_PID" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for _ in $(seq 1 200); do
    grep -q "Using public X11 display" "$ROOT/shell.log" 2>/dev/null && break
    sleep 0.1
done
XDISP=$(sed -n 's/.*Using public X11 display \(:[0-9]*\).*/\1/p' "$ROOT/shell.log" | head -1)
auth_files=("$XDG_RUNTIME_DIR"/.mutter-Xwaylandauth.*)
XAUTH=${auth_files[0]}
if [ -z "$XDISP" ] || [ ! -f "$XAUTH" ]; then
    echo "ERROR: nested Xwayland did not start; see $ROOT/shell.log" >&2
    exit 1
fi
case "$XAUTH" in "$XDG_RUNTIME_DIR"/*) ;; *) echo "ERROR: unsafe XAUTHORITY $XAUTH"; exit 1;; esac
export DISPLAY=$XDISP
export XAUTHORITY=$XAUTH
echo "nested X display: $XDISP"

gdbus wait --session --timeout 15 org.gnome.shell.extensions.OTiling
sleep 1
for mode in "${MODES[@]}"; do
    "$ROOT/bin/ot-fixture-window" --mode "$mode" > "$ROOT/fix-$mode.out" 2> "$ROOT/fix-$mode.err" &
    PIDS+=($!)
    sleep 0.8
done
sleep 7

echo "--- windows ---"
"$ROOT/bin/ot-window-probe" | tee "$ROOT/probe.txt"
echo "--- o-tiling log tail ---"
grep -E "o-tiling:|Window did not fit|attach to workspace|first-frame" "$ROOT/shell.log" | tail -40 || true
echo "--- artifacts: $ROOT/{probe.txt,shell.log,fix-*.out} ---"
INNER

if ! dbus-run-session -- bash "$ROOT/inner.sh" "$ROOT" "${MODES[@]}" 2> "$ROOT/dbus.log"; then
    cat "$ROOT/dbus.log" >&2
    echo "Logs are in $ROOT" >&2
    exit 1
fi
exit 0
