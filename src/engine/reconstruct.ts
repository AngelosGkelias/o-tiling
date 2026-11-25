import * as lib from '../utils/lib.js';
import * as log from '../utils/log.js';
import * as node from './node.js';
import * as stack from './stack.js';

import type { AutoTiler } from './auto_tiler.js';
import type { Entity } from '../core/ecs.js';
import type { Ext } from '../extension.js';
import { Rectangle } from '../utils/rectangle.js';
import type { ShellWindow } from '../window/window.js';

const { Stack } = stack;

type Subtree =
    | { kind: 'window'; window: ShellWindow }
    | { kind: 'stack'; windows: ShellWindow[] }
    | {
          kind: 'split';
          orientation: lib.Orientation;
          area: Rectangle;
          split: number;
          left: Subtree;
          right: Subtree;
      };

/** Reconstruct a tiling layout for all windows on a single [monitor, workspace] using BSP tree inspection. */
export function reconstruct_workspace(
    tiler: AutoTiler,
    ext: Ext,
    monitor: number,
    workspace: number,
    windows: ShellWindow[],
) {
    if (windows.length === 0) return;

    const tree_workspace = ext.should_ignore_workspace(monitor) ? 0 : workspace;

    if (windows.length === 1) {
        windows[0].known_workspace = tree_workspace;
        tiler.attach_to_monitor(ext, windows[0], [monitor, tree_workspace], ext.settings.smart_gaps());
        return;
    }

    for (const window of windows) {
        window.known_workspace = tree_workspace;
    }

    const work_area = ext.monitor_work_area(monitor);
    const area = work_area.clone();
    area.x += ext.gap_outer;
    area.y += ext.gap_top;
    area.width -= ext.gap_outer * 2;
    area.height -= ext.gap_outer + ext.gap_top;

    // Plan the whole tree before touching the forest, so an unsplittable layout
    // cannot leave orphan forks or half-attached windows behind.
    const plan = plan_subtree(ext, windows, area);

    if (!plan) {
        log.warn(
            `BSP reconstruction: no clean split found for ${windows.length} windows, falling back to sequential tiling`,
        );
        for (const win of windows) {
            tiler.auto_tile(ext, win, true);
        }
        return;
    }

    if (plan.kind === 'split') {
        const root_node = build_subtree(tiler, ext, plan, monitor, tree_workspace);
        if (!root_node || root_node.inner.kind !== node.NodeKind.FORK) return;

        const root_fork_entity = root_node.inner.entity;
        const root_fork = tiler.forest.forks.get(root_fork_entity);
        if (root_fork) {
            root_fork.is_toplevel = true;
            tiler.forest.toplevel.set(`${root_fork_entity}`, [root_fork_entity, [monitor, tree_workspace]]);
        }
        return;
    }

    const smart_gapped = ext.settings.smart_gaps();
    const root_area = smart_gapped ? work_area : area;
    const branch = build_subtree(tiler, ext, plan, monitor, tree_workspace);
    if (!branch) return;

    const [fork_entity, fork] = tiler.forest.create_fork(branch, null, root_area.clone(), tree_workspace, monitor);
    fork.is_toplevel = true;
    fork.smart_gapped = smart_gapped;
    tiler.forest.toplevel.set(`${fork_entity}`, [fork_entity, [monitor, tree_workspace]]);

    for (const window of windows) {
        window.smart_gapped = smart_gapped;
    }

    link_children(ext, tiler, fork_entity, branch);
}

function populate_stack_tabs(
    tiler: AutoTiler,
    ext: Ext,
    inner: node.NodeStack,
    primary: ShellWindow,
) {
    inner.rect = primary.rect();
    tiler.update_stack(ext, inner);
}

function plan_subtree(ext: Ext, windows: ShellWindow[], area: Rectangle): Subtree | null {
    if (windows.length === 0) return null;

    if (windows.length === 1) {
        return { kind: 'window', window: windows[0] };
    }

    const tolerance = 5 * ext.dpi;
    const first_rect = windows[0].rect();
    const is_stacked = windows.every(w => {
        const r = w.rect();
        return (
            Math.abs(r.x - first_rect.x) <= tolerance &&
            Math.abs(r.y - first_rect.y) <= tolerance &&
            Math.abs(r.width - first_rect.width) <= tolerance &&
            Math.abs(r.height - first_rect.height) <= tolerance
        );
    });

    if (is_stacked) {
        return { kind: 'stack', windows };
    }

    // Try a horizontal split (left/right groups)
    const sorted_x = [...windows].sort((a, b) => {
        const ra = a.meta.get_frame_rect();
        const rb = b.meta.get_frame_rect();
        return ra.x + ra.width / 2 - (rb.x + rb.width / 2);
    });

    for (let i = 0; i < sorted_x.length - 1; i++) {
        const left_group = sorted_x.slice(0, i + 1);
        const right_group = sorted_x.slice(i + 1);

        const max_right = Math.max(...left_group.map(w => {
            const r = w.meta.get_frame_rect();
            return r.x + r.width;
        }));
        const min_left = Math.min(...right_group.map(w => w.meta.get_frame_rect().x));

        if (max_right <= min_left + tolerance) {
            const split = (max_right + min_left) / 2;
            if (split <= area.x || split >= area.x + area.width) continue;

            const area_left = area.clone();
            area_left.width = split - area.x;

            const area_right = area.clone();
            area_right.x = split;
            area_right.width = area.x + area.width - split;

            const left = plan_subtree(ext, left_group, area_left);
            const right = plan_subtree(ext, right_group, area_right);

            if (left && right) {
                return { kind: 'split', orientation: lib.Orientation.HORIZONTAL, area, split, left, right };
            }
        }
    }

    // Try a vertical split (top/bottom groups)
    const sorted_y = [...windows].sort((a, b) => {
        const ra = a.meta.get_frame_rect();
        const rb = b.meta.get_frame_rect();
        return ra.y + ra.height / 2 - (rb.y + rb.height / 2);
    });

    for (let i = 0; i < sorted_y.length - 1; i++) {
        const top_group = sorted_y.slice(0, i + 1);
        const bottom_group = sorted_y.slice(i + 1);

        const max_bottom = Math.max(...top_group.map(w => {
            const r = w.meta.get_frame_rect();
            return r.y + r.height;
        }));
        const min_top = Math.min(...bottom_group.map(w => w.meta.get_frame_rect().y));

        if (max_bottom <= min_top + tolerance) {
            const split = (max_bottom + min_top) / 2;
            if (split <= area.y || split >= area.y + area.height) continue;

            const area_top = area.clone();
            area_top.height = split - area.y;

            const area_bottom = area.clone();
            area_bottom.y = split;
            area_bottom.height = area.y + area.height - split;

            const top = plan_subtree(ext, top_group, area_top);
            const bottom = plan_subtree(ext, bottom_group, area_bottom);

            if (top && bottom) {
                return { kind: 'split', orientation: lib.Orientation.VERTICAL, area, split, left: top, right: bottom };
            }
        }
    }

    return null;
}

function build_subtree(
    tiler: AutoTiler,
    ext: Ext,
    plan: Subtree,
    monitor: number,
    workspace: number,
): node.Node | null {
    switch (plan.kind) {
        case 'window':
            return node.Node.window(plan.window.entity);
        case 'stack': {
            const primary = plan.windows[0];
            const stack_idx = tiler.forest.stacks.insert(new Stack(ext, primary.entity, workspace, monitor));
            const stack_node = node.Node.stacked(primary.entity, stack_idx);
            const inner = stack_node.inner as node.NodeStack;
            for (let i = 1; i < plan.windows.length; i++) {
                inner.entities.push(plan.windows[i].entity);
            }

            populate_stack_tabs(tiler, ext, inner, primary);
            return stack_node;
        }
        case 'split': {
            const left = build_subtree(tiler, ext, plan.left, monitor, workspace);
            const right = build_subtree(tiler, ext, plan.right, monitor, workspace);
            if (!left || !right) return null;

            const [fork_entity, fork] = tiler.forest.create_fork(left, right, plan.area, workspace, monitor);
            fork.orientation = plan.orientation;
            fork.set_ratio(
                plan.orientation === lib.Orientation.HORIZONTAL ? plan.split - plan.area.x : plan.split - plan.area.y,
            );
            fork.prev_ratio = fork.length_left / fork.length();
            link_children(ext, tiler, fork_entity, left, right);
            return node.Node.fork(fork_entity);
        }
    }
}

function link_children(
    ext: Ext,
    tiler: AutoTiler,
    fork_entity: Entity,
    ...children: node.Node[]
) {
    for (const child of children) {
        switch (child.inner.kind) {
            case 1:
                tiler.forest.parents.insert(child.inner.entity, fork_entity);
                break;
            case 2:
                ext.on_tile_attach(fork_entity, child.inner.entity);
                break;
            case 3:
                for (const ent of child.inner.entities) {
                    ext.on_tile_attach(fork_entity, ent);
                }
                break;
        }
    }
}
