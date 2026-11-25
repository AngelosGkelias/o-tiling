# X11 window classification and sizing fixtures

Two Xlib programs and an isolated GNOME Shell harness reproduce windows that
publish metadata late or constrain their size.

- `ot-fixture-window.c` — maps one or two windows with controlled
  `WM_CLASS`, title, `_NET_WM_WINDOW_TYPE`, and `WM_NORMAL_HINTS`, and can
  change them after map (late class/title/type, late fixed-size, late resize).
- `ot-window-probe.c` — prints the managed X11 clients from
  `_NET_CLIENT_LIST` with frame geometry, class, title, `WM_NORMAL_HINTS`,
  `_NET_FRAME_EXTENTS`, window type and state.
- `run-headless.sh` — runs a nested, headless GNOME Shell with a private
  Xwayland display, private XDG directories, a private D-Bus session and the
  GSettings keyfile backend.

## Requirements

`gnome-shell` (Wayland), `dbus-run-session`, `gcc`, X11 development headers
(`libX11-devel`), `glib-compile-schemas`, and the repository's `tsc` in
`node_modules`.

## Build and run

```sh
tests/fixtures/x11/run-headless.sh normal fixed
# or against an existing compiled tree:
OT_BUILD_DIR=/tmp/ot-build tests/fixtures/x11/run-headless.sh late-title-float
```

The script prints the window geometry and the relevant O-tiling log lines.
It also prints the path to the fresh temporary directory containing
`probe.txt`, `shell.log`, and the fixture output.

## Modes

| Mode | What it sets |
|---|---|
| `normal` | 900x600, no size hints |
| `fixed` | 1200x900, `min == max` (Mutter marks it non-resizable) |
| `fixed-no-max-height` | 1200x900, max height 1048 (fits the tile) |
| `fixed-tall` | 1200x1048, `min == max`; frame exceeds the work area after decorations |
| `min` | min 1000x800, max 4000x4000, initial 1400x900 |
| `two-fixed` | one process creates two fixed 1200x900 windows |
| `late-class` | maps with no `WM_CLASS`, sets it 1.5 s later |
| `late-class-fixed` | no `WM_CLASS` plus fixed 1200x900; class arrives at 3.5 s |
| `late-title-float` | title becomes `JavaEmbeddedFrame` at 1.5 s (built-in float rule) |
| `late-dialog-type` | `_NET_WM_WINDOW_TYPE_DIALOG` at 1.5 s |
| `late-fixed` | becomes fixed 1200x900 at 1.5 s |
| `maximized-at-map` | `_NET_WM_STATE_MAXIMIZED_{VERT,HORZ}` before map |
| `fullscreen-at-map` / `fullscreen-toggle` | fullscreen at map; the toggle mode leaves fullscreen at 2.5 s |
| `tile-via-unminimize` | iconifies at 1.2 s and restores at 2.6 s |
| `fixed-toggle` | fixed 1200x900 plus the minimize/unminimize cycle |
| `late-resize` | resizes to 1600x1000 at 1.5 s |

Combine modes to build layouts, e.g. `normal min` or `normal fixed`.
Each process prints `XID 0x...` on stdout.

Use `normal fixed` to check that the fixed-size client sits inside its tile.
Use `late-class` to check that the new class makes the window eligible for
tiling, and `late-title-float` or `late-dialog-type` to check that the new
metadata makes the window release its tile.
