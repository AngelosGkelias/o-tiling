import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import { get_current_path } from '../utils/paths.js';
import * as utils from '../utils/utils.js';

const DARK = ['dark', 'adapta', 'plata', 'dracula'];

const ACCENT_COLOR_MAP: Record<string, string> = {
    'blue': 'rgba(53, 132, 228, 1)',
    'teal': 'rgba(33, 144, 175, 1)',
    'green': 'rgba(58, 148, 74, 1)',
    'yellow': 'rgba(200, 136, 0, 1)',
    'orange': 'rgba(237, 91, 0, 1)',
    'red': 'rgba(224, 27, 36, 1)',
    'pink': 'rgba(205, 64, 119, 1)',
    'purple': 'rgba(145, 65, 172, 1)',
    'slate': 'rgba(111, 119, 131, 1)',
};

// Use Gio.Settings directly as our Settings type
type Settings = Gio.Settings;

function settings_new_id(schema_id: string): Settings | null {
    const defaultSource = Gio.SettingsSchemaSource.get_default();
    if (defaultSource && defaultSource.lookup(schema_id, true)) {
        try {
            return new Gio.Settings({ schema_id });
        } catch (why) {
            if (schema_id !== 'org.gnome.shell.extensions.user-theme') {
                // (global as any).log(`failed to get settings for ${schema_id}: ${why}`);
            }
            return null;
        }
    }
    return null;
}

function settings_new_schema(schema: string): Settings {
    const GioSSS = Gio.SettingsSchemaSource;
    const schemaDir = Gio.File.new_for_path(get_current_path()).get_child('schemas');

    const defaultSource = GioSSS.get_default();

    const schemaSource = (schemaDir.query_exists(null) && defaultSource)
        ? GioSSS.new_from_directory(schemaDir.get_path()!, defaultSource, false)
        : defaultSource;

    if (!schemaSource) {
        throw new Error('Could not load GSettings schema source for o-tiling.');
    }

    const schemaObj = schemaSource.lookup(schema, true);

    if (!schemaObj) {
        throw new Error(
            'Schema ' + schema + ' could not be found for extension o-tiling. Please check your installation.',
        );
    }

    return new Gio.Settings({ settings_schema: schemaObj });
}

const ACTIVE_HINT = 'active-hint';
const ACTIVE_HINT_BORDER_RADIUS = 'active-hint-border-radius';
const ACTIVE_HINT_BORDER_WIDTH = 'active-hint-border-width';
const STACKING_WITH_MOUSE = 'stacking-with-mouse';
const COLUMN_SIZE = 'column-size';
const EDGE_TILING = 'edge-tiling';
const GAP_INNER = 'gap-inner';
const GAP_OUTER = 'gap-outer';
const ROW_SIZE = 'row-size';
const SHOW_TITLE = 'show-title';
const SMART_GAPS = 'smart-gaps';
const SNAP_TO_GRID = 'snap-to-grid';
const TILE_BY_DEFAULT = 'tile-by-default';
const NEW_WINDOW_PLACEMENT = 'new-window-placement';

const HINT_COLOR_RGBA = 'hint-color-rgba';
const DEFAULT_RGBA_COLOR = 'rgba(53, 132, 228, 1)'; // Aura Blue
const LOG_LEVEL = 'log-level';
const CLEARED_SYSTEM_BINDINGS = 'cleared-system-bindings';
const DISABLED_WORKSPACES = 'disabled-workspaces';
const SHOW_SKIPTASKBAR = 'show-skip-taskbar';
const MOUSE_CURSOR_FOLLOWS_ACTIVE_WINDOW = 'mouse-cursor-follows-active-window';
const MOUSE_CURSOR_FOCUS_LOCATION = 'mouse-cursor-focus-location';
const MAX_WINDOW_WIDTH = 'max-window-width';
const ACTIVE_HINT_OVERLAY_ENABLED = 'active-hint-overlay-enabled';
const ACTIVE_HINT_OVERLAY_OPACITY = 'active-hint-overlay-opacity';
const ACTIVE_HINT_OVERLAY_COLOR_RGBA = 'active-hint-overlay-color-rgba';

const ACTIVE_HINT_OVERLAY_ALL_WINDOWS = 'active-hint-overlay-all-windows';
const WORKSPACE_SWITCHER_STYLE = 'workspace-switcher-style';
const WORKSPACE_NUMBER_INDICATOR = 'workspace-number-indicator';
const WORKSPACE_INDICATOR_STYLE = 'workspace-indicator-style';
const WORKSPACE_INDICATOR_ACTIVE_STYLE = 'workspace-indicator-active-style';
const WORKSPACE_INDICATOR_POSITION = 'workspace-indicator-position';
const WORKSPACE_INDICATOR_SCROLL = 'workspace-indicator-scroll';
const WORKSPACE_NUMBER_SHORTCUTS = 'workspace-number-shortcuts';
const WORKSPACE_INDICATOR_SHOW_EMPTY = 'workspace-indicator-show-empty';
const WORKSPACE_INDICATOR_SHOW_OCCUPIED = 'workspace-indicator-show-occupied';
const WORKSPACE_INDICATOR_CUSTOM_LABELS = 'workspace-indicator-custom-labels';
const WORKSPACE_INDICATOR_BORDER_RADIUS = 'workspace-indicator-border-radius';
const SHOW_OVERVIEW_BUTTON_IN_INDICATOR = 'show-overview-button-in-indicator';
const HIDE_PANEL_ICON = 'hide-panel-icon';
const QUICK_SETTINGS_TOGGLE = 'quick-settings-toggle';
const WORKSPACE_ANIMATION_STYLE = 'workspace-animation-style';
const WINDOW_ANIMATION_STYLE = 'window-animation-style';
const WINDOW_ANIMATION_DURATION = 'window-animation-duration';

const THEME_CONSISTENCY_STYLE = 'theme-consistency-style';
const SKIP_OVERVIEW = 'skip-overview';
const SHOW_MINIMIZE_MAXIMIZE_BUTTONS = 'show-minimize-maximize-buttons';
const SHOW_CLOSE_BUTTON = 'show-close-button';
const PANEL_TRANSPARENCY = 'panel-transparency';
const PANEL_TRANSPARENCY_OPACITY = 'panel-transparency-opacity';
const PANEL_TOP_GAP = 'panel-top-gap';


export function reset_extension_settings(settings: Gio.Settings) {
    for (const key of settings.list_keys()) {
        // Resetting this would drop the data needed to give GNOME its shortcuts back.
        if (key === CLEARED_SYSTEM_BINDINGS) continue;
        settings.reset(key);
    }
}


export class ExtensionSettings {
    ext: Settings = settings_new_schema('org.gnome.shell.extensions.o-tiling');
    int: Settings | null = settings_new_id('org.gnome.desktop.interface');
    mutter: Settings | null = settings_new_id('org.gnome.mutter');
    shell: Settings | null = settings_new_id('org.gnome.shell.extensions.user-theme');
    wm: Settings | null = settings_new_id('org.gnome.desktop.wm.preferences');

    private _ext_cache: Map<string, any> = new Map();
    private _mutter_cache: Map<string, boolean> = new Map();
    private _has_accent_color: boolean = false;
    private _accent_color: string | null = null;
    private _hint_color_rgba: string | null = null;
    private _overlay_color_rgba: string | null = null;
    private _theme: string | null = null;
    private _signals: Array<[Settings, number]> = [];

    constructor() {
        const ext_id = this.ext.connect('changed', (_s: Settings, key: string) => {
            this._ext_cache.delete(key);
            if (key === HINT_COLOR_RGBA) this._hint_color_rgba = null;
            else if (key === ACTIVE_HINT_OVERLAY_COLOR_RGBA) this._overlay_color_rgba = null;
        });
        this._signals.push([this.ext, ext_id]);

        if (this.int) {
            this._has_accent_color = this.int.settings_schema?.has_key('accent-color') ?? false;
            if (this._has_accent_color) {
                const accent_id = this.int.connect('changed::accent-color', () => {
                    this._accent_color = null;
                    this._hint_color_rgba = null;
                });
                this._signals.push([this.int, accent_id]);
            }
            const gtk_id = this.int.connect('changed::gtk-theme', () => {
                this._theme = null;
            });
            this._signals.push([this.int, gtk_id]);
        }

        if (this.shell) {
            const shell_id = this.shell.connect('changed::name', () => {
                this._theme = null;
            });
            this._signals.push([this.shell, shell_id]);
        }

        if (this.mutter) {
            const mutter_id = this.mutter.connect('changed', (_s: Settings, key: string) => {
                this._mutter_cache.delete(key);
            });
            this._signals.push([this.mutter, mutter_id]);
        }
    }

    destroy() {
        for (const [obj, id] of this._signals) {
            obj.disconnect(id);
        }
        this._signals = [];
        this._ext_cache.clear();
        this._mutter_cache.clear();
        this._accent_color = null;
        this._hint_color_rgba = null;
        this._overlay_color_rgba = null;
        this._theme = null;
    }

    private get_bool(key: string): boolean {
        let val = this._ext_cache.get(key);
        if (val === undefined) {
            val = this.ext.get_boolean(key);
            this._ext_cache.set(key, val);
        }
        return val;
    }

    private get_uint(key: string): number {
        let val = this._ext_cache.get(key);
        if (val === undefined) {
            val = this.ext.get_uint(key);
            this._ext_cache.set(key, val);
        }
        return val;
    }

    private get_int(key: string): number {
        let val = this._ext_cache.get(key);
        if (val === undefined) {
            val = this.ext.get_int(key);
            this._ext_cache.set(key, val);
        }
        return val;
    }

    private get_str(key: string): string {
        let val = this._ext_cache.get(key);
        if (val === undefined) {
            val = this.ext.get_string(key);
            this._ext_cache.set(key, val);
        }
        return val;
    }

    private get_mutter_bool(key: string): boolean {
        if (!this.mutter) return false;
        let val = this._mutter_cache.get(key);
        if (val === undefined) {
            val = this.mutter.get_boolean(key);
            this._mutter_cache.set(key, val);
        }
        return val;
    }

    // Getters

    active_hint(): boolean {
        return this.get_bool(ACTIVE_HINT);
    }

    active_hint_border_radius(): number {
        return this.get_uint(ACTIVE_HINT_BORDER_RADIUS);
    }

    active_hint_border_width(): number {
        return this.get_uint(ACTIVE_HINT_BORDER_WIDTH);
    }

    stacking_with_mouse(): boolean {
        return this.get_bool(STACKING_WITH_MOUSE);
    }

    column_size(): number {
        return this.get_uint(COLUMN_SIZE);
    }

    dynamic_workspaces(): boolean {
        return this.get_mutter_bool('dynamic-workspaces');
    }


    gap_inner(): number {
        return this.get_uint(GAP_INNER);
    }

    gap_outer(): number {
        return this.get_uint(GAP_OUTER);
    }

    get_system_accent_color(): string {
        if (this._accent_color !== null) return this._accent_color;
        if (!this.int || !this._has_accent_color) {
            this._accent_color = DEFAULT_RGBA_COLOR;
            return DEFAULT_RGBA_COLOR;
        }

        try {
            const accent = this.int.get_string('accent-color');
            this._accent_color = ACCENT_COLOR_MAP[accent] ?? DEFAULT_RGBA_COLOR;
        } catch {
            this._accent_color = DEFAULT_RGBA_COLOR;
        }
        return this._accent_color;
    }

    hint_color_rgba() {
        if (this._hint_color_rgba !== null) return this._hint_color_rgba;

        const rgba = this.get_str(HINT_COLOR_RGBA);
        if (rgba === 'auto' || !utils.isValidColor(rgba)) {
            this._hint_color_rgba = this.get_system_accent_color();
        } else {
            this._hint_color_rgba = rgba;
        }

        return this._hint_color_rgba;
    }

    theme(): string {
        if (this._theme === null) {
            this._theme = this.shell
                ? this.shell.get_string('name')
                : this.int
                    ? this.int.get_string('gtk-theme')
                    : 'Adwaita';
        }
        return this._theme;
    }

    is_dark(): boolean {
        const theme = this.theme().toLowerCase();
        return DARK.some((dark) => theme.includes(dark));
    }

    is_high_contrast(): boolean {
        return this.theme().toLowerCase() === 'highcontrast';
    }

    row_size(): number {
        return this.get_uint(ROW_SIZE);
    }

    show_title(): boolean {
        return this.get_bool(SHOW_TITLE);
    }

    smart_gaps(): boolean {
        return this.get_bool(SMART_GAPS);
    }

    snap_to_grid(): boolean {
        return this.get_bool(SNAP_TO_GRID);
    }

    tile_by_default(): boolean {
        return this.get_bool(TILE_BY_DEFAULT);
    }

    new_window_placement(): string {
        return this.get_str(NEW_WINDOW_PLACEMENT);
    }



    workspaces_only_on_primary(): boolean {
        return this.get_mutter_bool('workspaces-only-on-primary');
    }

    focus_change_on_pointer_rest(): boolean {
        return this.get_mutter_bool('focus-change-on-pointer-rest');
    }


    log_level(): number {
        return this.get_uint(LOG_LEVEL);
    }

    /** Used by system/keybindings.ts to survive process death. */
    cleared_system_bindings_raw(): string {
        return this.get_str(CLEARED_SYSTEM_BINDINGS);
    }

    disabled_workspaces_raw(): string {
        return this.get_str(DISABLED_WORKSPACES);
    }

    show_skiptaskbar(): boolean {
        return this.get_bool(SHOW_SKIPTASKBAR);
    }

    mouse_cursor_follows_active_window(): boolean {
        return this.get_bool(MOUSE_CURSOR_FOLLOWS_ACTIVE_WINDOW);
    }

    mouse_cursor_focus_location(): number {
        return this.get_uint(MOUSE_CURSOR_FOCUS_LOCATION);
    }

    max_window_width(): number {
        return this.get_uint(MAX_WINDOW_WIDTH);
    }

    active_hint_overlay_enabled(): boolean {
        return this.get_bool(ACTIVE_HINT_OVERLAY_ENABLED);
    }

    active_hint_overlay_opacity(): number {
        return this.get_uint(ACTIVE_HINT_OVERLAY_OPACITY);
    }

    active_hint_overlay_color_rgba(): string {
        if (this._overlay_color_rgba !== null) return this._overlay_color_rgba;

        const rgba = this.get_str(ACTIVE_HINT_OVERLAY_COLOR_RGBA);
        this._overlay_color_rgba = rgba === 'auto' || !utils.isValidColor(rgba) ? 'auto' : rgba;
        return this._overlay_color_rgba;
    }

    /** True when the tint should apply only to the active (focused) window. */
    active_hint_overlay_only_active(): boolean {
        // The schema key `active-hint-overlay-all-windows` means "apply to ALL", so we invert it here for the cleaner "only active" semantic.
        return !this.get_bool(ACTIVE_HINT_OVERLAY_ALL_WINDOWS);
    }

    active_hint_overlay_all_windows(): boolean {
        return this.get_bool(ACTIVE_HINT_OVERLAY_ALL_WINDOWS);
    }

    workspace_switcher_style(): boolean {
        return this.get_bool(WORKSPACE_SWITCHER_STYLE);
    }

    workspace_number_indicator(): boolean {
        return this.get_bool(WORKSPACE_NUMBER_INDICATOR);
    }

    workspace_indicator_style(): string {
        return this.get_str(WORKSPACE_INDICATOR_STYLE);
    }

    workspace_indicator_active_style(): string {
        return this.get_str(WORKSPACE_INDICATOR_ACTIVE_STYLE);
    }

    workspace_indicator_position(): string {
        return this.get_str(WORKSPACE_INDICATOR_POSITION);
    }

    workspace_indicator_scroll(): boolean {
        return this.get_bool(WORKSPACE_INDICATOR_SCROLL);
    }

    workspace_number_shortcuts(): boolean {
        return this.get_bool(WORKSPACE_NUMBER_SHORTCUTS);
    }

    workspace_indicator_show_empty(): boolean {
        return this.get_bool(WORKSPACE_INDICATOR_SHOW_EMPTY);
    }

    workspace_indicator_show_occupied(): boolean {
        return this.get_bool(WORKSPACE_INDICATOR_SHOW_OCCUPIED);
    }

    workspace_indicator_custom_labels(): string {
        return this.get_str(WORKSPACE_INDICATOR_CUSTOM_LABELS);
    }

    workspace_indicator_border_radius(): number {
        return this.get_uint(WORKSPACE_INDICATOR_BORDER_RADIUS);
    }

    show_overview_button_in_indicator(): boolean {
        return this.get_bool(SHOW_OVERVIEW_BUTTON_IN_INDICATOR);
    }

    hide_panel_icon(): boolean {
        return this.get_bool(HIDE_PANEL_ICON);
    }

    quick_settings_toggle(): boolean {
        return this.get_bool(QUICK_SETTINGS_TOGGLE);
    }

    workspace_animation_style(): string {
        return this.get_str(WORKSPACE_ANIMATION_STYLE) ?? 'none';
    }

    window_animation_style(): string {
        return this.get_str(WINDOW_ANIMATION_STYLE) ?? 'default';
    }

    window_animation_duration(): number {
        return this.get_int(WINDOW_ANIMATION_DURATION);
    }








    theme_consistency_style(): string {
        return this.get_str(THEME_CONSISTENCY_STYLE);
    }

    skip_overview(): boolean {
        return this.get_bool(SKIP_OVERVIEW);
    }

    show_minimize_maximize_buttons(): boolean {
        return this.get_bool(SHOW_MINIMIZE_MAXIMIZE_BUTTONS);
    }

    show_close_button(): boolean {
        return this.get_bool(SHOW_CLOSE_BUTTON);
    }



    panel_transparency(): boolean {
        return this.get_bool(PANEL_TRANSPARENCY);
    }

    panel_transparency_opacity(): number {
        return this.get_uint(PANEL_TRANSPARENCY_OPACITY);
    }

    panel_top_gap(): number {
        return this.get_uint(PANEL_TOP_GAP);
    }




    // Setters

    set_active_hint(set: boolean) {
        this.ext.set_boolean(ACTIVE_HINT, set);
    }

    set_active_hint_border_radius(set: number) {
        this.ext.set_uint(ACTIVE_HINT_BORDER_RADIUS, set);
    }

    set_active_hint_border_width(set: number) {
        this.ext.set_uint(ACTIVE_HINT_BORDER_WIDTH, set);
    }

    set_stacking_with_mouse(set: boolean) {
        this.ext.set_boolean(STACKING_WITH_MOUSE, set);
    }

    set_column_size(size: number) {
        this.ext.set_uint(COLUMN_SIZE, size);
    }

    set_edge_tiling(enable: boolean) {
        this.mutter?.set_boolean(EDGE_TILING, enable);
    }

    set_focus_change_on_pointer_rest(enable: boolean) {
        this.mutter?.set_boolean('focus-change-on-pointer-rest', enable);
    }



    set_gap_inner(gap: number) {
        this.ext.set_uint(GAP_INNER, gap);
    }

    set_gap_outer(gap: number) {
        this.ext.set_uint(GAP_OUTER, gap);
    }

    set_hint_color_rgba(rgba: string) {
        const valid_color = utils.isValidColor(rgba);

        if (valid_color) {
            this.ext.set_string(HINT_COLOR_RGBA, rgba);
        } else {
            this.ext.set_string(HINT_COLOR_RGBA, DEFAULT_RGBA_COLOR);
        }
    }

    set_row_size(size: number) {
        this.ext.set_uint(ROW_SIZE, size);
    }

    set_show_title(set: boolean) {
        this.ext.set_boolean(SHOW_TITLE, set);
    }

    set_smart_gaps(set: boolean) {
        this.ext.set_boolean(SMART_GAPS, set);
    }

    set_snap_to_grid(set: boolean) {
        this.ext.set_boolean(SNAP_TO_GRID, set);
    }

    set_tile_by_default(set: boolean) {
        this.ext.set_boolean(TILE_BY_DEFAULT, set);
    }

    set_new_window_placement(value: string) {
        this.ext.set_string(NEW_WINDOW_PLACEMENT, value);
    }



    set_log_level(set: number) {
        this.ext.set_uint(LOG_LEVEL, set);
    }

    set_cleared_system_bindings_raw(json: string) {
        this.ext.set_string(CLEARED_SYSTEM_BINDINGS, json);
    }

    set_disabled_workspaces_raw(json: string) {
        this.ext.set_string(DISABLED_WORKSPACES, json);
    }

    set_show_skiptaskbar(set: boolean) {
        this.ext.set_boolean(SHOW_SKIPTASKBAR, set);
    }

    set_mouse_cursor_follows_active_window(set: boolean) {
        this.ext.set_boolean(MOUSE_CURSOR_FOLLOWS_ACTIVE_WINDOW, set);
    }

    set_mouse_cursor_focus_location(set: number) {
        this.ext.set_uint(MOUSE_CURSOR_FOCUS_LOCATION, set);
    }

    set_max_window_width(set: number) {
        this.ext.set_uint(MAX_WINDOW_WIDTH, set);
    }

    set_active_hint_overlay_enabled(set: boolean) {
        this.ext.set_boolean(ACTIVE_HINT_OVERLAY_ENABLED, set);
    }

    set_active_hint_overlay_opacity(set: number) {
        this.ext.set_uint(ACTIVE_HINT_OVERLAY_OPACITY, set);
    }

    set_active_hint_overlay_color_rgba(rgba: string) {
        const valid_color = utils.isValidColor(rgba);

        if (valid_color) {
            this.ext.set_string(ACTIVE_HINT_OVERLAY_COLOR_RGBA, rgba);
        } else {
            this.ext.set_string(ACTIVE_HINT_OVERLAY_COLOR_RGBA, 'auto');
        }
    }

    set_active_hint_overlay_all_windows(set: boolean) {
        this.ext.set_boolean(ACTIVE_HINT_OVERLAY_ALL_WINDOWS, set);
    }

    set_workspace_switcher_style(set: boolean) {
        this.ext.set_boolean(WORKSPACE_SWITCHER_STYLE, set);
    }

    set_workspace_number_indicator(set: boolean) {
        this.ext.set_boolean(WORKSPACE_NUMBER_INDICATOR, set);
    }

    set_workspace_indicator_border_radius(val: number) {
        this.ext.set_uint(WORKSPACE_INDICATOR_BORDER_RADIUS, val);
    }

    set_show_overview_button_in_indicator(set: boolean) {
        this.ext.set_boolean(SHOW_OVERVIEW_BUTTON_IN_INDICATOR, set);
    }

    set_hide_panel_icon(set: boolean) {
        this.ext.set_boolean(HIDE_PANEL_ICON, set);
    }

    set_quick_settings_toggle(set: boolean) {
        this.ext.set_boolean(QUICK_SETTINGS_TOGGLE, set);
    }

    set_workspace_animation_style(style: string) {
        this.ext.set_string(WORKSPACE_ANIMATION_STYLE, style);
    }

    set_window_animation_style(style: string) {
        this.ext.set_string(WINDOW_ANIMATION_STYLE, style);
    }

    set_window_animation_duration(ms: number) {
        this.ext.set_int(WINDOW_ANIMATION_DURATION, ms);
    }








    set_theme_consistency_style(style: string) {
        this.ext.set_string(THEME_CONSISTENCY_STYLE, style);
    }

    set_skip_overview(set: boolean) {
        this.ext.set_boolean(SKIP_OVERVIEW, set);
    }


    set_panel_transparency(v: boolean) {
        this.ext.set_boolean(PANEL_TRANSPARENCY, v);
    }

    set_panel_transparency_opacity(v: number) {
        this.ext.set_uint(PANEL_TRANSPARENCY_OPACITY, v);
    }

    set_panel_top_gap(v: number) {
        this.ext.set_uint(PANEL_TOP_GAP, v);
    }






    reset_all() {
        reset_extension_settings(this.ext);
    }
}
