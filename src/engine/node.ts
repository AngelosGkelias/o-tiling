import * as Ecs from '../core/ecs.js';

import type { Forest } from './forest.js';
import type { Entity } from '../core/ecs.js';
import type { Ext } from '../extension.js';
import type { Rectangle } from '../utils/rectangle.js';
import type { Stack } from './stack.js';
import { TAB_HEIGHT } from './stack.js';
import { ShellWindow } from '../window/window.js';
import Mtk from 'gi://Mtk';

export interface MinimumSize {
    width: number;
    height: number;
}

/** A node is either a fork a window */
export enum NodeKind {
    FORK = 1,
    WINDOW = 2,
    STACK = 3,
}

/** Fetch the string representation of this value */
function node_variant_as_string(value: NodeKind): string {
    return value == NodeKind.FORK ? 'NodeVariant::Fork' : 'NodeVariant::Window';
}

/** Identifies this node as a fork */
export interface NodeFork {
    kind: 1;
    entity: Entity;
}

/** Identifies this node as a window */
export interface NodeWindow {
    kind: 2;
    entity: Entity;
}

export interface NodeStack {
    kind: 3;
    idx: number;
    entities: Array<Entity>;
    rect: Rectangle | null;
}

export const MIN_TILE_SIZE = 32;

function stack_detach(node: NodeStack, stack: Stack, idx: number) {
    node.entities.splice(idx, 1);
    stack.remove_by_pos(idx);
}

export function stack_find(node: NodeStack, entity: Entity): null | number {
    let idx = 0;
    while (idx < node.entities.length) {
        if (Ecs.entity_eq(entity, node.entities[idx])) {
            return idx;
        }
        idx += 1;
    }

    return null;
}

/** Move the window in a stack to the left, and detach if it it as the end. */
export function stack_move_left(ext: Ext, forest: Forest, node: NodeStack, entity: Entity): boolean {
    const stack = forest.stacks.get(node.idx);
    if (!stack) return false;

    let idx = 0;
    for (const cmp of node.entities) {
        if (Ecs.entity_eq(cmp, entity)) {
            if (idx === 0) {
                // Remove the window from the stack
                stack_detach(node, stack, 0);
                return false;
            } else {
                // Swap tabs in the stack
                stack_swap(node, stack, idx, idx - 1);
                ext.auto_tiler?.update_stack(ext, node);
                return true;
            }
        }

        idx += 1;
    }

    return false;
}

/** Move the window in a stack to the right, and detach if it is at the end. */
export function stack_move_right(ext: Ext, forest: Forest, node: NodeStack, entity: Entity): boolean {
    const stack = forest.stacks.get(node.idx);
    if (!stack) return false;

    let moved = false;
    let idx = 0;
    const max = node.entities.length - 1;
    for (const cmp of node.entities) {
        if (Ecs.entity_eq(cmp, entity)) {
            if (idx === max) {
                stack_detach(node, stack, idx);
                moved = false;
            } else {
                stack_swap(node, stack, idx, idx + 1);
                ext.auto_tiler?.update_stack(ext, node);
                moved = true;
            }
            break;
        }

        idx += 1;
    }

    return moved;
}

export function stack_replace(ext: Ext, node: NodeStack, window: ShellWindow) {
    if (!ext.auto_tiler) return;

    const stack = ext.auto_tiler.forest.stacks.get(node.idx);
    if (!stack) return;

    stack.replace(window);
}

/** Removes a window from a stack */
export function stack_remove(forest: Forest, node: NodeStack, entity: Entity): null | number {
    const stack = forest.stacks.get(node.idx);
    if (!stack) return null;
    const idx = stack.remove_tab(entity);
    if (idx !== null) node.entities.splice(idx, 1);
    return idx;
}

function stack_swap(node: NodeStack, stack: Stack, from: number, to: number) {
    const tmp = node.entities[from];
    node.entities[from] = node.entities[to];
    node.entities[to] = tmp;
    if (stack.active_id === from) stack.active_id = to;
    else if (stack.active_id === to) stack.active_id = from;
}

export type NodeADT = NodeFork | NodeWindow | NodeStack;

/** A tiling node may either refer to a window entity, or another fork entity */
export class Node {
    /** The actual data for this node */
    inner: NodeADT;

    constructor(inner: NodeADT) {
        this.inner = inner;
    }

    /** Create a fork variant of a `Node` */
    static fork(entity: Entity): Node {
        return new Node({ kind: NodeKind.FORK, entity });
    }

    /** Create the window variant of a `Node` */
    static window(entity: Entity): Node {
        return new Node({ kind: NodeKind.WINDOW, entity });
    }

    static stacked(window: Entity, idx: number): Node {
        const node = new Node({
            kind: NodeKind.STACK,
            entities: [window],
            idx,
            rect: null,
        });

        return node;
    }

    /** Generates a string representation of the this value. */
    display(fmt: string): string {
        fmt += `{\n    kind: ${node_variant_as_string(this.inner.kind)},\n    `;

        switch (this.inner.kind) {
            // Fork + Window
            case 1:
            case 2:
                fmt += `entity: (${this.inner.entity})\n  }`;
                return fmt;
            // Stack
            case 3:
                fmt += `entities: ${this.inner.entities}\n  }`;
                return fmt;
        }
    }

    /** Check if the entity exists as a child of this stack */
    is_in_stack(entity: Entity): boolean {
        if (this.inner.kind === 3) {
            for (const compare of this.inner.entities) {
                if (Ecs.entity_eq(entity, compare)) return true;
            }
        }

        return false;
    }

    /** Asks if this fork is the fork we are looking for */
    is_fork(entity: Entity): boolean {
        return this.inner.kind === 1 && Ecs.entity_eq(this.inner.entity, entity);
    }

    /** Asks if this window is the window we are looking for */
    is_window(entity: Entity): boolean {
        return this.inner.kind === 2 && Ecs.entity_eq(this.inner.entity, entity);
    }

    minimum_size(tiler: Forest, ext: Ext, cached: Map<Node, MinimumSize>): MinimumSize {
        const existing = cached.get(this);
        if (existing) return existing;

        const minimum = { width: MIN_TILE_SIZE, height: MIN_TILE_SIZE };
        if (this.inner.kind === NodeKind.FORK) {
            const fork = tiler.forks.get(this.inner.entity);
            if (fork) {
                const left = fork.left.minimum_size(tiler, ext, cached);
                const right = fork.right?.minimum_size(tiler, ext, cached);
                minimum.width = left.width;
                minimum.height = left.height;
                if (right) {
                    const gap = 2 * ext.gap_inner_half;
                    if (fork.is_horizontal()) {
                        minimum.width += right.width + gap;
                        minimum.height = Math.max(left.height, right.height);
                    } else {
                        minimum.width = Math.max(left.width, right.width);
                        minimum.height += right.height + gap;
                    }
                }
            }
        } else if (this.inner.kind === NodeKind.WINDOW) {
            const meta = ext.windows.get(this.inner.entity)?.meta;
            if (meta) {
                const [known, width, height] = meta.get_min_size();
                if (known) {
                    const frame = meta.client_rect_to_frame_rect(new Mtk.Rectangle({ x: 0, y: 0, width, height }));
                    minimum.width = Math.max(minimum.width, frame.width);
                    minimum.height = Math.max(minimum.height, frame.height);
                }
            }
        } else {
            for (const entity of this.inner.entities) {
                const meta = ext.windows.get(entity)?.meta;
                if (!meta) continue;
                const [known, width, height] = meta.get_min_size();
                if (!known) continue;
                const frame = meta.client_rect_to_frame_rect(new Mtk.Rectangle({ x: 0, y: 0, width, height }));
                minimum.width = Math.max(minimum.width, frame.width);
                minimum.height = Math.max(minimum.height, frame.height);
            }
            minimum.height += TAB_HEIGHT * ext.dpi;
        }
        cached.set(this, minimum);
        return minimum;
    }

    /** Calculates the future arrangement of windows in this node */
    measure(
        tiler: Forest,
        ext: Ext,
        parent: Entity,
        area: Rectangle,
        record: (win: Entity, parent: Entity, area: Rectangle) => void,
        minimum_sizes: Map<Node, MinimumSize>,
    ) {
        switch (this.inner.kind) {
            // Fork
            case 1:
                const fork = tiler.forks.get(this.inner.entity);
                if (fork && typeof record === 'function') {
                    fork.measure(tiler, ext, area, record, minimum_sizes);
                }

                break;
            // Window
            case 2:
                record(this.inner.entity, parent, area.clone());
                break;
            // Stack
            case 3:
                const tab_height = TAB_HEIGHT * ext.dpi;

                this.inner.rect = area.clone();
                this.inner.rect.y += tab_height;
                this.inner.rect.height -= tab_height;

                for (const entity of this.inner.entities) {
                    record(entity, parent, this.inner.rect);
                }

                if (ext.auto_tiler) {
                    ext.auto_tiler.forest.stack_updates.push([this.inner, parent]);
                }
        }
    }
}
