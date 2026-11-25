// Minimal GI stubs so the tiling engine can be exercised from plain Node.
// The engine modules only touch GI at runtime; these stubs cover module-load-time
// use (GObject.registerClass, class bases) and the small API surface the tests hit.
const STUB_SOURCE = `
class Any {
    static get_default() {
        return { get_window_app: () => ({ get_name: () => '' }) };
    }
    connect() { return 1; }
    disconnect() {}
    add_child() {}
    remove_child() {}
    destroy() {}
    show() {}
    hide() {}
    get_parent() { return null; }
    get_layout_manager() { return { set_homogeneous() {} }; }
}

const proxy = new Proxy(Any, {
    get(target, prop) {
        if (prop === 'registerClass') return (_meta, klass) => klass;
        if (prop === 'Window') return Any;
        if (prop === 'prototype') return target.prototype;
        return Any;
    },
});

// Fork.measure gates minimum-size handling on this method existing.
Any.prototype.get_min_size = function () { return [false, 0, 0]; };

export default proxy;
`;

export async function resolve(specifier, context, next) {
    if (specifier.startsWith('gi://') || specifier.startsWith('resource://')) {
        return { url: `stub:${specifier}`, shortCircuit: true };
    }

    return next(specifier, context);
}

export async function load(url, context, next) {
    if (url.startsWith('stub:')) {
        return { format: 'module', source: STUB_SOURCE, shortCircuit: true };
    }

    return next(url, context);
}
