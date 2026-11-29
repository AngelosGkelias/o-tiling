import type { Forest } from './forest.js';
import type { Entity } from '../core/ecs.js';
import type { Ext } from '../extension.js';
import type { Rectangle } from '../utils/rectangle.js';
import type { Node } from './node.js';

import * as Ecs from '../core/ecs.js';
import * as Lib from '../utils/lib.js';
import * as node from './node.js';
import * as Rect from '../utils/rectangle.js';
import { ShellWindow } from '../window/window.js';
import Meta from 'gi://Meta';

export function get_primary_monitor_index(): number {
    return (global as any).display.get_primary_monitor();
}

const XPOS = 0;
const YPOS = 1;
const WIDTH = 2;
const HEIGHT = 3;

/** A tiling fork contains two children nodes. These nodes may either be windows, or sub-forks. */
export class Fork {
    left: Node;
    right: Node | null;
    area: Rectangle;
    entity: Entity;
    on_primary_display: boolean;
    workspace: number;
    length_left: number;
    prev_length_left: number;
    prev_ratio: number = 0.5;
    private constrained_length_left: number | null = null;
    monitor: number;
    minimum_ratio: number = 0.1;
    orientation: Lib.Orientation = Lib.Orientation.HORIZONTAL;

    orientation_changed: boolean = false;
    is_toplevel: boolean = false;

    smart_gapped: boolean = false;

    /** Tracks toggle count so that we may swap branches when toggled twice */
    private n_toggled: number = 0;

    constructor(
        entity: Entity,
        left: Node,
        right: Node | null,
        area: Rectangle,
        workspace: WorkspaceID,
        monitor: MonitorID,
        orient: Lib.Orientation,
        primary: boolean = false,
    ) {
        this.on_primary_display = primary;
        this.area = area;
        this.left = left;
        this.right = right;
        this.workspace = workspace;
        this.length_left = orient === Lib.Orientation.HORIZONTAL ? this.area.width / 2 : this.area.height / 2;
        this.prev_length_left = this.length_left;
        this.entity = entity;
        this.orientation = orient;
        this.monitor = monitor;
    }

    /** The calculated left area of this fork */
    area_of_left(ext: Ext): Rect.Rectangle {
        const length = this.constrained_length_left ?? this.length_left;
        return new Rect.Rectangle(
            this.is_horizontal()
                ? [this.area.x, this.area.y, length - ext.gap_inner_half, this.area.height]
                : [this.area.x, this.area.y, this.area.width, length - ext.gap_inner_half],
        );
    }

    /** The calculated right area of this fork */
    area_of_right(ext: Ext): Rect.Rectangle {
        const length = this.constrained_length_left ?? this.length_left;
        let area: [number, number, number, number];

        if (this.is_horizontal()) {
            const x = this.area.x + length + ext.gap_inner_half;
            const width = this.area.width - length - ext.gap_inner_half;
            area = [x, this.area.y, width, this.area.height];
        } else {
            const y = this.area.y + length + ext.gap_inner_half;
            const height = this.area.height - length - ext.gap_inner_half;
            area = [this.area.x, y, this.area.width, height];
        }

        return new Rect.Rectangle(area);
    }

    depth(): number {
        return this.is_horizontal() ? this.area.height : this.area.width;
    }

    find_branch(entity: Entity): Node | null {
        const locate = (branch: Node): Node | null => {
            switch (branch.inner.kind) {
                case 2:
                    if (Ecs.entity_eq(branch.inner.entity, entity)) {
                        return branch;
                    }

                    break;
                case 3:
                    for (const e of branch.inner.entities) {
                        if (Ecs.entity_eq(e, entity)) {
                            return branch;
                        }
                    }
            }

            return null;
        };

        const node = locate(this.left);
        if (node) return node;

        return this.right ? locate(this.right) : null;
    }

    /** If this fork has a horizontal orientation */
    is_horizontal(): boolean {
        return Lib.Orientation.HORIZONTAL == this.orientation;
    }

    length(): number {
        return this.is_horizontal() ? this.area.width : this.area.height;
    }

    /** Replaces the association of a window in a fork with another */
    replace_window(ext: Ext, a: ShellWindow, b: ShellWindow): null | (() => void) {
        let closure = null;

        const check_right = () => {
            if (this.right) {
                const inner = this.right.inner;
                if (inner.kind === 2) {
                    closure = () => {
                        inner.entity = b.entity;
                    };
                } else if (inner.kind === 3) {
                    const idx = node.stack_find(inner, a.entity);
                    if (idx === null) {
                        closure = null;
                        return;
                    }

                    closure = () => {
                        node.stack_replace(ext, inner, b);
                        inner.entities[idx] = b.entity;
                    };
                }
            }
        };

        switch (this.left.inner.kind) {
            case 1:
                check_right();
                break;
            case 2:
                const inner = this.left.inner;
                if (Ecs.entity_eq(inner.entity, a.entity)) {
                    closure = () => {
                        inner.entity = b.entity;
                    };
                } else {
                    check_right();
                }

                break;
            case 3:
                const inner_s = this.left.inner as node.NodeStack;
                const idx = node.stack_find(inner_s, a.entity);
                if (idx !== null) {
                    const id = idx;
                    closure = () => {
                        node.stack_replace(ext, inner_s, b);
                        inner_s.entities[id] = b.entity;
                    };
                } else {
                    check_right();
                }
        }

        return closure;
    }

    /** Sets a new area for this fork */
    set_area(area: Rectangle): Rectangle {
        this.area = area;
        return this.area;
    }

    /** Sets the ratio of this fork Ensures that the ratio is never smaller or larger than the constraints. */
    set_ratio(left_length: number): Fork {
        const fork_len = this.is_horizontal() ? this.area.width : this.area.height;
        const min_split = Math.min(Math.floor(fork_len / 2), Math.max(node.MIN_TILE_SIZE, Math.round(fork_len * 0.10)));
        const clamped = Math.round(Math.max(min_split, Math.min(fork_len - min_split, left_length)));
        this.prev_length_left = clamped;
        this.length_left = clamped;
        this.constrained_length_left = null;
        return this;
    }

    /** Defines this fork as a top level fork, and records it in the forest */
    set_toplevel(tiler: Forest, entity: Entity, string: string, id: [number, number]): Fork {
        this.is_toplevel = true;
        tiler.toplevel.set(string, [entity, id]);
        return this;
    }

    /** Calculates the future arrangement of windows in this fork */
    measure(
        tiler: Forest,
        ext: Ext,
        area: Rectangle,
        record: (win: Entity, parent: Entity, area: Rectangle) => void,
        minimum_sizes = new Map<Node, node.MinimumSize>(),
    ) {
        let ratio = null;
        this.constrained_length_left = null;

        const manually_moved = ext.grab_op !== null || ext.tiler.resizing_window;
        const manually_rotated = this.orientation_changed;

        if (!this.is_toplevel) {
            if (this.orientation_changed) {
                this.orientation_changed = false;
                ratio = this.length_left / this.depth();
            } else {
                ratio = this.length_left / this.length();
            }

            this.area = this.set_area(area.clone());
        } else if (this.orientation_changed) {
            this.orientation_changed = false;
            ratio = this.length_left / this.depth();
        }

        if (ratio) {
            this.length_left = Math.round(ratio * this.length());
            if (manually_moved) this.prev_ratio = ratio;
        } else if (manually_moved) {
            this.prev_ratio = this.length_left / this.length();
        }

        if (this.right) {
            const minimums = typeof Meta.Window.prototype.get_min_size === 'function'
                ? [this.left.minimum_size(tiler, ext, minimum_sizes), this.right.minimum_size(tiler, ext, minimum_sizes)]
                : null;
            if (minimums && !manually_moved && !manually_rotated) {
                const [left, right] = minimums;
                const gap = ext.gap_inner_half * 2;
                const horizontal_fits = left.width + right.width + gap <= this.area.width &&
                    Math.max(left.height, right.height) <= this.area.height;
                const vertical_fits = left.height + right.height + gap <= this.area.height &&
                    Math.max(left.width, right.width) <= this.area.width;

                if (this.is_horizontal() ? !horizontal_fits && vertical_fits : !vertical_fits && horizontal_fits) {
                    this.orientation = this.is_horizontal() ? Lib.Orientation.VERTICAL : Lib.Orientation.HORIZONTAL;
                    this.set_ratio(this.length() / 2);
                    minimum_sizes.clear();
                }
            }

            const [l, p, startpos] = this.is_horizontal() ? [WIDTH, XPOS, this.area.x] : [HEIGHT, YPOS, this.area.y];

            const region = this.area.clone();

            const half = this.area.array[l] / 2;

            const grid_size = this.is_horizontal() ? ext.column_size : ext.row_size;

            let length;
            if (this.length_left > half - grid_size / 2 && this.length_left < half + grid_size / 2) {
                length = half;
            } else {
                const diff = (startpos + this.length_left) % grid_size;
                length = this.length_left - diff + (diff > grid_size / 2 ? grid_size : 0);
                if (length == 0) length = grid_size;
            }

            if (minimums) {
                const dimension = this.is_horizontal() ? 'width' : 'height';
                const [left, right] = minimums;
                const left_minimum = left[dimension];
                const right_minimum = right[dimension];
                const minimum_divider = left_minimum + ext.gap_inner_half;
                const maximum_divider = this.area.array[l] - right_minimum - ext.gap_inner_half;
                if (minimum_divider <= maximum_divider) {
                    const adjusted = Math.max(minimum_divider, Math.min(maximum_divider, length));
                    if (adjusted !== length) {
                        this.constrained_length_left = adjusted;
                        length = adjusted;
                    }
                }
            }
            region.array[l] = length - ext.gap_inner_half;

            this.left.measure(tiler, ext, this.entity, region, record, minimum_sizes);

            region.array[p] = region.array[p] + length + ext.gap_inner_half;
            region.array[l] = this.area.array[l] - length - ext.gap_inner_half;

            this.right.measure(tiler, ext, this.entity, region, record, minimum_sizes);
        } else {
            this.left.measure(tiler, ext, this.entity, this.area, record, minimum_sizes);
        }
    }

    migrate(ext: Ext, forest: Forest, area: Rectangle, monitor: number, workspace: number) {
        if (ext.auto_tiler && this.is_toplevel) {
            const primary = get_primary_monitor_index() === monitor;

            this.monitor = monitor;
            this.workspace = workspace;
            this.on_primary_display = primary;

            const blocked = [];
            const smart_gapped = ext.settings.smart_gaps() && this.right === null;
            this.smart_gapped = smart_gapped;

            forest.toplevel.set(forest.string_reps.get(this.entity) as string, [this.entity, [monitor, workspace]]);

            for (const child of forest.iter(this.entity)) {
                switch (child.inner.kind) {
                    case 1:
                        const cfork = forest.forks.get(child.inner.entity);
                        if (!cfork) continue;
                        cfork.workspace = workspace;
                        cfork.monitor = monitor;
                        cfork.on_primary_display = primary;
                        break;
                    case 2:
                        const window = ext.windows.get(child.inner.entity);
                        if (window) {
                            ext.size_signals_block(window);
                            window.reassignment = false;
                            window.known_workspace = workspace;
                            window.smart_gapped = smart_gapped;
                            window.meta.change_workspace_by_index(workspace, true);
                            ext.monitors.insert(window.entity, [monitor, workspace]);
                            blocked.push(window);
                        }
                        break;
                    case 3:
                        const stack = ext.auto_tiler.forest.stacks.get(child.inner.idx);
                        if (stack) {
                            stack.workspace = workspace;
                            stack.monitor = monitor;
                        }

                        for (const entity of child.inner.entities) {
                            const window = ext.windows.get(entity);

                            if (window) {
                                ext.size_signals_block(window);
                                window.known_workspace = workspace;
                                window.smart_gapped = smart_gapped;
                                window.meta.change_workspace_by_index(workspace, true);
                                ext.monitors.insert(window.entity, [monitor, workspace]);
                                blocked.push(window);
                            }
                        }
                }
            }

            area = area.clone();

            if (!smart_gapped) {
                area.x += ext.gap_outer;
                area.y += ext.gap_top;
                area.width -= ext.gap_outer * 2;
                area.height -= ext.gap_outer + ext.gap_top;
            }

            this.set_area(area);
            this.length_left = Math.round(this.prev_ratio * this.length());
            this.measure(forest, ext, area, forest.on_record());
            forest.arrange(ext, workspace, true);

            for (const window of blocked) {
                ext.size_signals_unblock(window);
            }
        }
    }

    rebalance_orientation() {
        this.set_orientation(
            this.area.height > this.area.width ? Lib.Orientation.VERTICAL : Lib.Orientation.HORIZONTAL,
        );
    }

    set_orientation(o: Lib.Orientation) {
        if (o !== this.orientation) {
            this.orientation = o;
            this.orientation_changed = true;
        }
    }

    /** Swaps the left branch with the right branch, if there is a right branch */
    swap_branches() {
        if (this.right) {
            const temp = this.left;
            this.left = this.right;
            this.right = temp;
        }
    }

    /** Toggles the orientation of this fork */
    toggle_orientation() {
        this.orientation =
            Lib.Orientation.HORIZONTAL === this.orientation ? Lib.Orientation.VERTICAL : Lib.Orientation.HORIZONTAL;

        this.orientation_changed = true;
        if (this.n_toggled === 1) {
            if (this.right) {
                const tmp = this.right;
                this.right = this.left;
                this.left = tmp;
            }
            this.n_toggled = 0;
        } else {
            this.n_toggled += 1;
        }
    }
}
