import type { Ext } from '../extension.js';
import type { Entity } from '../core/ecs.js';
import { Fork } from './fork.js';
import * as Node from './node.js';
import { Rectangle } from '../utils/rectangle.js';
import * as Lib from '../utils/lib.js';

export enum PresetType {
    COLUMNS = 'columns',
    STACKED = 'stacked',
    GRID = 'grid',
    SPIRAL = 'spiral',
}

export function preset_windows(ext: Ext, workspace: number, monitor: number) {
    const tiler = ext.auto_tiler;
    if (!tiler) return [];

    const tree_workspace = ext.should_ignore_workspace(monitor) ? 0 : workspace;
    const toplevel = tiler.forest.find_toplevel([monitor, tree_workspace]);
    if (!toplevel) return [];

    const result = [];
    for (const node of tiler.forest.iter(toplevel)) {
        if (node.inner.kind === 2) {
            const w = ext.windows.get(node.inner.entity);
            if (w) result.push(w);
        } else if (node.inner.kind === 3) {
            for (const entity of node.inner.entities) {
                const w = ext.windows.get(entity);
                if (w) result.push(w);
            }
        }
    }
    return result;
}

export function apply_preset(ext: Ext, preset: PresetType, workspace: number, monitor: number) {
    const tiler = ext.auto_tiler;
    if (!tiler) return;

    const forest = tiler.forest;
    const tree_workspace = ext.should_ignore_workspace(monitor) ? 0 : workspace;
    const ws_windows = preset_windows(ext, workspace, monitor);
    if (ws_windows.length < 2) return;

    // Sort by their current coordinates to keep ordering stable (cache rects once).
    const rect_map = new Map(ws_windows.map(w => [w, w.meta.get_frame_rect()]));
    ws_windows.sort((a, b) => {
        const ra = rect_map.get(a)!;
        const rb = rect_map.get(b)!;
        return ra.x - rb.x || ra.y - rb.y;
    });

    // 1. Tear down the existing workspace toplevel tree in one pass instead of N incremental reflows.
    const old_toplevel = forest.find_toplevel([monitor, tree_workspace]);
    if (old_toplevel) {
        const forks_to_delete: Array<Entity> = [old_toplevel];
        for (const node of forest.iter(old_toplevel)) {
            if (node.inner.kind === 1) {
                forks_to_delete.push(node.inner.entity);
            } else if (node.inner.kind === 3) {
                forest.stacks.remove(node.inner.idx)?.destroy();
            }
        }
        for (const [key, [, [m, w]]] of forest.toplevel) {
            if (m === monitor && w === tree_workspace) {
                forest.toplevel.delete(key);
            }
        }
        for (const fork_entity of forks_to_delete) {
            forest.delete_entity(fork_entity);
        }
    }

    for (const win of ws_windows) {
        tiler.attached.remove(win.entity);
        win.stack = null;
        win.smart_gapped = false;
        win.known_workspace = tree_workspace;
        (win.meta.get_compositor_private() as any)?.show();
    }

    const area = ext.monitor_work_area(monitor);
    area.x += ext.gap_outer;
    area.y += ext.gap_top;
    area.width -= ext.gap_outer * 2;
    area.height -= ext.gap_outer + ext.gap_top;

    const entities = ws_windows.map(w => w.entity);

    // 2. Build the preset tree topology
    const [toplevel_entity, toplevel_fork] = build_topology(forest, preset, entities, area, tree_workspace, monitor);

    // 3. Mark toplevel and set parents for all sub-forks
    if (toplevel_fork) {
        const sid = `${toplevel_entity}`;
        forest.string_reps.insert(toplevel_entity, sid);
        toplevel_fork.set_toplevel(forest, toplevel_entity, sid, [monitor, tree_workspace]);

        // Register each window with its parent fork
        register_parents(forest, tiler.attached, toplevel_entity, toplevel_fork);

        // 4. Measure and Tile once
        forest.tile(ext, toplevel_fork, area);
    }
}

function register_parents(forest: any, attached: any, fork_entity: Entity, fork: Fork) {
    // Left branch
    if (fork.left.inner.kind === 1) {
        const left_fork = forest.forks.get(fork.left.inner.entity);
        if (left_fork) {
            forest.parents.insert(left_fork.entity, fork_entity);
            register_parents(forest, attached, left_fork.entity, left_fork);
        }
    } else if (fork.left.inner.kind === 2) {
        attached.insert(fork.left.inner.entity, fork_entity);
        forest.on_attach(fork_entity, fork.left.inner.entity);
    }

    // Right branch
    if (fork.right) {
        if (fork.right.inner.kind === 1) {
            const right_fork = forest.forks.get(fork.right.inner.entity);
            if (right_fork) {
                forest.parents.insert(right_fork.entity, fork_entity);
                register_parents(forest, attached, right_fork.entity, right_fork);
            }
        } else if (fork.right.inner.kind === 2) {
            attached.insert(fork.right.inner.entity, fork_entity);
            forest.on_attach(fork_entity, fork.right.inner.entity);
        }
    }
}

function build_topology(
    forest: any,
    preset: PresetType,
    entities: Array<Entity>,
    area: Rectangle,
    workspace: number,
    monitor: number
): [Entity, Fork] {
    if (entities.length === 2) {
        // Base case: 2 windows always split
        const left = Node.Node.window(entities[0]);
        const right = Node.Node.window(entities[1]);
        const orient = preset === PresetType.STACKED ? Lib.Orientation.VERTICAL : Lib.Orientation.HORIZONTAL;
        const [entity, fork] = forest.create_fork(left, right, area.clone(), workspace, monitor);
        fork.set_orientation(orient);
        return [entity, fork];
    }

    if (preset === PresetType.COLUMNS) {
        // Split HORIZONTAL recursively
        const left = Node.Node.window(entities[0]);
        const sub_area = area.clone();
        sub_area.width = (area.width * (entities.length - 1)) / entities.length;
        const [right_entity, _fork] = build_topology(forest, preset, entities.slice(1), sub_area, workspace, monitor);
        const right = Node.Node.fork(right_entity);
        const [entity, fork] = forest.create_fork(left, right, area.clone(), workspace, monitor);
        fork.set_orientation(Lib.Orientation.HORIZONTAL);
        return [entity, fork];
    }

    if (preset === PresetType.STACKED) {
        // Split VERTICAL recursively
        const left = Node.Node.window(entities[0]);
        const sub_area = area.clone();
        sub_area.height = (area.height * (entities.length - 1)) / entities.length;
        const [right_entity, _fork] = build_topology(forest, preset, entities.slice(1), sub_area, workspace, monitor);
        const right = Node.Node.fork(right_entity);
        const [entity, fork] = forest.create_fork(left, right, area.clone(), workspace, monitor);
        fork.set_orientation(Lib.Orientation.VERTICAL);
        return [entity, fork];
    }

    if (preset === PresetType.SPIRAL) {
        // Alternating orientations recursively
        const left = Node.Node.window(entities[0]);
        const sub_area = area.clone();
        const orient = entities.length % 2 === 0 ? Lib.Orientation.HORIZONTAL : Lib.Orientation.VERTICAL;
        if (orient === Lib.Orientation.HORIZONTAL) {
            sub_area.width = area.width / 2;
        } else {
            sub_area.height = area.height / 2;
        }
        const [right_entity, _fork] = build_topology(forest, preset, entities.slice(1), sub_area, workspace, monitor);
        const right = Node.Node.fork(right_entity);
        const [entity, fork] = forest.create_fork(left, right, area.clone(), workspace, monitor);
        fork.set_orientation(orient);
        return [entity, fork];
    }

    // PresetType.GRID Dynamic Grid layout for 3 to 6 windows
    const len = entities.length;
    if (len === 3) {
        // 1 left (main), 2 right (vertical split)
        const left = Node.Node.window(entities[0]);
        const sub_area = area.clone();
        sub_area.width = area.width / 2;
        const [right_entity, _fork] = build_topology(forest, PresetType.STACKED, entities.slice(1), sub_area, workspace, monitor);
        const right = Node.Node.fork(right_entity);
        const [entity, fork] = forest.create_fork(left, right, area.clone(), workspace, monitor);
        fork.set_orientation(Lib.Orientation.HORIZONTAL);
        return [entity, fork];
    } else if (len === 4) {
        // 2x2 grid Split horizontal, then split both left and right vertically
        const sub_area_l = area.clone();
        sub_area_l.width = area.width / 2;
        const [left_entity, _lfork] = build_topology(forest, PresetType.STACKED, entities.slice(0, 2), sub_area_l, workspace, monitor);
        const left = Node.Node.fork(left_entity);

        const sub_area_r = area.clone();
        sub_area_r.width = area.width / 2;
        const [right_entity, _rfork] = build_topology(forest, PresetType.STACKED, entities.slice(2, 4), sub_area_r, workspace, monitor);
        const right = Node.Node.fork(right_entity);

        const [entity, fork] = forest.create_fork(left, right, area.clone(), workspace, monitor);
        fork.set_orientation(Lib.Orientation.HORIZONTAL);
        return [entity, fork];
    } else if (len === 5) {
        // 2 left (vertical split), 3 right (grid or stacked)
        const sub_area_l = area.clone();
        sub_area_l.width = area.width / 2;
        const [left_entity, _lfork] = build_topology(forest, PresetType.STACKED, entities.slice(0, 2), sub_area_l, workspace, monitor);
        const left = Node.Node.fork(left_entity);

        const sub_area_r = area.clone();
        sub_area_r.width = area.width / 2;
        const [right_entity, _rfork] = build_topology(forest, PresetType.STACKED, entities.slice(2, 5), sub_area_r, workspace, monitor);
        const right = Node.Node.fork(right_entity);

        const [entity, fork] = forest.create_fork(left, right, area.clone(), workspace, monitor);
        fork.set_orientation(Lib.Orientation.HORIZONTAL);
        return [entity, fork];
    } else {
        // len === 6: 3 left (vertical), 3 right (vertical)
        const sub_area_l = area.clone();
        sub_area_l.width = area.width / 2;
        const [left_entity, _lfork] = build_topology(forest, PresetType.STACKED, entities.slice(0, 3), sub_area_l, workspace, monitor);
        const left = Node.Node.fork(left_entity);

        const sub_area_r = area.clone();
        sub_area_r.width = area.width / 2;
        const [right_entity, _rfork] = build_topology(forest, PresetType.STACKED, entities.slice(3, 6), sub_area_r, workspace, monitor);
        const right = Node.Node.fork(right_entity);

        const [entity, fork] = forest.create_fork(left, right, area.clone(), workspace, monitor);
        fork.set_orientation(Lib.Orientation.HORIZONTAL);
        return [entity, fork];
    }
}
