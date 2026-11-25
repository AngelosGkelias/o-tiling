import assert from 'node:assert/strict';
import test from 'node:test';
import { Storage, World } from '../dist/core/ecs.js';

test('a deferred callback for a closed window cannot affect the reused slot', () => {
    const world = new World();
    const windows = world.register_storage();
    const closed = world.create_entity();
    windows.insert(closed, 'closed window');
    world.delete_entity(closed);

    const open = world.create_entity();
    windows.insert(open, 'open window');
    world.add_tag(open, 'tiled');

    assert.deepEqual(closed, [open[0], open[1] - 1]);
    assert.equal(windows.get(closed), null);
    world.delete_tag(closed, 'tiled');
    world.add_tag(closed, 'blocked');
    world.delete_entity(closed);
    assert.equal(windows.get(open), 'open window');
    assert.equal(world.contains_tag(open, 'tiled'), true);
    assert.equal(world.contains_tag(open, 'blocked'), false);
    assert.equal(world.length, 1);
});

test('storage can read, update and remove falsy window state', () => {
    const entity = [0, 0];
    const storage = new Storage();

    for (const value of [false, 0, '']) {
        storage.insert(entity, value);
        assert.equal(storage.get_or(entity, () => 'default'), value);
        assert.equal(storage.with(entity, stored => stored), value);
        assert.equal(storage.take_with(entity, stored => stored), value);
        assert.equal(storage.is_empty(), true);
    }
});
