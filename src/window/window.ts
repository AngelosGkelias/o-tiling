import * as lib from '../utils/lib.js';
import * as log from '../utils/log.js';
import * as once_cell from '../utils/once_cell.js';
import * as Rect from '../utils/rectangle.js';
import * as Tags from '../utils/tags.js';
import * as utils from '../utils/utils.js';
import type { Entity } from '../core/ecs.js';
import type { Ext } from '../extension.js';
import type { Rectangle } from '../utils/rectangle.js';
import * as scheduler from '../system/scheduler.js';
import * as focus from './focus.js';
import { Tint } from './tint.js';

import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const { OnceCell } = once_cell;

export var window_tracker = Shell.WindowTracker.get_default();

const WM_TITLE_BLACKLIST: Array<string> = [
    'Firefox',
    'Nightly', // Firefox Nightly
    'Tor Browser',
];

const BROWSER_CLASSES: Array<string> = ['firefox', 'chrome', 'chromium', 'brave', 'opera', 'vivaldi'];
const FOCUS_POSITIONS: Array<focus.FocusPosition> = Object.values(focus.FocusPosition);

/** Max settle retries while waiting for Mutter to reflect the tiled rect. */
const BORDER_SETTLE_MAX_TRIES = 8;

const POPUP_MAX_WIDTH = 800;
const POPUP_MAX_HEIGHT = 700;
const POPUP_MAX_WIDTH_RATIO = 0.5;
const POPUP_MAX_HEIGHT_RATIO = 0.7;

enum RESTACK_STATE {
    RAISED,
    WORKSPACE_CHANGED,
    NORMAL,
}

enum RESTACK_SPEED {
    RAISED = 50,
    WORKSPACE_CHANGED = 100,
    NORMAL = 150,
}

interface X11Info {
    normal_hints: once_cell.OnceCell<lib.SizeHint | null>;
    wm_role_: once_cell.OnceCell<string | null>;
    xid_: once_cell.OnceCell<string | null>;
}

/** Cleanup global main loop sources in window module */
export function cleanup_main_loop_sources() {
    // Per-window show timers are owned and cancelled by ShellWindow.hide_border() / destroy().
}

// True if Clutter key-focus is on the top panel, Quick Settings, Dash-to-Dock, or system indicators instead of a window.
function is_panel_actor(focused_actor: Clutter.Actor | null): boolean {
    if (!focused_actor) return false;

    const panel = (Main as any).panel;
    // Fast path: check if it's inside Main.panel directly
    if (panel?.contains?.(focused_actor)) return true;

    const stage = (global as any).stage;
    const window_group = (global as any).window_group;

    // Walk up the Clutter actor tree up to 20 levels.
    let actor: Clutter.Actor | null = focused_actor;
    for (let depth = 0; depth < 20 && actor !== null; depth++) {
        if (actor === stage || actor === window_group) return false;
        // A window actor always exposes get_meta_window — bail out immediately (also stops MetaSurfaceActor children on step 1).
        if (typeof (actor as any).get_meta_window === 'function') return false;

        if (
            actor === panel ||
            actor === panel?.statusArea?.activities ||
            (actor as any) === panel?._centerBox ||
            (actor as any) === panel?._leftBox ||
            (actor as any) === panel?._rightBox
        ) {
            return true;
        }

        const style_class: string = (actor as any).style_class ?? '';
        const name: string = (actor as any).name ?? '';

        if (
            (style_class.length > 0 && (
                // ── Top panel buttons / corners (GNOME 48–50) ─────────────────────────
                style_class.includes('panel-button') ||
                style_class.includes('panel-corner') ||
                style_class.includes('panel-status-button') ||
                style_class.includes('activities') ||

                // ── System status / indicator area ─────────────────────────────────────
                style_class.includes('panel-status-indicators-box') ||
                style_class.includes('aggregate-menu') ||
                style_class.includes('system-status-area') ||
                style_class.includes('quick-settings') ||
                style_class.includes('quick-settings-system-item') ||
                style_class.includes('clock-display') ||

                // ── Dock / Dash-to-Dock / Ubuntu dock ─────────────────────────────────
                style_class.includes('dash-item') ||
                style_class.includes('dash-container') ||
                style_class.includes('dashtodock')
            )) ||
            (name.length > 0 && (
                name === 'quickSettings' ||
                name === 'quickSettingsBox' ||
                name === 'dateMenu' ||
                name === 'dashtodockContainer' ||
                name === 'dash'
            ))
        ) {
            return true;
        }
        actor = actor.get_parent();
    }
    return false;
}

export function clutter_focus_is_shell_panel(): boolean {
    const stage = (global as any).stage;
    if (!stage) return false;

    // Check if the keyboard focus is on a shell element
    const key_actor: Clutter.Actor | null = stage.get_key_focus();
    if (is_panel_actor(key_actor)) return true;

    // Check if the pointer is hovering over a shell element
    const pointer = (global as any).get_pointer();
    if (!pointer) return false;

    const [x, y] = pointer;
    const pointer_actor = stage.get_actor_at_pos(1 /* Clutter.PickMode.REACTIVE */, x, y);
    if (is_panel_actor(pointer_actor)) return true;

    return false;
}

export class ShellWindow {
    entity: Entity;
    meta: Meta.Window;
    ext: Ext;
    stack: number | null = null;
    known_workspace: number;
    grab: boolean = false;
    activate_after_move: boolean = false;
    ignore_detach: boolean = false;
    was_attached_to?: [Entity, boolean | number];
    destroying: boolean = false;

    // Awaiting reassignment after a display update
    reassignment: boolean = false;

    // True if this window is currently smart-gapped
    smart_gapped: boolean = false;

    border: null | St.Bin = new St.Bin({
        style_class: 'o-tiling-active-hint o-tiling-border-normal',
        reactive: false,
    });

    tint: null | Tint = new Tint();

    private _restack_id: number | null = null;

    /** GLib source ID for the post-tile border-settle delay; suppresses show_border() until Mutter commits the new frame rect. */
    private _border_settle_id: number | null = null;

    /** True while a new window awaits its first auto-tile; suppresses the active hint at the pre-tile frame rect. */
    private _border_pending_initial_tile: boolean = false;

    /** Pre-tile frame rect; the settle waits for it to change before showing the hint. */
    private _border_settle_pre_rect: { x: number; y: number; width: number; height: number } | null = null;

    /** Settle retries spent waiting for the tiled frame rect. */
    private _border_settle_tries: number = 0;

    /** GLib source ID coalescing bursts of size/position changes so the border tracks settled Wayland geometry. */
    private _border_layout_debounce_id: number | null = null;

    /** Per-window post-show refresh timeout ID (replaces shared global timer). */
    private _border_show_id: number | null = null;

    private _last_border_style: string | null = null;
    private _last_border_rect: [number, number, number, number] | null = null;
    private _border_maximized: boolean = false;
    private _is_browser_cache: boolean | null = null;
    private _last_shall_float: boolean | null = null;
    private _last_title_was_steam: boolean = false;

    prev_rect: null | Rectangle = null;

    window_app: any;

    private was_hidden: boolean = false;

    private extra: X11Info = {
        normal_hints: new OnceCell(),
        wm_role_: new OnceCell(),
        xid_: new OnceCell(),
    };

    private border_size = 0;

    constructor(entity: Entity, window: Meta.Window, window_app: any, ext: Ext) {
        this.window_app = window_app;

        this.entity = entity;
        this.meta = window;
        this.ext = ext;

        this.known_workspace = this.workspace_id();

        // Float fullscreen windows by default, such as Kodi.
        if (this.meta.is_fullscreen()) {
            ext.add_tag(entity, Tags.Floating);
        }

        if (this.may_decorate()) {
            if (!this.is_client_decorated()) {
                if (ext.settings.show_title()) {
                    this.decoration_show(ext);
                } else {
                    this.decoration_hide(ext);
                }
            }
        }

        if (this.border && this.tint) this.border.add_child(this.tint.actor);

        this.bind_window_events();
        this.bind_hint_events();

        this.hide_border();
    }

    activate(move_mouse: boolean = true): void {
        activate(this.ext, move_mouse, this.meta);
    }

    actor_exists(): boolean {
        return !this.destroying && (this.meta.get_compositor_private() as any) !== null;
    }

    private bind_window_events() {
        this.ext.window_signals
            .get_or(this.entity, () => [])
            .push(
                this.meta.connect('size-changed', () => {
                    this.window_changed();
                }),
                this.meta.connect('position-changed', () => {
                    this.window_changed();
                }),
                this.meta.connect('workspace-changed', () => {
                    this.workspace_changed();
                }),
                this.meta.connect('notify::wm-class', () => {
                    this._is_browser_cache = null;
                    this._last_shall_float = null;
                    this.ext.on_window_tilability_changed(this);
                }),
                this.meta.connect('notify::title', () => {
                    if (!this.ext.auto_tiler) return;
                    const wm_class = this.meta.get_wm_class() ?? '';
                    const title = this.meta.get_title() ?? '';
                    const is_steam = title === 'Steam';
                    const shall_float = wm_class.length > 0 && this.ext.conf.window_shall_float(wm_class, title);
                    if (
                        this._last_shall_float !== null &&
                        shall_float === this._last_shall_float &&
                        !is_steam &&
                        !this._last_title_was_steam
                    ) {
                        return;
                    }
                    this._last_shall_float = shall_float;
                    this._last_title_was_steam = is_steam;
                    this.ext.on_window_tilability_changed(this);
                }),
                this.meta.connect('notify::window-type', () => {
                    this.ext.on_window_tilability_changed(this);
                }),
                this.meta.connect('raised', () => {
                    this.window_raised();
                }),
            );
    }

    private bind_hint_events() {
        if (!this.border) return;

        this.border.connect('style-changed', () => {
            this.on_style_changed();
        });
    }

    async cmdline(): Promise<string | null> {
        let pid = this.meta.get_pid(),
            out = null;
        if (-1 === pid) return out;

        const path = '/proc/' + pid + '/cmdline';
        const result = await utils.read_to_string(path);
        if (result.kind === 1) {
            out = result.value.trim();
        } else {
            log.debug(`failed to fetch cmdline: ${(result as any).value.format ? (result as any).value.format() : result.value}`);
        }

        return out;
    }

    private decoration(_ext: Ext, callback: (xid: string) => void): void {
        if (this.may_decorate()) {
            const xid = this.xid();
            if (xid) callback(xid);
        }
    }

    decoration_hide(ext: Ext): void {
        if (this.ignore_decoration()) return;
        this.was_hidden = true;
    }

    decoration_show(ext: Ext): void {
        if (!this.was_hidden) return;
    }

    icon(_ext: Ext, size: number): any {
        let icon = this.window_app.create_icon_texture(size);

        if (!icon) {
            icon = new St.Icon({
                icon_name: 'applications-other',
                icon_style: St.IconStyle.SYMBOLIC,
                icon_size: size,
            } as any);
        }

        return icon;
    }

    ignore_decoration(): boolean {
        const name = this.meta.get_wm_class();
        if (name === null) return true;
        return WM_TITLE_BLACKLIST.findIndex((n) => name.startsWith(n)) !== -1;
    }

    is_client_decorated(): boolean {
        // Undecorated normal windows are CSD on Wayland.
        if (!this.meta.decorated && this.meta.window_type === Meta.WindowType.NORMAL) {
            return true;
        }

        return false;
    }

    is_maximized(): boolean {
        return lib.is_maximized(this.meta);
    }



    is_snap_edge(): boolean {
        return this.meta.maximized_vertically && !this.meta.maximized_horizontally;
    }

    is_eligible_for_tiling(ext: Ext): boolean {
        // Never tile desktop surfaces
        if (lib.is_desktop_window(this.meta)) return false;

        let wm_class = this.meta.get_wm_class();

        if (wm_class !== null && wm_class.trim().length === 0) {
            wm_class = this.name(ext);
        }

        if (wm_class === null || wm_class.trim().length === 0) {
            return false;
        }

        const role = this.meta.get_role();

        if (role === 'quake') return false;

        if (this.meta.get_title() === 'Steam') {
            const rect = this.rect();

            const is_dialog = rect.width < 400 && rect.height < 200;
            const is_first_login = rect.width === 432 && rect.height === 438;

            if (is_dialog || is_first_login) return false;
        }

        if (wm_class !== null && ext.conf.window_shall_float(wm_class, this.title())) {
            return ext.contains_tag(this.entity, Tags.ForceTile);
        }

        if (this.meta.window_type !== Meta.WindowType.NORMAL || this.is_transient()) {
            return false;
        }

        if (this.is_small_non_resizable(ext)) {
            return ext.contains_tag(this.entity, Tags.ForceTile);
        }

        return true;
    }

    is_small_non_resizable(ext: Ext): boolean {
        if (this.is_maximized() || this.meta.is_fullscreen()) return false;

        const monitor = this.meta.get_monitor();
        if (monitor < 0) return false;
        const work_area = ext.monitor_work_area(monitor);
        if (work_area.width <= 0 || work_area.height <= 0) return false;

        let width = 0;
        let height = 0;
        if (typeof this.meta.get_max_size === 'function') {
            const [limited, max_w, max_h] = this.meta.get_max_size();
            if (limited && max_w > 0 && max_h > 0 && max_w <= work_area.width && max_h <= work_area.height) {
                const max_frame = this.meta.client_rect_to_frame_rect(new Mtk.Rectangle({
                    x: 0, y: 0, width: max_w, height: max_h,
                }));
                width = max_frame.width;
                height = max_frame.height;
            }
        }

        if (width === 0 || height === 0) {
            if (this.meta.resizeable) return false;
            const frame = this.rect();
            width = frame.width;
            height = frame.height;
        }

        if (width <= 0 || height <= 0) return false;

        return (
            width <= Math.min(POPUP_MAX_WIDTH, work_area.width * POPUP_MAX_WIDTH_RATIO) &&
            height <= Math.min(POPUP_MAX_HEIGHT, work_area.height * POPUP_MAX_HEIGHT_RATIO)
        );
    }

    is_tilable(ext: Ext): boolean {
        return !ext.contains_tag(this.entity, Tags.Floating) && this.is_eligible_for_tiling(ext);
    }

    is_transient(): boolean {
        return this.meta.get_transient_for() !== null;
    }

    may_decorate(): boolean {
        return false;
    }

    move(ext: Ext, rect: Rectangle, on_complete?: () => void, tiled = false) {
        if (!this.same_workspace() && this.is_maximized()) {
            return;
        }

        this.hide_border();

        const target = rect.clone();
        const meta = this.meta;
        const max_width = ext.settings.max_window_width();
        if (max_width > 0 && target.width > max_width) {
            target.x += (target.width - max_width) / 2;
            target.width = max_width;
        }

        if (tiled && typeof meta.get_max_size === 'function') {
            const [limited, width, height] = meta.get_max_size();
            if (limited) {
                const client = meta.frame_rect_to_client_rect(new Mtk.Rectangle({
                    x: 0, y: 0, width: target.width, height: target.height,
                }));
                if (client.width > width || client.height > height) {
                    const frame = meta.client_rect_to_frame_rect(new Mtk.Rectangle({
                        x: 0, y: 0, width: Math.min(client.width, width), height: Math.min(client.height, height),
                    }));
                    target.x += Math.round((target.width - frame.width) / 2);
                    target.y += Math.round((target.height - frame.height) / 2);
                    target.width = frame.width;
                    target.height = frame.height;
                }
            }
        }
        const actor = meta.get_compositor_private() as any;

        if (actor) {
            if (this.is_maximized()) {
                lib.unmaximize(this.meta);
            }
            ext.movements.insert(this.entity, { rect: target, tile: tiled ? rect.clone() : undefined });

            ext.register({ tag: 2, window: this, kind: { tag: 1 } });
            if (on_complete) ext.register_fn(on_complete);
            if (meta.appears_focused) {
                ext.show_border_on_focused();
            }
        }
    }

    name(ext: Ext): string {
        return ext.names.get_or(this.entity, () => 'unknown');
    }

    private on_style_changed() {
        if (!this.border) return;
        if (!this.border.get_stage()) return;
        this.border_size = this.border.get_theme_node().get_border_width(St.Side.TOP);
    }

    rect(): Rectangle {
        return Rect.Rectangle.from_meta(this.meta.get_frame_rect());
    }

    size_hint(): lib.SizeHint | null {
        return this.extra.normal_hints.get_or_init(() => null);
    }

    swap(ext: Ext, other: ShellWindow): void {
        const ar = this.rect().clone();
        const br = other.rect().clone();

        other.move(ext, ar);
        this.move(ext, br, () => place_pointer_on(this.ext, this.meta));
    }

    title(): string {
        const title = this.meta.get_title();
        return title ? title : this.name(this.ext);
    }

    wm_role(): string | null {
        return this.extra.wm_role_.get_or_init(() => {
            return this.meta.get_role() || null;
        });
    }

    workspace_id(): number {
        const workspace = this.meta.get_workspace();
        if (workspace) {
            return workspace.index();
        } else {
            this.meta.change_workspace_by_index(0, false);
            return 0;
        }
    }

    xid(): string | null {
        return this.extra.xid_.get_or_init(() => {
            if (this.meta.get_client_type() === Meta.WindowClientType.WAYLAND) return null;
            const desc = this.meta.get_description();
            if (!desc) return null;
            const match = desc.match(/0x[a-f0-9]+/i);
            return match ? match[0] : null;
        });
    }

    show_border() {
        if (!this.border) return;

        // Bail while the settle timer is active; mark_border_settling() will re-show once geometry is final.
        if (this._border_settle_id !== null) return;

        // A freshly spawned auto-tiled window isn't placed yet — wait for the first tile pass.
        if (this._border_pending_initial_tile) return;

        const border = this.border;
        if (!this.ext.settings.active_hint()) {
            this.hide_border();
            return;
        }

        const overlay_all_active =
            this.ext.settings.active_hint_overlay_enabled() &&
            this.ext.settings.active_hint_overlay_all_windows();

        const permitted = () =>
            this.actor_exists() &&
            this.ext.settings.active_hint() &&
            (overlay_all_active || (this.ext.focus_window() === this && this.meta.appears_focused)) &&
            !this.meta.is_fullscreen() &&
            (!this.is_maximized() || this.is_snap_edge()) &&
            !this.meta.minimized &&
            !this.smart_gapped;

        if (permitted()) {
            this.update_border_style();
            this.update_border_layout();
            this.restack();
            border.show();

            if (this._border_show_id !== null) GLib.source_remove(this._border_show_id);
            this._border_show_id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
                this._border_show_id = null;
                if (this.border !== border) return GLib.SOURCE_REMOVE;
                if (permitted()) {
                    this.update_border_layout();
                    border.show();
                } else {
                    border.hide();
                }
                return GLib.SOURCE_REMOVE;
            });
        } else {
            this.hide_border();
        }
    }

    /** Suppress the active hint until this window's initial auto-tile pass starts. */
    suppress_border_until_initial_tile() {
        this._border_pending_initial_tile = true;
    }

    /** Hides the border and defers show_border() until Mutter commits the post-tile frame rect. */
    mark_border_settling() {
        // The initial tile pass is underway — the settle re-shows the hint at the final geometry.
        this._border_pending_initial_tile = false;

        this.hide_border();

        // Capture the pre-tile rect so the settle can tell when the window has actually moved.
        const rect = this.meta.get_frame_rect();
        this._border_settle_pre_rect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        this.arm_border_settle();
    }

    /**
     * (Re)arms the post-tile settle that holds show_border() until Mutter reflects
     * the tiled frame rect. Restarting on geometry changes keeps a slow resize
     * round-trip from exposing the pre-tile position.
     */
    private arm_border_settle() {
        if (this._border_settle_id !== null) {
            GLib.source_remove(this._border_settle_id);
            this._border_settle_id = null;
        }

        this._border_settle_tries = 0;

        this._border_settle_id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
            const pre = this._border_settle_pre_rect;
            if (pre !== null) {
                const now = this.meta.get_frame_rect();
                const unchanged =
                    now.x === pre.x && now.y === pre.y &&
                    now.width === pre.width && now.height === pre.height;

                if (unchanged && ++this._border_settle_tries < BORDER_SETTLE_MAX_TRIES) {
                    // Mutter hasn't reflected the tile yet — keep the hint hidden.
                    return GLib.SOURCE_CONTINUE;
                }
            }

            this._border_settle_id = null;
            // Show only if the border/actor still exist and this window is still focused.
            if (this.border && this.actor_exists() && this.ext.focus_window() === this &&
                !this.meta.is_fullscreen() &&
                (!this.is_maximized() || this.is_snap_edge()) &&
                !this.smart_gapped) {
                this.show_border();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    same_workspace() {
        const workspace = this.meta.get_workspace();
        if (workspace) {
            const workspace_id = workspace.index();
            return workspace_id === (global as any).workspace_manager.get_active_workspace_index();
        }
        return false;
    }

    same_monitor() {
        return this.meta.get_monitor() === lib.active_monitor_index();
    }


    /** Sorts the window/always-top group with each window border based on the update state (NORMAL, RAISED, WORKSPACE_CHANGED). */
    restack(_updateState: RESTACK_STATE = RESTACK_STATE.NORMAL, immediate: boolean = false) {
        if (
            this.meta.is_fullscreen() ||
            (this.is_maximized() && !this.is_snap_edge()) ||
            this.meta.minimized
        ) {
            this.hide_border();
            return;
        }

        if (!this.ext.settings.active_hint() || !this.border) return;

        let id: number;
        const action = () => {
            if (typeof id !== 'undefined' && this._restack_id === id) {
                this._restack_id = null;
            }

            if (!this.border || !this.actor_exists()) return GLib.SOURCE_REMOVE;

            const border = this.border;
            const actor = (this.meta.get_compositor_private() as any);
            if (!actor) return GLib.SOURCE_REMOVE;

            const parent = actor.get_parent();
            if (!parent) return GLib.SOURCE_REMOVE;

            this.update_border_layout();
            this.stack_border_above_window(actor, parent, border);

            return GLib.SOURCE_REMOVE;
        };

        const old_id = this._restack_id;
        this._restack_id = null;
        if (old_id !== null) lib.later_remove(old_id);
        if (immediate) {
            action();
        } else {
            id = lib.later_add(Meta.LaterType.BEFORE_REDRAW, action);
            this._restack_id = id;
        }
    }

    /** Places the border above its window, below always-on-top windows and managed popups. */
    stack_border_above_window(actor: any, parent: any, border: any) {
        const current_parent = border.get_parent();
        if (current_parent !== parent) {
            if (current_parent) {
                current_parent.remove_child(border);
            }
            parent.add_child(border);
        }

        let first_above: any = null;
        let candidates: Set<any> | null = null;

        const window_actors = (global as any).get_window_actors();
        for (let i = 0; i < window_actors.length; i++) {
            const win_actor = window_actors[i];
            if (win_actor.get_parent() !== parent) continue;
            const meta = win_actor.get_meta_window();
            if (!meta) continue;

            if (first_above === null && win_actor !== actor && meta.is_above()) {
                first_above = win_actor;
            }

            const wtype = meta.get_window_type();
            if (
                wtype === Meta.WindowType.DROPDOWN_MENU ||
                wtype === Meta.WindowType.POPUP_MENU ||
                wtype === Meta.WindowType.COMBO ||
                wtype === Meta.WindowType.TOOLTIP
            ) {
                if (candidates === null) candidates = new Set();
                candidates.add(win_actor);
            }
        }

        for (const window of this.ext.windows.values()) {
            const trans_parent = window.meta.get_transient_for();
            if (trans_parent !== this.meta) continue;
            const window_actor = window.meta.get_compositor_private() as any;
            if (window_actor && window_actor.get_parent() === parent) {
                if (candidates === null) candidates = new Set();
                candidates.add(window_actor);
            }
        }

        if (candidates !== null && candidates.size > 0) {
            let lowest: any = null;
            if (candidates.size === 1) {
                lowest = candidates.values().next().value;
            } else {
                const siblings: Array<any> = parent.get_children();
                for (let i = 0; i < siblings.length; i++) {
                    if (candidates.has(siblings[i])) {
                        lowest = siblings[i];
                        break;
                    }
                }
            }
            if (lowest !== null) {
                if (border.get_next_sibling() !== lowest) {
                    parent.set_child_below_sibling(border, lowest);
                }
                return;
            }
        }

        if (first_above !== null) {
            if (border.get_next_sibling() !== first_above) {
                parent.set_child_below_sibling(border, first_above);
            }
            return;
        }

        if (border.get_previous_sibling() !== actor) {
            parent.set_child_above_sibling(border, actor);
        }
    }

    hide_border() {
        // Do NOT cancel the settle timer here: focus bookkeeping runs hide_border()
        // on every window, which would disarm the settle and let a follow-up
        // show_border() flash the hint at the pre-tile rect.
        if (this._border_show_id !== null) {
            GLib.source_remove(this._border_show_id);
            this._border_show_id = null;
        }
        const b = this.border;
        if (b && b.visible) b.hide();
    }

    update_border_layout() {
        const border = this.border;
        if (!border) return;

        const is_max = this.is_maximized() || this.is_snap_edge();
        if (is_max !== this._border_maximized) {
            this._border_maximized = is_max;
            if (is_max) {
                border.add_style_class_name('o-tiling-border-maximize');
            } else {
                border.remove_style_class_name('o-tiling-border-maximize');
            }
        }

        const borderSize = is_max ? 0 : this.border_size;
        const rect = this.meta.get_frame_rect();
        let x = rect.x - borderSize;
        let y = rect.y - borderSize;
        let width = rect.width + 2 * borderSize;
        let height = rect.height + 2 * borderSize;

        const stack_number = this.stack;
        if (stack_number !== null) {
            const stack = this.ext.auto_tiler?.forest.stacks.get(stack_number);
            if (!stack) return;
            const stack_tab_height = borderSize === 0 || this.grab ? 0 : stack.tabs_height;
            y -= stack_tab_height;
            height += stack_tab_height;
        }

        if (this.meta.get_workspace() === null) return;

        const prev = this._last_border_rect;
        if (prev && prev[0] === x && prev[1] === y && prev[2] === width && prev[3] === height) {
            return;
        }
        this._last_border_rect = [x, y, width, height];
        border.set_position(x, y);
        border.set_size(width, height);
    }

    update_border_style() {
        if (!this.border) return;

        const { settings } = this.ext;
        const color_value = settings.hint_color_rgba();
        const radius_value = settings.active_hint_border_radius();
        const width_value = settings.active_hint_border_width();

        // The tint overlay is only active when explicitly enabled.
        const overlay_enabled = settings.active_hint_overlay_enabled();
        const overlay_opacity = overlay_enabled ? settings.active_hint_overlay_opacity() / 100 : 0;

        // true (default) = tint focused only; false = tint all tiled windows.
        const only_active = settings.active_hint_overlay_only_active();

        const is_focused = this.meta.appears_focused;
        const overlay_color_val = settings.active_hint_overlay_color_rgba();
        // 'auto' means fall back to the GNOME accent / border color.
        const overlay_base = overlay_color_val === 'auto' ? color_value : overlay_color_val;

        const is_maximized_os = this.is_maximized() || this.is_snap_edge();
        let current_radius = is_maximized_os ? 0 : radius_value;

        if (!is_maximized_os && this.is_browser()) {
            current_radius = Math.min(current_radius, 12);
        }

        // show_tint: overlay enabled + not maximized + (focused-only mode requires focus)
        const show_tint = overlay_opacity > 0 && !is_maximized_os &&
            (only_active ? is_focused : true);

        const total_radius = is_focused ? current_radius + width_value : current_radius;
        this.border_size = is_focused ? width_value : 0;

        const border_style = is_focused
            ? `border-color: ${color_value}; border-radius: ${total_radius}px; border-width: ${width_value}px; outline: none; background-color: transparent; background-clip: padding-box; box-shadow: none;`
            : `border-color: transparent; border-radius: ${total_radius}px; border-width: 0px; outline: none; background-color: transparent; background-clip: padding-box; box-shadow: none;`;

        if (border_style !== this._last_border_style) {
            this._last_border_style = border_style;
            this.border.set_style(border_style);
        }

        if (this.tint) {
            if (show_tint) {
                const tint_style = `background-color: ${utils.set_alpha(overlay_base, overlay_opacity)}; border-radius: ${total_radius}px;`;
                this.tint.update(tint_style);
            } else {
                this.tint.hide();
            }
        }
    }

    private window_changed() {
        const focused = this.meta.appears_focused;
        const border_visible = this.border?.visible ?? false;
        if (!focused && !border_visible && this._border_settle_id === null) return;
        if (clutter_focus_is_shell_panel()) return; // skip if focus is on a shell panel/dock
        // Restart the pending settle on geometry change so the hint appears at the final rect.
        if (this._border_settle_id !== null) {
            this.arm_border_settle();
        }
        if (focused || border_visible) {
            this.schedule_border_layout_update();
        }
        if (!focused) return; // skip border pipeline if not focused
        this.ext.show_border_on_focused();
    }

    /** Debounced entry point for border geometry updates triggered by raw Meta size/position signals. */
    private schedule_border_layout_update() {
        if (this._border_layout_debounce_id !== null) {
            GLib.source_remove(this._border_layout_debounce_id);
        }

        this._border_layout_debounce_id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            this._border_layout_debounce_id = null;
            if (this.border && this.actor_exists()) this.update_border_layout();
            return GLib.SOURCE_REMOVE;
        });
    }

    private window_raised() {
        if (!this.meta.appears_focused) return;     // skip spurious raises after focus loss
        if (log.log_level() > log.LOG_LEVELS.INFO) {
            log.debug(`window_raised: ${this.meta.get_wm_class()}`);
        }
        if (clutter_focus_is_shell_panel()) return; // skip if Clutter focus is on panel/dock
        if (this.ext._bordered_entity === this.entity && this.border?.visible) {
            this.restack(RESTACK_STATE.RAISED);
            return;
        }
        this.ext.show_border_on_focused();
    }

    private workspace_changed() {
        if (this.border?.visible) {
            this.restack(RESTACK_STATE.WORKSPACE_CHANGED);
        }
    }


    private is_browser(): boolean {
        if (this._is_browser_cache !== null) return this._is_browser_cache;
        const wm_class = this.meta.get_wm_class();
        if (!wm_class) return false;
        const lower = wm_class.toLowerCase();
        this._is_browser_cache = BROWSER_CLASSES.some((b) => lower.includes(b));
        return this._is_browser_cache;
    }

    destroy() {
        this.destroying = true;
        if (this._restack_id !== null) {
            lib.later_remove(this._restack_id);
            this._restack_id = null;
        }
        if (this._border_settle_id !== null) {
            GLib.source_remove(this._border_settle_id);
            this._border_settle_id = null;
        }
        if (this._border_layout_debounce_id !== null) {
            GLib.source_remove(this._border_layout_debounce_id);
            this._border_layout_debounce_id = null;
        }
        if (this._border_show_id !== null) {
            GLib.source_remove(this._border_show_id);
            this._border_show_id = null;
        }
        if (this.border) {
            this.border.destroy(); // also destroys this.tint.actor, which is its child
            this.border = null;
            this.tint = null;
        }
    }
}

/// Activates a window, and moves the mouse point.
export function activate(ext: Ext, move_mouse: boolean, win: Meta.Window) {
    try {
        if (!(win.get_compositor_private() as any)) return;

        if (ext.get_window(win)?.destroying) return;

        if (win.is_override_redirect()) return;

        const workspace = win.get_workspace();
        if (!workspace) return;

        scheduler.setForeground(win);

        win.unminimize();

        if (!(ext as any)._batch_moving) {
            const active_index = (global as any).workspace_manager.get_active_workspace_index();
            if (workspace.index() !== active_index) {
                log.debug(
                    `activate: skipping activate_with_focus for ${win.get_wm_class()} — ` +
                    `its workspace ${workspace.index()} != active ${active_index}`,
                );
            } else {
                workspace.activate_with_focus(win, Clutter.get_current_event_time());
            }
        }
        win.raise();

        if (
            move_mouse &&
            (Main as any).modalCount === 0 &&
            !(Main as any).layoutManager?.modalDialogGroup?.get_n_children?.() &&
            ext.settings.mouse_cursor_follows_active_window()
        ) {
            const cursor = lib.cursor_rect();
            if (!cursor.intersects(win.get_frame_rect()) && pointer_in_work_area(cursor)) {
                place_pointer_on(ext, win);
            }
        }
    } catch (error) {
        log.error(`failed to activate window: ${error}`);
    }
}

function pointer_in_work_area(cursor: Rectangle): boolean {
    const indice = lib.active_monitor_index();
    const mon = (global as any).workspace_manager.get_active_workspace().get_work_area_for_monitor(indice);

    return mon ? cursor.intersects(mon) : false;
}

function place_pointer_on(ext: Ext, win: Meta.Window) {
    const rect = win.get_frame_rect();
    let x = rect.x;
    let y = rect.y;

    const pointer_position_ = FOCUS_POSITIONS[ext.settings.mouse_cursor_focus_location()];

    switch (pointer_position_) {
        case focus.FocusPosition.TopLeft:
            x += 8;
            y += 8;
            break;
        case focus.FocusPosition.BottomLeft:
            x += 8;
            y += rect.height - 16;
            break;
        case focus.FocusPosition.TopRight:
            x += rect.width - 16;
            y += 8;
            break;
        case focus.FocusPosition.BottomRight:
            x += rect.width - 16;
            y += rect.height - 16;
            break;
        case focus.FocusPosition.Center:
            x += rect.width / 2 + 8;
            y += rect.height / 2 + 8;
            break;
        default:
            x += 8;
            y += 8;
    }

    (global as any).stage.get_context().get_backend().get_default_seat().warp_pointer(x, y);
}
