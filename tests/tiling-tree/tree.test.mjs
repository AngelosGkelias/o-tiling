// Run after compiling the engine to a throwaway directory:
//   pnpm exec tsc --ignoreConfig --noCheck --target ES2022 --module NodeNext \
//     --moduleResolution NodeNext --skipLibCheck --outDir /tmp/o-tiling-tree-test \
//     src/ambient.d.ts src/stubs.d.ts src/engine/auto_tiler.ts src/engine/forest.ts \
//     src/engine/fork.ts src/engine/node.ts src/engine/presets.ts src/engine/reconstruct.ts
//   TILING_OUT=/tmp/o-tiling-tree-test node --experimental-loader ./tests/tiling-tree/loader.mjs \
//     ./tests/tiling-tree/tree.test.mjs
// (or point TILING_OUT at a dist/ built with `pnpm run build`)
import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

globalThis.global = globalThis;
globalThis.global.display = { connect: () => 1, disconnect() {}, get_primary_monitor: () => 0 };
globalThis.global.window_group = { add_child() {} };

const out = process.env.TILING_OUT ?? new URL('../../dist', import.meta.url).pathname;
const load = path => import(pathToFileURL(`${out}/${path}`).href);

const { AutoTiler } = await load('engine/auto_tiler.js');
const { Forest } = await load('engine/forest.js');
const node = await load('engine/node.js');
const { Node, NodeKind } = node;
const reconstruct = await load('engine/reconstruct.js');
const presets = await load('engine/presets.js');
const { Storage } = await load('core/ecs.js');
const { Rectangle } = await load('utils/rectangle.js');

function fake_window(entity, rect, options = {}) {
    const frame = { x: rect[0], y: rect[1], width: rect[2], height: rect[3] };
    const min = options.min ?? null;

    return {
        entity,
        meta: {
            get_frame_rect: () => ({ ...frame }),
            get_min_size: () => [min !== null, min?.width ?? 0, min?.height ?? 0],
            client_rect_to_frame_rect: () => ({ x: 0, y: 0, width: min?.width ?? 0, height: min?.height ?? 0 }),
            get_compositor_private: () => null,
            change_workspace_by_index: () => {},
        },
        stack: null,
        smart_gapped: options.smart_gapped ?? false,
        ignore_detach: false,
        known_workspace: options.workspace ?? 0,
        reassignment: false,
        is_tilable: () => true,
        rect: () => new Rectangle([frame.x, frame.y, frame.width, frame.height]),
    };
}

function setup({ windows = [], area = [0, 0, 1000, 800], smart_gaps = false, gap_outer = 0, gap_top = 0 } = {}) {
    const window_storage = new Storage();
    for (const window of windows) window_storage.insert(window.entity, window);

    const attached = new Storage();
    const forest = new Forest()
        .connect_on_attach((parent, child) => attached.insert(child, parent))
        .connect_on_detach(() => {});

    const ext = {
        windows: window_storage,
        monitors: new Storage(),
        auto_tiler: null,
        dpi: 1,
        gap_outer,
        gap_top,
        gap_inner_half: 0,
        column_size: 1,
        row_size: 1,
        grab_op: null,
        tiler: { resizing_window: false },
        settings: { smart_gaps: () => smart_gaps, new_window_placement: () => 'focused' },
        monitor_work_area: () => new Rectangle([...area]),
        should_ignore_workspace: monitor => monitor !== 0,
        focus_window: () => null,
        previously_focused: () => null,
        size_signals_block: () => {},
        size_signals_unblock: () => {},
        on_tile_attach: (entity, window) => {
            if (!attached.contains(window)) attached.insert(window, entity);
        },
    };

    return { ext, forest, attached };
}

function make_tiler(ext, forest, attached, auto_tiled = []) {
    const tiler = {
        forest,
        attached,
        auto_tiled,
        auto_tile: (_ext, window) => auto_tiled.push(window.entity),
        update_stack: () => {},
        attach_to_monitor: (ext, window, id) => {
            const area = ext.monitor_work_area(id[0]);
            const [entity, fork] = forest.create_toplevel(window.entity, area, id);
            fork.smart_gapped = ext.settings.smart_gaps();
            window.smart_gapped = fork.smart_gapped;
            window.known_workspace = id[1];
            forest.on_attach(entity, window.entity);
        },
        detach_window: (ext, entity) => {
            attached.take_with(entity, prev => forest.detach(ext, prev, entity));
        },
    };

    ext.auto_tiler = tiler;
    return tiler;
}

function windows_in(forest, root) {
    const entities = [];
    for (const child of forest.iter(root, NodeKind.WINDOW)) {
        if (child.inner.kind === NodeKind.WINDOW) entities.push(child.inner.entity);
    }
    return entities;
}

test('minimum sizes constrain a split without losing the preferred divider', () => {
    const a = fake_window([0, 0], [0, 0, 0, 0], { min: { width: 600, height: 10 } });
    const b = fake_window([1, 0], [0, 0, 0, 0], { min: { width: 100, height: 10 } });
    const { ext, forest } = setup({ windows: [a, b] });

    const area = new Rectangle([0, 0, 1000, 500]);
    const [, fork] = forest.create_fork(Node.window(a.entity), Node.window(b.entity), area.clone(), 0, 0);

    const first = [];
    fork.measure(forest, ext, area.clone(), (_entity, _parent, rect) => first.push(rect.width));

    assert.deepEqual(first, [600, 400]);
    assert.equal(fork.length_left, 500, 'the preferred divider must not be overwritten by the constraint');

    a.meta.get_min_size = () => [true, 100, 10];
    a.meta.client_rect_to_frame_rect = () => ({ x: 0, y: 0, width: 100, height: 10 });

    const second = [];
    fork.measure(forest, ext, area.clone(), (_entity, _parent, rect) => second.push(rect.width));

    assert.deepEqual(second, [500, 500], 'the split must return to the preferred divider once it fits');
});

test('a split uses the other axis when only that direction fits both minimums', () => {
    const a = fake_window([0, 0], [0, 0, 0, 0], { min: { width: 500, height: 100 } });
    const b = fake_window([1, 0], [0, 0, 0, 0], { min: { width: 640, height: 540 } });
    const { ext, forest } = setup({ windows: [a, b] });
    ext.gap_inner_half = 8;

    const area = new Rectangle([16, 48, 992, 736]);
    const [, fork] = forest.create_fork(Node.window(a.entity), Node.window(b.entity), area.clone(), 0, 0);
    const tiles = [];
    fork.measure(forest, ext, area, (_entity, _parent, rect) => tiles.push(rect));

    assert.equal(fork.is_horizontal(), false);
    assert.equal(tiles[0].width, 992);
    assert.equal(tiles[1].width, 992);
    assert.ok(tiles[0].height >= 100);
    assert.ok(tiles[1].height >= 540);
    assert.ok(tiles[0].y + tiles[0].height + 16 <= tiles[1].y);
});

test('a client with no meaningful size hint keeps the usual minimum tile size', () => {
    const large = fake_window([0, 0], [0, 0, 0, 0], { min: { width: 1000, height: 300 } });
    const flexible = fake_window([1, 0], [0, 0, 0, 0]);
    const { ext, forest } = setup({ windows: [large, flexible] });
    const area = new Rectangle([0, 0, 1001, 800]);
    const [, fork] = forest.create_fork(Node.window(large.entity), Node.window(flexible.entity), area.clone(), 0, 0);
    const tiles = [];

    fork.measure(forest, ext, area, (_entity, _parent, rect) => tiles.push(rect));

    assert.equal(fork.is_horizontal(), false);
    assert.ok(tiles[1].width >= node.MIN_TILE_SIZE && tiles[1].height >= node.MIN_TILE_SIZE);
});

test('a nested split borrows space from the ancestor when minimum sizes require it', () => {
    const a = fake_window([0, 0], [0, 0, 0, 0], { min: { width: 600, height: 10 } });
    const b = fake_window([1, 0], [0, 0, 0, 0], { min: { width: 100, height: 10 } });
    const c = fake_window([2, 0], [0, 0, 0, 0], { min: { width: 100, height: 10 } });
    const { ext, forest } = setup({ windows: [a, b, c] });
    forest.arrange = () => {};

    const [g_entity, g] = forest.create_fork(
        Node.window(a.entity),
        Node.window(b.entity),
        new Rectangle([0, 0, 500, 400]),
        0,
        0,
    );

    const [f_entity, f] = forest.create_fork(
        Node.fork(g_entity),
        Node.window(c.entity),
        new Rectangle([0, 0, 1000, 500]),
        0,
        0,
    );
    f.is_toplevel = true;
    f.length_left = 500;
    forest.parents.insert(g_entity, f_entity);
    forest.toplevel.set(`${f_entity}`, [f_entity, [0, 0]]);

    forest.tile(ext, g, g.area.clone());

    assert.equal(g.area.width, 700);
    assert.equal(f.length_left, 500, 'the preferred root divider is preserved');
    assert.equal(forest.requested.get(a.entity)?.rect.width, 600);
    assert.equal(forest.requested.get(b.entity)?.rect.width, 100);
    assert.equal(forest.requested.get(c.entity)?.rect.width, 300);
});

test('set_ratio keeps the divider valid in forks narrower than the 32px minimum', () => {
    const a = fake_window([0, 0], [0, 0, 0, 0]);
    const b = fake_window([1, 0], [0, 0, 0, 0]);
    const { ext, forest } = setup({ windows: [a, b] });

    const [, fork] = forest.create_fork(
        Node.window(a.entity),
        Node.window(b.entity),
        new Rectangle([0, 0, 20, 10]),
        0,
        0,
    );

    fork.set_ratio(10);

    assert.equal(fork.area_of_left(ext).width, 10);
    assert.equal(fork.area_of_right(ext).width, 10);
});

test('attach_fork keeps parent and window associations when it moves branches', () => {
    const a = fake_window([0, 0], [0, 0, 0, 0]);
    const b = fake_window([1, 0], [0, 0, 0, 0]);
    const c = fake_window([2, 0], [0, 0, 0, 0]);
    const d = fake_window([3, 0], [0, 0, 0, 0]);
    const { ext, forest, attached } = setup({ windows: [a, b, c, d] });

    const area = new Rectangle([0, 0, 1000, 800]);

    const [h_entity] = forest.create_fork(
        Node.window(c.entity),
        Node.window(d.entity),
        new Rectangle([500, 400, 500, 400]),
        0,
        0,
    );
    forest.on_attach(h_entity, c.entity);
    forest.on_attach(h_entity, d.entity);

    const [g_entity] = forest.create_fork(
        Node.window(b.entity),
        Node.fork(h_entity),
        new Rectangle([500, 0, 500, 800]),
        0,
        0,
    );
    forest.parents.insert(h_entity, g_entity);
    forest.on_attach(g_entity, b.entity);

    const [f_entity, f] = forest.create_toplevel(a.entity, area, [0, 0]);
    forest.on_attach(f_entity, a.entity);
    f.right = Node.fork(g_entity);
    forest.parents.insert(g_entity, f_entity);

    attached.take_with(a.entity, prev => {
        assert.deepEqual(prev, f_entity);
        assert.ok(forest.detach(ext, prev, a.entity));
    });

    // The toplevel promotes G's children: F is now left B, right H.
    assert.equal(f.left.is_window(b.entity), true);
    assert.equal(f.right?.is_fork(h_entity), true);
    assert.deepEqual(forest.parents.get(h_entity), f_entity);
    assert.deepEqual(attached.get(b.entity), f_entity);

    forest.attach_fork(ext, f, a.entity, true);

    assert.equal(f.left.is_window(a.entity), true);
    assert.equal(f.right?.inner.kind, NodeKind.FORK);

    const n_entity = f.right.inner.entity;
    const n = forest.forks.get(n_entity);
    assert.ok(n);
    assert.equal(n.left.is_window(b.entity), true);
    assert.equal(n.right?.is_fork(h_entity), true);

    assert.deepEqual(forest.parents.get(n_entity), f_entity);
    assert.deepEqual(forest.parents.get(h_entity), n_entity, 'H must move under the new fork');
    assert.deepEqual(attached.get(b.entity), n_entity, 'B must be attached to the new fork');
    assert.deepEqual(attached.get(a.entity), f_entity);
    assert.deepEqual(attached.get(c.entity), h_entity);
});

test('attach_fork removes smart gaps and insets the area when a second window arrives', () => {
    const a = fake_window([0, 0], [0, 0, 0, 0], { smart_gapped: true });
    const b = fake_window([1, 0], [0, 0, 0, 0]);
    const { ext, forest, attached } = setup({
        windows: [a, b],
        area: [0, 0, 1000, 800],
        gap_outer: 20,
        gap_top: 20,
    });

    const [f_entity, f] = forest.create_toplevel(a.entity, new Rectangle([0, 0, 1000, 800]), [0, 0]);
    forest.on_attach(f_entity, a.entity);
    f.smart_gapped = true;

    forest.attach_fork(ext, f, b.entity, true);

    assert.equal(f.smart_gapped, false);
    assert.deepEqual(f.area.array, [20, 20, 960, 760]);
    assert.equal(a.smart_gapped, false, 'the former smart-gapped window must be updated');
    assert.equal(f.left.is_window(b.entity), true);
    assert.equal(f.right?.is_window(a.entity), true);
    assert.deepEqual(attached.get(b.entity), f_entity);
});

test('largest_window_on considers every tab of a stack', () => {
    const ghost = [99, 0];
    const b = fake_window([1, 0], [0, 0, 400, 400]);
    const { ext, forest } = setup({ windows: [b] });

    const stack_idx = forest.stacks.insert({ destroy() {} });
    const stack_node = Node.stacked(ghost, stack_idx);
    stack_node.inner.entities.push(b.entity);

    const [f_entity] = forest.create_fork(stack_node, null, new Rectangle([0, 0, 1000, 800]), 0, 0);
    forest.toplevel.set(`${f_entity}`, [f_entity, [0, 0]]);

    assert.equal(forest.largest_window_on(ext, f_entity), b);
});

test('detaching the last tab of a single stack clears the reflow fork', () => {
    const w = fake_window([0, 0], [0, 0, 0, 0]);
    const { ext, forest } = setup({ windows: [w] });

    const stack_idx = forest.stacks.insert({ destroy() {} });
    const [f_entity, f] = forest.create_fork(Node.stacked(w.entity, stack_idx), null, new Rectangle([0, 0, 1000, 800]), 0, 0);
    f.is_toplevel = true;
    forest.toplevel.set(`${f_entity}`, [f_entity, [0, 0]]);
    w.stack = stack_idx;

    const reflow = forest.detach(ext, f_entity, w.entity);

    assert.equal(reflow, null);
    assert.equal(forest.forks.get(f_entity), null);
    assert.equal(w.stack, null);
});

test('detaching the last tab of a nested right stack reflows the parent', () => {
    const x = fake_window([0, 0], [0, 0, 0, 0]);
    const y = fake_window([1, 0], [0, 0, 0, 0]);
    const w = fake_window([2, 0], [0, 0, 0, 0]);
    const { ext, forest, attached } = setup({ windows: [x, y, w] });

    const stack_idx = forest.stacks.insert({ destroy() {} });
    w.stack = stack_idx;

    const [f_entity, f] = forest.create_fork(
        Node.window(y.entity),
        Node.stacked(w.entity, stack_idx),
        new Rectangle([500, 0, 500, 800]),
        0,
        0,
    );
    forest.on_attach(f_entity, y.entity);
    forest.on_attach(f_entity, w.entity);

    const [p_entity, p] = forest.create_toplevel(x.entity, new Rectangle([0, 0, 1000, 800]), [0, 0]);
    forest.on_attach(p_entity, x.entity);
    p.right = Node.fork(f_entity);
    forest.parents.insert(f_entity, p_entity);

    const reflow = forest.detach(ext, f_entity, w.entity);

    assert.ok(reflow);
    assert.deepEqual(reflow[0], p_entity);
    assert.equal(reflow[1], p);
    assert.equal(forest.forks.get(f_entity), null);
    assert.equal(p.left.is_window(x.entity), true);
    assert.equal(p.right?.is_window(y.entity), true);
    assert.deepEqual(attached.get(y.entity), p_entity);
    assert.equal(w.stack, null);
});

test('presets only restructure the target monitor tree and use its tree workspace', () => {
    const a = fake_window([0, 0], [0, 0, 500, 400]);
    const b = fake_window([1, 0], [500, 0, 500, 400]);
    const c = fake_window([2, 0], [0, 0, 500, 400]);
    const d = fake_window([3, 0], [500, 0, 500, 400]);
    const { ext, forest, attached } = setup({ windows: [a, b, c, d] });

    const [f0] = forest.create_toplevel(a.entity, new Rectangle([0, 0, 1000, 800]), [0, 0]);
    forest.on_attach(f0, a.entity);
    assert.ok(forest.attach_window(ext, a.entity, b.entity, { auto: 0 }, true));

    const [f1] = forest.create_toplevel(c.entity, new Rectangle([0, 0, 1000, 800]), [1, 0]);
    forest.on_attach(f1, c.entity);
    assert.ok(forest.attach_window(ext, c.entity, d.entity, { auto: 0 }, true));

    const tiler = make_tiler(ext, forest, attached);
    forest.tile = () => {};

    presets.apply_preset(ext, presets.PresetType.COLUMNS, 0, 0);

    const primary = forest.find_toplevel([0, 0]);
    assert.ok(primary);
    assert.deepEqual(windows_in(forest, primary).sort(), [a.entity, b.entity].sort());
    assert.deepEqual(attached.get(c.entity), f1, 'the other monitor tree must not be pulled over');
    assert.deepEqual(attached.get(d.entity), f1);

    c.known_workspace = 3;
    d.known_workspace = 3;
    presets.apply_preset(ext, presets.PresetType.COLUMNS, 2, 1);

    const secondary = forest.find_toplevel([1, 0]);
    assert.ok(secondary);
    const secondary_fork = forest.forks.get(secondary);
    assert.ok(secondary_fork);
    assert.equal(secondary_fork.monitor, 1);
    assert.equal(secondary_fork.workspace, 0, 'secondary monitors use the shared tree workspace');
    assert.equal(c.known_workspace, 0);
    assert.equal(d.known_workspace, 0);
    assert.deepEqual(windows_in(forest, secondary).sort(), [c.entity, d.entity].sort());

    const primary_after = forest.find_toplevel([0, 0]);
    assert.ok(primary_after);
    assert.deepEqual(windows_in(forest, primary_after).sort(), [a.entity, b.entity].sort());
    assert.equal(tiler.auto_tiled.length, 0);
});

test('attach_to_workspace trusts the target tree over a stale known_workspace', () => {
    const a = fake_window([0, 0], [0, 0, 500, 400]);
    const w = fake_window([1, 0], [500, 0, 500, 400]);
    const { ext, forest, attached } = setup({ windows: [a, w] });

    const [f_entity] = forest.create_toplevel(a.entity, new Rectangle([0, 0, 1000, 800]), [0, 0]);
    forest.on_attach(f_entity, a.entity);
    ext.monitors.insert(a.entity, [0, 0]);
    ext.focus_window = () => a;
    a.known_workspace = 5;
    forest.tile = () => {};

    const tiler = new AutoTiler(forest, attached);
    ext.auto_tiler = tiler;
    tiler.attach_to_workspace(ext, w, [0, 0]);

    assert.equal(forest.toplevel.size, 1, 'an existing tree must not be duplicated');
    assert.deepEqual(attached.get(w.entity), f_entity);
    assert.equal(w.known_workspace, 0);
    assert.deepEqual(windows_in(forest, f_entity).sort(), [a.entity, w.entity].sort());
});

test('reconstruction normalizes secondary-monitor trees to the shared workspace', () => {
    const a = fake_window([0, 0], [0, 0, 400, 400]);
    const b = fake_window([1, 0], [500, 0, 400, 400]);
    const { ext, forest, attached } = setup({ windows: [a, b] });
    make_tiler(ext, forest, attached);

    reconstruct.reconstruct_workspace(ext.auto_tiler, ext, 1, 3, [a, b]);

    assert.equal(forest.find_toplevel([1, 3]), null);
    const root_entity = forest.find_toplevel([1, 0]);
    assert.ok(root_entity);
    const root = forest.forks.get(root_entity);
    assert.ok(root);
    assert.equal(root.monitor, 1);
    assert.equal(root.workspace, 0);
    assert.equal(a.known_workspace, 0);
    assert.equal(b.known_workspace, 0);
    assert.deepEqual(attached.get(a.entity), root_entity);
    assert.deepEqual(attached.get(b.entity), root_entity);
});

test('reconstruction normalizes a single secondary-monitor window', () => {
    const a = fake_window([0, 0], [0, 0, 400, 400]);
    const { ext, forest, attached } = setup({ windows: [a] });
    make_tiler(ext, forest, attached);

    reconstruct.reconstruct_workspace(ext.auto_tiler, ext, 1, 3, [a]);

    assert.equal(forest.find_toplevel([1, 3]), null);
    const root_entity = forest.find_toplevel([1, 0]);
    assert.ok(root_entity);
    assert.equal(a.known_workspace, 0);
    assert.deepEqual(attached.get(a.entity), root_entity);
});

test('reconstruction insets a split root even with smart gaps enabled', () => {
    const a = fake_window([0, 0], [20, 20, 480, 760]);
    const b = fake_window([1, 0], [500, 20, 480, 760]);
    const { ext, forest, attached } = setup({
        windows: [a, b],
        area: [0, 0, 1000, 800],
        smart_gaps: true,
        gap_outer: 20,
        gap_top: 20,
    });
    make_tiler(ext, forest, attached);

    reconstruct.reconstruct_workspace(ext.auto_tiler, ext, 0, 0, [a, b]);

    const root_entity = forest.find_toplevel([0, 0]);
    assert.ok(root_entity);
    const root = forest.forks.get(root_entity);
    assert.ok(root);
    assert.deepEqual(root.area.array, [20, 20, 960, 760]);
    assert.equal(root.smart_gapped, false);
    assert.deepEqual(windows_in(forest, root_entity).sort(), [a.entity, b.entity].sort());
});

test('reconstruction of a stacked root applies smart gaps and the tree area', () => {
    const a = fake_window([0, 0], [0, 0, 1000, 800]);
    const b = fake_window([1, 0], [0, 0, 1000, 800]);
    const { ext, forest, attached } = setup({ windows: [a, b], smart_gaps: true });
    make_tiler(ext, forest, attached);

    reconstruct.reconstruct_workspace(ext.auto_tiler, ext, 0, 0, [a, b]);

    const root_entity = forest.find_toplevel([0, 0]);
    assert.ok(root_entity);
    const root = forest.forks.get(root_entity);
    assert.ok(root);
    assert.equal(root.smart_gapped, true);
    assert.deepEqual(root.area.array, [0, 0, 1000, 800]);
    assert.equal(a.smart_gapped, true);
    assert.equal(b.smart_gapped, true);
    assert.deepEqual(attached.get(a.entity), root_entity);
    assert.deepEqual(attached.get(b.entity), root_entity);
});

test('reconstruction of a stacked root without smart gaps insets the area', () => {
    const a = fake_window([0, 0], [20, 20, 960, 760]);
    const b = fake_window([1, 0], [20, 20, 960, 760]);
    const { ext, forest, attached } = setup({ windows: [a, b], gap_outer: 20, gap_top: 20 });
    make_tiler(ext, forest, attached);

    reconstruct.reconstruct_workspace(ext.auto_tiler, ext, 0, 0, [a, b]);

    const root_entity = forest.find_toplevel([0, 0]);
    assert.ok(root_entity);
    const root = forest.forks.get(root_entity);
    assert.ok(root);
    assert.equal(root.smart_gapped, false);
    assert.deepEqual(root.area.array, [20, 20, 960, 760]);
    assert.deepEqual(attached.get(a.entity), root_entity);
    assert.deepEqual(attached.get(b.entity), root_entity);
});

test('an unsplittable layout falls back without leaving orphan forks', () => {
    const windows = [
        fake_window([0, 0], [0, 0, 100, 400]),
        fake_window([1, 0], [0, 400, 100, 400]),
        fake_window([2, 0], [200, 0, 100, 100]),
        fake_window([3, 0], [250, 0, 100, 100]),
        fake_window([4, 0], [200, 50, 100, 100]),
        fake_window([5, 0], [250, 50, 100, 100]),
    ];
    const { ext, forest, attached } = setup({ windows });
    const tiler = make_tiler(ext, forest, attached);

    reconstruct.reconstruct_workspace(tiler, ext, 0, 0, windows);

    assert.equal(tiler.auto_tiled.length, windows.length);
    assert.equal(forest.forks.is_empty(), true, 'planning must not build a partial tree');
    assert.equal(forest.toplevel.size, 0);
    assert.equal(attached.is_empty(), true);
});

test('migrate clones the work area and moves stack containers with the tree', () => {
    const a = fake_window([0, 0], [0, 0, 0, 0]);
    const b = fake_window([1, 0], [0, 0, 0, 0]);
    const { ext, forest } = setup({ windows: [a, b], gap_outer: 20, gap_top: 20 });
    make_tiler(ext, forest, new Storage());
    forest.arrange = () => {};

    const stack_idx = forest.stacks.insert({ workspace: 0, monitor: 0 });
    const stack_node = Node.stacked(b.entity, stack_idx);
    const [f_entity, f] = forest.create_fork(Node.window(a.entity), stack_node, new Rectangle([0, 0, 2000, 800]), 0, 0);
    f.is_toplevel = true;
    f.length_left = 1600;
    f.prev_ratio = 0.8;
    forest.toplevel.set(`${f_entity}`, [f_entity, [0, 0]]);

    const area = new Rectangle([0, 0, 1000, 800]);
    f.migrate(ext, forest, area, 1, 2);

    assert.deepEqual(area.array, [0, 0, 1000, 800], 'the caller workspace rectangle must not be mutated');
    assert.deepEqual(f.area.array, [20, 20, 960, 760]);
    assert.equal(f.length_left, 768, 'the divider must be rescaled to the new work area');

    const left = forest.requested.get(a.entity);
    const right = forest.requested.get(b.entity);
    assert.ok(left);
    assert.ok(right);
    assert.equal(left.rect.width, 768);
    assert.equal(right.rect.width, 192);

    const stack = forest.stacks.get(stack_idx);
    assert.equal(stack.monitor, 1);
    assert.equal(stack.workspace, 2);
});
