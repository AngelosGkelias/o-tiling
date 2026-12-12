import type { Entity } from '../core/ecs.js';
import type { Ext } from '../extension.js';
import type { ShellWindow } from '../window/window.js';

import * as Ecs from '../core/ecs.js';
import * as a from '../core/arena.js';
import * as utils from '../utils/utils.js';
import * as log from '../utils/log.js';
import { get_primary_monitor_index } from './fork.js';

const Arena = a.Arena;
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';

const ACTIVE_TAB = 'o-tiling-tab o-tiling-tab-active';
const INACTIVE_TAB = 'o-tiling-tab o-tiling-tab-inactive';
const URGENT_TAB = 'o-tiling-tab o-tiling-tab-urgent';
const INACTIVE_TAB_STYLE = '#9B8E8A';

export const TAB_HEIGHT: number = 38;

interface Tab {
    active: boolean;
    entity: Entity;
    button: number;
    button_signal: SignalID | null;
    signals: Array<SignalID>;
}

interface StackWidgets {
    tabs: St.Widget;
}

function stack_widgets_new(): StackWidgets {
    const tabs = new St.BoxLayout({
        style_class: 'o-tiling-stack',
        x_expand: true,
        reactive: true,
    });

    tabs.get_layout_manager()?.set_homogeneous(true);

    return { tabs };
}

const ContainerButton = GObject.registerClass(
    {
        Signals: { activate: {} },
    },
    class ImageButton extends St.Button {
        constructor(icon: St.Icon) {
            super({
                child: icon,
                x_expand: true,
                y_expand: true,
            });
        }
    },
);

interface TabButton extends St.Button {
    set_title: (title: string) => void;
}

const TabButton = GObject.registerClass(
    {
        Signals: { activate: {} },
    },
    class TabButton extends St.Button {
        _title: any;
        constructor(window: ShellWindow) {
            const icon = window.icon(window.ext, 18);
            icon.set_x_align(Clutter.ActorAlign.START);

            const label = new St.Label({
                y_expand: true,
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.CENTER,
                style: 'padding-left: 8px',
            });

            label.text = window.title();

            const container = new St.BoxLayout({
                y_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const close_button = new ContainerButton(
                new St.Icon({
                    icon_name: 'window-close-symbolic',
                    icon_size: 16,
                    y_align: Clutter.ActorAlign.CENTER,
                }),
            );

            close_button.connect('clicked', () => {
                window.meta.delete(Clutter.get_current_event_time());
            });

            close_button.set_x_align(Clutter.ActorAlign.END);
            close_button.set_y_align(Clutter.ActorAlign.CENTER);

            container.add_child(icon);
            container.add_child(label);
            container.add_child(close_button);

            super({
                child: container,
                x_expand: true,
                y_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            this._title = label;
        }

        set_title(text: string) {
            if (this._title) {
                this._title.text = text;
            }
        }
    },
);

export class Stack {
    ext: Ext;

    widgets: null | StackWidgets = null;

    private is_disposed(): boolean {
        if (!this.widgets || !this.widgets.tabs) return true;
        try {
            // Accessing a property on a disposed GObject throws in GJS. This is the standard pattern to detect finalized GObjects.
            void this.widgets.tabs.visible;
            return false;
        } catch (_) {
            return true;
        }
    }

    active: Entity;

    active_id: number = 0;

    prev_active: null | Entity = null;
    prev_active_id: number = 0;

    tabs: Array<Tab> = [];

    monitor: number;

    workspace: number;

    buttons: a.Arena<TabButton> = new Arena();

    tabs_height: number = TAB_HEIGHT;

    stack_rect: Rectangular = { width: 0, height: 0, x: 0, y: 0 };

    private active_signals: [SignalID, SignalID] | null = null;

    private rect: Rectangular = { width: 0, height: 0, x: 0, y: 0 };

    private _last_tab_rect: [number, number, number, number] | null = null;

    private restacker: SignalID = (global as any).display.connect('restacked', () => this.restack());

    private hint_color_signal: SignalID;

    private tabs_destroy: SignalID;

    constructor(ext: Ext, active: Entity, workspace: number, monitor: number) {
        this.ext = ext;
        this.active = active;
        this.monitor = monitor;
        this.workspace = workspace;
        this.tabs_height = TAB_HEIGHT * this.ext.dpi;

        this.widgets = stack_widgets_new();

        (global as any).window_group.add_child(this.widgets.tabs);

        this.reposition();

        this.tabs_destroy = this.widgets.tabs.connect('destroy', () => this.recreate_widgets());
        this.hint_color_signal = this.ext.settings.ext.connect('changed::hint-color-rgba', () => {
            if (!this.widgets || this.is_disposed()) return;
            this.update_tab_styles();
        });
    }

    /** Returns true if the current tab buttons already match `entities` in exact order. */
    matches_entities(entities: Array<Entity>): boolean {
        if (this.tabs.length !== entities.length) return false;
        for (let i = 0; i < entities.length; i++) {
            if (!Ecs.entity_eq(this.tabs[i].entity, entities[i])) return false;
        }
        return true;
    }

    /** Adds a new window to the stack */
    add(window: ShellWindow, defer_style: boolean = false) {
        if (!this.widgets || this.is_disposed()) return;

        const entity = window.entity;
        const active = Ecs.entity_eq(entity, this.active);

        const button = new TabButton(window as any);
        const id = this.buttons.insert(button);

        const tab: Tab = { active, entity, signals: [], button: id, button_signal: null };
        const comp = this.tabs.length;
        this.tabs.push(tab);
        if (!defer_style) {
            this.change_tab_color(tab);
        }
        this.watch_signals(comp, id, window);
        this.widgets.tabs.add_child(button);
    }

    /** Activates a tab based on the previously active entry */
    auto_activate(): null | Entity {
        if (this.tabs.length === 0) return null;

        if (this.active_id < 0) {
            this.active_id = 0;
        } else if (this.tabs.length <= this.active_id) {
            this.active_id = this.tabs.length - 1;
        }

        const c = this.tabs[this.active_id];

        this.activate(c.entity);
        return c.entity;
    }

    activate_prev() {
        if (this.prev_active) {
            this.activate(this.prev_active);
        }
    }

    /** Activates the tab of this entity */
    activate(entity: Entity) {
        if (this.is_disposed()) return;

        const permitted = this.permitted_to_show();

        if (this.widgets) this.widgets.tabs.visible = permitted;

        const win = this.ext.windows.get(entity);
        if (!win) {
            this.reset_visibility(permitted);
            return;
        }

        if (!Ecs.entity_eq(entity, this.active)) {
            this.prev_active = this.active;
            this.prev_active_id = this.active_id;
        }

        this.active_connect(win.meta, entity);

        const settings = this.ext.settings;
        const color_value = settings.hint_color_rgba();
        const active_style_color = `${color_value}; color: ${utils.is_dark(color_value) ? 'white' : 'black'}`;
        const radius = Math.min(
            Math.max(0, settings.active_hint_border_radius() - 4),
            Math.trunc(this.tabs_height / 2),
        );
        const count = this.tabs.length;

        for (let idx = 0; idx < count; idx++) {
            const component = this.tabs[idx];
            this.window_exec(idx, component.entity, (window) => {
                const actor = window.meta.get_compositor_private() as any;
                const is_active = Ecs.entity_eq(entity, component.entity);

                if (is_active) {
                    this.active_id = idx;
                    component.active = true;
                    if (actor) {
                        if (permitted) actor.show();
                        else actor.hide();
                    }
                } else {
                    component.active = false;
                    if (actor) actor.hide();
                }

                const button = this.buttons.get(component.button);
                if (button) {
                    const cls = is_active ? ACTIVE_TAB : INACTIVE_TAB;
                    if ((button as any)._ot_class !== cls) {
                        (button as any)._ot_class = cls;
                        button.set_style_class_name(cls);
                    }
                    const tab_color = is_active ? active_style_color : INACTIVE_TAB_STYLE;
                    const tab_border_radius = this.format_tab_border_radius(idx, count, radius);
                    const style = `background: ${tab_color}; border-radius: ${tab_border_radius};`;
                    if ((button as any)._ot_style !== style) {
                        (button as any)._ot_style = style;
                        button.set_style(style);
                    }
                }
            });
        }
    }

    private format_tab_border_radius(idx: number, count: number, radius: number): string {
        if (count === 1) return `${radius}px`;
        if (idx === 0) return `${radius}px 0px 0px ${radius}px`;
        if (idx === count - 1) return `0px ${radius}px ${radius}px 0px`;
        return '0px 0px 0px 0px';
    }

    private update_tab_styles() {
        const settings = this.ext.settings;
        const color_value = settings.hint_color_rgba();
        const active_style_color = `${color_value}; color: ${utils.is_dark(color_value) ? 'white' : 'black'}`;
        const radius = Math.min(
            Math.max(0, settings.active_hint_border_radius() - 4),
            Math.trunc(this.tabs_height / 2),
        );
        const count = this.tabs.length;
        for (let idx = 0; idx < count; idx++) {
            const tab = this.tabs[idx];
            const button = this.buttons.get(tab.button);
            if (!button) continue;
            const is_active = Ecs.entity_eq(tab.entity, this.active);
            const tab_color = is_active ? active_style_color : INACTIVE_TAB_STYLE;
            const style = `background: ${tab_color}; border-radius: ${this.format_tab_border_radius(idx, count, radius)};`;
            if ((button as any)._ot_style !== style) {
                (button as any)._ot_style = style;
                button.set_style(style);
            }
        }
    }

    /** Connects `on_window_changed` callbacks to the newly-active window */
    private active_connect(window: Meta.Window, active: Entity) {
        // Disconnect before attaching new window as active window
        this.active_disconnect();

        // Memorize them for future calls
        this.active = active;

        this.active_reconnect(window);
    }

    private active_reconnect(window: Meta.Window) {
        // Attach this callback on both signals of the window
        const on_window_changed = () =>
            this.on_grab(() => {
                const window = this.ext.windows.get(this.active);
                if (window) {
                    this.update_positions(window.meta.get_frame_rect());
                    this.window_changed();
                } else {
                    this.active_disconnect();
                }
            });

        this.active_signals = [
            window.connect('size-changed', on_window_changed),
            window.connect('position-changed', on_window_changed),
        ];
    }

    /** Disconnects signals from the active window in the stack */
    private active_disconnect() {
        const active_meta = this.active_meta();

        if (this.active_signals && active_meta) {
            for (const s of this.active_signals) active_meta.disconnect(s);
        }

        this.active_signals = null;
    }

    private active_meta(): Meta.Window | undefined {
        return this.ext.windows.get(this.active)?.meta;
    }

    private change_tab_color(tab: Tab) {
        const settings = this.ext.settings;
        const button = this.buttons.get(tab.button);
        if (button) {
            let tab_color = '';
            if (Ecs.entity_eq(tab.entity, this.active)) {
                const color_value = settings.hint_color_rgba();
                tab_color = `background: ${color_value}; color: ${utils.is_dark(color_value) ? 'white' : 'black'}`;
            } else {
                tab_color = `background: ${INACTIVE_TAB_STYLE}`;
            }
            if ((button as any)._ot_style !== tab_color) {
                (button as any)._ot_style = tab_color;
                button.set_style(tab_color);
            }
        }
    }

    /** Clears watched tabs and removes all tabs */
    clear() {
        this.active_disconnect();
        for (const c of this.tabs.splice(0)) this.tab_disconnect(c);
        this.widgets?.tabs.destroy_all_children();
        this.buttons.truncate(0);
    }

    /** Disconnects a tab from the stack */
    tab_disconnect(c: Tab) {
        const window = this.ext.windows.get(c.entity);
        if (window) {
            for (const s of c.signals) window.meta.disconnect(s);
            if (this.workspace === this.ext.active_workspace()) (window.meta.get_compositor_private() as any)?.show();
        }

        c.signals = [];

        if (c.button_signal) {
            const b = this.buttons.get(c.button);
            if (b) {
                b.disconnect(c.button_signal);
                c.button_signal = null;
            }
        }
    }

    /** Deactivate the signals belonging to an entity */
    deactivate(w: ShellWindow) {
        for (const c of this.tabs)
            if (Ecs.entity_eq(c.entity, w.entity)) {
                this.tab_disconnect(c);
            }

        if (this.active_signals && Ecs.entity_eq(this.active, w.entity)) {
            this.active_disconnect();
        }
    }

    /** Disconnects this stack's signal, and destroys its widgets */
    destroy() {
        (global as any).display.disconnect(this.restacker);
        if (this.hint_color_signal) {
            this.ext.settings.ext.disconnect(this.hint_color_signal);
            this.hint_color_signal = 0;
        }
        this.active_disconnect();

        // Disconnect stack signals from each window, and unhide them.
        for (const c of this.tabs) {
            this.tab_disconnect(c);
            if (this.workspace === this.ext.active_workspace()) {
                const win = this.ext.windows.get(c.entity);
                if (win) {
                    (win.meta.get_compositor_private() as any)?.show();
                    win.stack = null;
                }
            }
        }

        for (const b of this.buttons.values()) {
            if (b && typeof b.destroy === 'function') {
                try {
                    b.destroy();
                } catch (e) {
                    // TabButton might have already been destroyed during parent container destruction
                    log.debug(`Failed to destroy tab button: ${e}`);
                }
            }
        }

        if (this.widgets) {
            const tabs = this.widgets.tabs;
            this.widgets = null;
            tabs.destroy();
        }
    }

    private on_grab(or: () => void) {
        if (this.ext.grab_op !== null) {
            if (Ecs.entity_eq(this.ext.grab_op.entity, this.active)) {
                if (this.widgets) {
                    const parent = this.widgets.tabs.get_parent();
                    const actor = (this.active_meta()?.get_compositor_private() as any);
                    if (actor && parent) {
                        parent.set_child_below_sibling(this.widgets.tabs, actor);
                    }
                }

                return;
            }
        }

        or();
    }

    /** Workaround for when GNOME Shell destroys our widgets when they're reparented in an active workspace change. */
    recreate_widgets() {
        if (this.widgets !== null) {
            this.widgets.tabs.disconnect(this.tabs_destroy);
            this.widgets = stack_widgets_new();

            (global as any).window_group.add_child(this.widgets.tabs);

            this.tabs_destroy = this.widgets.tabs.connect('destroy', () => this.recreate_widgets());

            this.active_disconnect();

            const tabs = this.tabs.splice(0);
            this.buttons.truncate(0);

            for (const c of tabs) {
                this.tab_disconnect(c);
                const window = this.ext.windows.get(c.entity);
                if (window) this.add(window, true);
            }

            this._last_tab_rect = null;
            this.update_tab_styles();
            this.update_positions(this.rect);
            this.restack();

            const window = this.ext.windows.get(this.active);
            if (!window) return;

            this.active_reconnect(window.meta);
        }
    }

    remove_by_pos(idx: number) {
        const c = this.tabs[idx];
        if (c) this.remove_tab_component(c, idx);
    }

    remove_tab_component(c: Tab, idx: number) {
        if (!this.widgets || this.is_disposed()) return;

        this.tab_disconnect(c);

        const b = this.buttons.get(c.button);
        if (b) {
            this.widgets.tabs.remove_child(b);
            b.destroy();
            this.buttons.remove(c.button);
        }

        this.tabs.splice(idx, 1);
        this.update_tab_styles();
    }

    /** Removes the tab associated with the entity */
    remove_tab(entity: Entity): null | number {
        if (!this.widgets) return null;

        if (this.prev_active && Ecs.entity_eq(entity, this.prev_active)) {
            this.prev_active = null;
            this.prev_active_id = 0;
        }

        let idx = 0;
        for (const c of this.tabs) {
            if (Ecs.entity_eq(c.entity, entity)) {
                this.remove_tab_component(c, idx);
                if (this.active_id > idx) {
                    this.active_id -= 1;
                }
                return idx;
            }
            idx += 1;
        }

        return null;
    }

    replace(window: ShellWindow) {
        if (!this.widgets) return;
        const c = this.tabs[this.active_id],
            actor = window.meta.get_compositor_private() as any;
        if (c && actor) {
            this.tab_disconnect(c);
            c.entity = window.entity;

            if (Ecs.entity_eq(window.entity, this.active)) {
                this.active_connect(window.meta, window.entity);
                (actor as any).show();
            } else {
                (actor as any).hide();
            }

            this.watch_signals(this.active_id, c.button, window);
            this.buttons.get(c.button)?.set_title(window.title());
            this.activate(window.entity);
        }
    }

    /** Repositions the stack, arranging the stack's actors around the active window */
    reposition() {
        if (!this.widgets || this.is_disposed()) {
            // If the widget was disposed (e.g. by GNOME during workspace reparenting), trigger recreation rather than crashing.
            if (this.widgets) this.recreate_widgets();
            return;
        }

        const window = this.ext.windows.get(this.active);
        if (!window) return;

        const actor = window.meta.get_compositor_private() as any;
        if (!actor) {
            this.active_disconnect();
            return;
        }

        (actor as any).show();

        const parent = actor.get_parent();

        if (!parent) {
            return;
        }

        const stack_parent = this.widgets.tabs.get_parent();
        if (stack_parent !== parent) {
            if (stack_parent) {
                stack_parent.remove_child(this.widgets.tabs);
            }
            parent.add_child(this.widgets.tabs);
        }

        // Reposition actors on the screen, being careful about not displaying over maximized windows
        if (!window.meta.is_fullscreen() && !window.is_maximized() && !this.ext.maximized_on_active_display()) {
            if (this.widgets.tabs.get_previous_sibling() !== actor) {
                parent.set_child_above_sibling(this.widgets.tabs, actor);
            }
        } else {
            if (this.widgets.tabs.get_next_sibling() !== actor) {
                parent.set_child_below_sibling(this.widgets.tabs, actor);
            }
        }
    }

    permitted_to_show(workspace?: number): boolean {
        const active_workspace = workspace ?? (global as any).workspace_manager.get_active_workspace_index();
        const primary = get_primary_monitor_index();
        const only_primary = this.ext.settings.workspaces_only_on_primary();

        return active_workspace === this.workspace || (only_primary && this.monitor != primary);
    }

    reset_visibility(permitted: boolean) {
        let idx = 0;

        for (const c of this.tabs) {
            this.actor_exec(idx, c.entity, (actor) => {
                if (permitted && this.active_id === idx) {
                    (actor as any).show();
                    return;
                }

                (actor as any).hide();
            });

            idx += 1;
        }
    }

    /** Repositions the stack, and hides all but the active window in the stack */
    restack() {
        this.on_grab(() => {
            if (!this.widgets) return;

            const permitted = this.permitted_to_show();

            this.widgets.tabs.visible = permitted;

            if (permitted) this.reposition();

            this.reset_visibility(permitted);
        });
    }

    /** Changes visibility of the stack's actors */
    set_visible(visible: boolean) {
        if (!this.widgets || this.is_disposed()) return;

        this.widgets.tabs.visible = visible;

        if (visible) {
            this.widgets.tabs.show();
        } else {
            this.widgets.tabs.hide();
        }
    }

    /** Updates the dimensions and positions of the stack's actors */
    update_positions(rect: Rectangular) {
        if (!this.widgets || this.is_disposed()) return;

        // Clamp stack rect to owning monitor bounds to prevent cross-monitor overflow (GH#43).
        const monitor_area = this.ext.monitor_work_area(this.monitor);
        if (monitor_area) {
            const overflow_right = rect.x + rect.width > monitor_area.x + monitor_area.width;
            const overflow_left = rect.x < monitor_area.x;
            const intersects =
                rect.x < monitor_area.x + monitor_area.width && rect.x + rect.width > monitor_area.x;

            if (intersects && (overflow_right || overflow_left)) {
                log.warn(
                    `o-tiling: stack rect (x=${rect.x}, width=${rect.width}) exceeds monitor ${this.monitor} ` +
                        `work area (x=${monitor_area.x}, width=${monitor_area.width}) — clamping. ` +
                        `See GH#43.`,
                );

                const x = Math.max(rect.x, monitor_area.x);
                const right = Math.min(rect.x + rect.width, monitor_area.x + monitor_area.width);

                rect = {
                    x,
                    y: rect.y,
                    width: Math.max(0, right - x),
                    height: rect.height,
                };
            }
        }

        this.rect = rect;

        this.tabs_height = TAB_HEIGHT * this.ext.dpi;

        this.stack_rect = {
            x: rect.x,
            y: rect.y - this.tabs_height,
            width: rect.width,
            height: this.tabs_height + rect.height,
        };

        const prev = this._last_tab_rect;
        if (!prev || prev[0] !== rect.x || prev[1] !== this.stack_rect.y || prev[2] !== rect.width || prev[3] !== this.tabs_height) {
            this._last_tab_rect = [rect.x, this.stack_rect.y, rect.width, this.tabs_height];
            this.widgets.tabs.x = rect.x;
            this.widgets.tabs.y = this.stack_rect.y;
            this.widgets.tabs.height = this.tabs_height;
            this.widgets.tabs.width = rect.width;
        }
    }

    private watch_signals(comp: number, button: number, window: ShellWindow) {
        const entity = window.entity;
        const widget = this.buttons.get(button);
        if (!widget) return;

        const c = this.tabs[comp];

        // Detach button signal if it's still attached
        if (c.button_signal) widget.disconnect(c.button_signal);

        // Connect tab-clicked signal
        c.button_signal = widget.connect('clicked', () => {
            this.activate(entity);
            this.window_exec(comp, entity, (window) => {
                const actor = window.meta.get_compositor_private() as any;
                if (actor) {
                    (actor as any).show();
                    window.activate(false);
                    this.reposition();
                }
            });
        });

        // Detach signals if they're still attached
        if (this.tabs[comp].signals) {
            for (const c of this.tabs[comp].signals) window.meta.disconnect(c);
        }

        // Attach new signals
        this.tabs[comp].signals = [
            window.meta.connect('notify::title', () => {
                this.window_exec(comp, entity, (window) => {
                    this.buttons.get(button)?.set_title(window.title());
                });
            }),

            window.meta.connect('notify::urgent', () => {
                this.window_exec(comp, entity, (window) => {
                    if (!window.meta.has_focus()) {
                        this.buttons.get(button)?.set_style_class_name(URGENT_TAB);
                    }
                });
            }),
        ];
    }

    private window_changed() {
        this.ext.show_border_on_focused();
    }

    private actor_exec(comp: number, entity: Entity, func: (window: Clutter.Actor) => void) {
        this.window_exec(comp, entity, (window) => {
            func(window.meta.get_compositor_private() as Clutter.Actor);
        });
    }

    private window_exec(comp: number, entity: Entity, func: (window: ShellWindow) => void) {
        const window = this.ext.windows.get(entity);
        if (window && window.actor_exists()) {
            func(window);
        } else {
            const tab = this.tabs[comp];
            if (tab) this.tab_disconnect(tab);
        }
    }
}
