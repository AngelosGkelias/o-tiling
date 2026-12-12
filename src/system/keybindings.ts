import type { Ext } from '../extension.js';

import { wm } from 'resource:///org/gnome/shell/ui/main.js';
import Shell from 'gi://Shell';
import Meta from 'gi://Meta';
import Gio from 'gi://Gio';
import * as log from '../utils/log.js';

const SYSTEM_KEYBINDING_SCHEMAS = [
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.shell.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
];

interface ClearedBinding {
    schema_id: string;
    key: string;
    accelerator: string;
    expected?: string[];
}

const MODIFIER_ALIASES: Record<string, string> = {
    primary: '<Control>',
    control: '<Control>',
    ctrl: '<Control>',
    ctl: '<Control>',
    shift: '<Shift>',
    shft: '<Shift>',
    alt: '<Alt>',
    mod1: '<Alt>',
    mod2: '<Mod2>',
    mod3: '<Mod3>',
    mod4: '<Mod4>',
    mod5: '<Mod5>',
    meta: '<Meta>',
    hyper: '<Hyper>',
    super: '<Super>',
};

function normalize_accelerator(accelerator: string): string | null {
    if (!accelerator) return null;

    const modifiers: string[] = [];

    const modifier_pattern = /<[^<>]+>/g;
    let match: RegExpExecArray | null;
    while ((match = modifier_pattern.exec(accelerator)) !== null) {
        const token = MODIFIER_ALIASES[match[0].slice(1, -1).toLowerCase()] ?? match[0];
        modifiers.push(token);
    }
    const rest = accelerator.replace(modifier_pattern, '');

    if (!rest) return null;

    const key = rest.toLowerCase();

    modifiers.sort();
    return `${modifiers.join('')}${key}`;
}

function accelerators_equal(left: string[], right: string[] | undefined): boolean {
    if (!Array.isArray(right) || left.length !== right.length) return false;

    const normalized = (values: string[]) =>
        values.map((value) => normalize_accelerator(value) ?? value).sort();
    const normalized_right = normalized(right);
    return normalized(left).every((value, index) => value === normalized_right[index]);
}

export class Keybindings {
    global: object;
    window_focus: object;
    workspace_numbers: object;

    private ext: Ext;
    private active: Set<string> = new Set();

    private cleared_system_bindings: Map<string, ClearedBinding[]> = new Map();
    private system_settings: Map<string, Gio.Settings> = new Map();
    private system_strv_keys: Map<string, string[]> = new Map();
    private watchers: Map<string, number> = new Map();

    private get_system_settings(schema_id: string): Gio.Settings | null {
        let settings = this.system_settings.get(schema_id);
        if (settings) return settings;

        const source = Gio.SettingsSchemaSource.get_default();
        if (!source || !source.lookup(schema_id, true)) return null;

        settings = new Gio.Settings({ schema_id });
        this.system_settings.set(schema_id, settings);
        return settings;
    }

    private get_system_strv_keys(schema_id: string, settings: Gio.Settings): string[] {
        let keys = this.system_strv_keys.get(schema_id);
        if (keys) return keys;

        keys = [];
        const schema = settings.settings_schema;
        for (const key of schema.list_keys()) {
            if (schema.get_key(key).get_value_type().dup_string() === 'as') {
                keys.push(key);
            }
        }
        this.system_strv_keys.set(schema_id, keys);
        return keys;
    }

    private build_system_accelerator_index(): Map<string, Array<{ schema_id: string; settings: Gio.Settings; key: string }>> {
        const index = new Map<string, Array<{ schema_id: string; settings: Gio.Settings; key: string }>>();

        for (const schema_id of SYSTEM_KEYBINDING_SCHEMAS) {
            const settings = this.get_system_settings(schema_id);
            if (!settings) continue;

            for (const key of this.get_system_strv_keys(schema_id, settings)) {
                const current: string[] = settings.get_strv(key);
                if (current.length === 0) continue;

                for (const existing of current) {
                    const norm = normalize_accelerator(existing);
                    if (!norm) continue;
                    let list = index.get(norm);
                    if (!list) {
                        list = [];
                        index.set(norm, list);
                    }
                    list.push({ schema_id, settings, key });
                }
            }
        }

        return index;
    }

    // Persist cleared_system_bindings to gsettings so it survives shell restart.
    private persist_cleared_bindings() {
        try {
            const obj: Record<string, ClearedBinding[]> = {};
            for (const [name, entries] of this.cleared_system_bindings) {
                obj[name] = entries;
            }
            this.ext.settings.set_cleared_system_bindings_raw(JSON.stringify(obj));
        } catch (e) {
            // best-effort, never block keybinding enable/disable
            log.error(`failed to persist cleared system bindings: ${e}`);
        }
    }

    private load_persisted_cleared_bindings(): Map<string, ClearedBinding[]> {
        try {
            const raw = this.ext.settings.cleared_system_bindings_raw();
            const parsed = raw ? JSON.parse(raw) : {};
            return new Map(Object.entries(parsed));
        } catch (e) {
            log.error(`failed to parse persisted cleared system bindings: ${e}`);
            return new Map();
        }
    }

    private record_system_write(schema_id: string, key: string, before: string[], after: string[]) {
        for (const entries of this.cleared_system_bindings.values()) {
            for (const entry of entries) {
                if (entry.schema_id === schema_id && entry.key === key) {
                    entry.expected = accelerators_equal(before, entry.expected) ? [...after] : undefined;
                }
            }
        }
    }

    // Restore bindings left cleared by an unclean shutdown (reboot/logout/crash).
    // No-op after a clean disable(), since restore_conflicts() empties the store.
    private restore_orphaned_bindings() {
        const persisted = this.load_persisted_cleared_bindings();
        if (persisted.size === 0) return;

        this.cleared_system_bindings = persisted;
        let changed = false;
        for (const name of [...persisted.keys()]) {
            if (this.restore_conflicts(name, false)) changed = true;
        }
        if (changed) this.persist_cleared_bindings();
    }

    private resolve_conflicts(
        name: string,
        accelerators: string[],
        index?: Map<string, Array<{ schema_id: string; settings: Gio.Settings; key: string }>>,
        persist: boolean = true,
    ): boolean {
        let changed = false;

        for (const accel of accelerators) {
            const target = normalize_accelerator(accel);
            if (!target) continue;

            const candidates = index ? index.get(target) : undefined;
            if (index && !candidates) continue;

            const handle_key = (schema_id: string, settings: Gio.Settings, key: string) => {
                const current: string[] = settings.get_strv(key);
                if (current.length === 0) return;

                const remaining: string[] = [];
                const removed: string[] = [];
                for (const existing of current) {
                    if (normalize_accelerator(existing) === target) removed.push(existing);
                    else remaining.push(existing);
                }
                if (removed.length === 0) return;

                settings.set_strv(key, remaining);
                this.record_system_write(schema_id, key, current, remaining);

                const entries = this.cleared_system_bindings.get(name) ?? [];
                for (const removed_accel of removed) {
                    entries.push({ schema_id, key, accelerator: removed_accel, expected: [...remaining] });
                }
                this.cleared_system_bindings.set(name, entries);
                changed = true;
            };

            if (candidates) {
                for (const { schema_id, settings, key } of candidates) {
                    handle_key(schema_id, settings, key);
                }
                index!.delete(target);
            } else {
                for (const schema_id of SYSTEM_KEYBINDING_SCHEMAS) {
                    const settings = this.get_system_settings(schema_id);
                    if (!settings) continue;

                    for (const key of this.get_system_strv_keys(schema_id, settings)) {
                        handle_key(schema_id, settings, key);
                    }
                }
            }
        }

        if (changed && persist) {
            this.persist_cleared_bindings();
        }
        return changed;
    }

    private restore_conflicts(name: string, persist: boolean = true): boolean {
        const entries = this.cleared_system_bindings.get(name);
        if (!entries) return false;

        const settings_to_restore = new Map<string, ClearedBinding[]>();
        for (const entry of entries) {
            const id = `${entry.schema_id}\0${entry.key}`;
            const grouped = settings_to_restore.get(id) ?? [];
            grouped.push(entry);
            settings_to_restore.set(id, grouped);
        }

        for (const grouped of settings_to_restore.values()) {
            const [{ schema_id, key }] = grouped;
            const settings = this.get_system_settings(schema_id);
            if (!settings) continue;

            const current: string[] = settings.get_strv(key);
            const restorable = grouped.filter(({ expected }) => accelerators_equal(current, expected));
            if (restorable.length === 0) continue;

            const restored = [...current];
            for (const { accelerator } of restorable) {
                const target = normalize_accelerator(accelerator);
                if (restored.some((value) => normalize_accelerator(value) === target)) continue;
                restored.push(accelerator);
            }
            settings.set_strv(key, restored);
            this.record_system_write(schema_id, key, current, restored);
        }

        this.cleared_system_bindings.delete(name);
        if (persist) {
            this.persist_cleared_bindings();
        }
        return true;
    }

    constructor(ext: Ext) {
        this.ext = ext;

        // Recover accelerators left cleared by a previous unclean shutdown.
        this.restore_orphaned_bindings();

        this.global = {
            'tile-enter': () => ext.tiler.enter(ext),
        };

        this.window_focus = {
            'focus-left': () => ext.focus_left(),

            'focus-down': () => ext.focus_down(),

            'focus-up': () => ext.focus_up(),

            'focus-right': () => ext.focus_right(),

            'tile-orientation': () => {
                const win = ext.focus_window();
                if (win && ext.auto_tiler) {
                    ext.auto_tiler.toggle_orientation(ext, win);
                    ext.register_fn(() => win.activate(true));
                }
            },

            'toggle-floating': () => ext.auto_tiler?.toggle_floating(ext),

            'toggle-tiling': () => ext.toggle_tiling(),

            'toggle-stacking-global': () => ext.auto_tiler?.toggle_stacking(ext),

            'tile-move-left-global': () => ext.tiler.move_left(ext, ext.focus_window()?.entity),

            'tile-move-down-global': () => ext.tiler.move_down(ext, ext.focus_window()?.entity),

            'tile-move-up-global': () => ext.tiler.move_up(ext, ext.focus_window()?.entity),

            'tile-move-right-global': () => ext.tiler.move_right(ext, ext.focus_window()?.entity),

            'pop-monitor-left': () => ext.move_monitor(Meta.DisplayDirection.LEFT),

            'pop-monitor-right': () => ext.move_monitor(Meta.DisplayDirection.RIGHT),

            'pop-monitor-up': () => ext.move_monitor(Meta.DisplayDirection.UP),

            'pop-monitor-down': () => ext.move_monitor(Meta.DisplayDirection.DOWN),

            'pop-workspace-up': () => ext.move_workspace(Meta.DisplayDirection.UP),

            'pop-workspace-down': () => ext.move_workspace(Meta.DisplayDirection.DOWN),
        };

        const workspace_numbers: Record<string, () => void> = {};
        for (let n = 1; n <= 9; n++) {
            workspace_numbers[`workspace-switch-${n}`] = () => ext.switch_to_workspace_index(n - 1);
            workspace_numbers[`workspace-move-to-${n}`] = () => ext.move_to_workspace_index(n - 1);
        }
        this.workspace_numbers = workspace_numbers;
    }

    enable(keybindings: any) {
        const pending: string[] = [];
        for (const name in keybindings) {
            if (!this.active.has(name)) pending.push(name);
        }
        if (pending.length === 0) return this;

        const index = pending.length > 1 ? this.build_system_accelerator_index() : undefined;
        let changed = false;

        for (const name of pending) {
            const accelerators: string[] = this.ext.settings.ext.get_strv(name);
            if (this.resolve_conflicts(name, accelerators, index, false)) {
                changed = true;
            }

            wm.addKeybinding(
                name,
                this.ext.settings.ext,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL,
                keybindings[name],
            );

            // Prefs edits apply to the WM binding directly; re-run conflict handling so the
            // new accelerator is taken over and the previous system binding is given back.
            const watcher = this.ext.settings.ext.connect(`changed::${name}`, () => {
                if (!this.active.has(name)) return;

                const restored = this.restore_conflicts(name, false);
                const resolved = this.resolve_conflicts(name, this.ext.settings.ext.get_strv(name), undefined, false);
                if (restored || resolved) this.persist_cleared_bindings();
            });
            this.watchers.set(name, watcher);
            this.active.add(name);
        }

        if (changed) this.persist_cleared_bindings();
        return this;
    }

    disable(keybindings: object) {
        let changed = false;
        for (const name in keybindings) {
            if (!this.active.has(name)) continue;

            const watcher = this.watchers.get(name);
            if (watcher !== undefined) {
                this.ext.settings.ext.disconnect(watcher);
                this.watchers.delete(name);
            }

            wm.removeKeybinding(name);
            if (this.restore_conflicts(name, false)) changed = true;
            this.active.delete(name);
        }

        if (changed) this.persist_cleared_bindings();
        return this;
    }
}
