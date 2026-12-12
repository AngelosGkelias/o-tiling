/** Hop slot arena allocator */
export class Arena<T> {
    private slots: Array<null | T> = [];

    private unused: Array<number> = [];

    truncate(n: number) {
        this.slots.splice(n);
        this.unused = this.unused.filter(i => i < n);
    }

    get(n: number): null | T {
        return this.slots[n];
    }

    insert(v: T): number {
        let n;
        const slot = this.unused.pop();
        if (slot !== undefined) {
            n = slot;
            this.slots[n] = v;
        } else {
            n = this.slots.length;
            this.slots.push(v);
        }

        return n;
    }

    get size(): number {
        return this.slots.length - this.unused.length;
    }

    remove(n: number): null | T {
        if (n < 0 || n >= this.slots.length || this.slots[n] === null) return null;
        const v = this.slots[n];
        this.slots[n] = null;
        this.unused.push(n);
        return v;
    }

    *values(): IterableIterator<T> {
        for (const v of this.slots) {
            if (v !== null) yield v;
        }
    }
}
