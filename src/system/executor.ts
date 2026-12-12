import * as Ecs from '../core/ecs.js';

import * as Lib from '../utils/lib.js';
import * as log from '../utils/log.js';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

export interface Executor<T> {
    wake<S extends Ecs.System<T>>(system: S, event: T): void;
}

/** Glib-based event executor */
export class GLibExecutor<T> implements Executor<T> {
    #event_loop: SignalID | null = null;
    #events: Array<T> = [];
    #head: number = 0;
    #used_laters: boolean = false;

    /** Creates an idle_add signal that exists only for as long as there are events to process.
     *
     * - If the signal has already been created, the event will be added to the queue.
     * - The signal will continue executing for as long as there are events remaining in the queue.
     * - Events are handled within batches, yielding between each new set of events.
     */
    wake<S extends Ecs.System<T>>(system: S, event: T): void {
        this.#events.push(event);

        if (this.#event_loop) return;

        const action = (): boolean => {
            // Drain the currently queued batch in one redraw frame so sibling window moves commit together.
            const end = Math.min(this.#events.length, this.#head + 64);
            while (this.#head < end && this.#event_loop !== null) {
                const event = this.#events[this.#head++];
                try {
                    system.run(event);
                } catch (e) {
                    // Prevent uncaught exceptions from killing the drain loop and causing silent wake() failures (GH#43).
                    log.error(`o-tiling: unhandled exception while processing event: ${e}`);
                }
            }

            if (this.#event_loop === null) {
                return GLib.SOURCE_REMOVE;
            }

            if (this.#head >= this.#events.length) {
                this.#events.length = 0;
                this.#head = 0;
                this.#event_loop = null;
                return GLib.SOURCE_REMOVE;
            }

            if (this.#head >= 64) {
                this.#events = this.#events.slice(this.#head);
                this.#head = 0;
            }

            return GLib.SOURCE_CONTINUE;
        };

        // Prefer Meta.Later for Shell extensions to avoid IN_PAINT crashes
        if ((global as any).compositor?.get_laters()) {
            this.#used_laters = true;
            this.#event_loop = Lib.later_add(Meta.LaterType.BEFORE_REDRAW, action);
        } else {
            this.#used_laters = false;
            this.#event_loop = GLib.idle_add(GLib.PRIORITY_DEFAULT, action);
        }
    }

    stop(): void {
        if (this.#event_loop !== null) {
            // Use the matching removal fn: later_remove for laters, source_remove for idle.
            if (this.#used_laters) {
                Lib.later_remove(this.#event_loop);
            } else {
                GLib.source_remove(this.#event_loop);
            }
            this.#event_loop = null;
        }
        this.#events.length = 0;
        this.#head = 0;
    }
}

export class OnceExecutor<X, T extends Iterable<X>> {
    #iterable: T;
    #signal: SignalID | null = null;

    constructor(iterable: T) {
        this.#iterable = iterable;
    }

    start(delay: number, apply: (v: X) => boolean, then?: () => void) {
        this.stop();

        const iterator = this.#iterable[Symbol.iterator]();

        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            const next: X = iterator.next().value;

            if (typeof next === 'undefined') {
                if (then) {
                    const id2 = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                        if (this.#signal === id2) {
                            this.#signal = null;
                        }
                        then();
                        return GLib.SOURCE_REMOVE;
                    });
                    this.#signal = id2;
                } else {
                    if (this.#signal === id) {
                        this.#signal = null;
                    }
                }
                return GLib.SOURCE_REMOVE;
            }

            const res = apply(next);
            if (res === GLib.SOURCE_REMOVE) {
                if (this.#signal === id) {
                    this.#signal = null;
                }
            }
            return res;
        });
        this.#signal = id;
    }

    stop() {
        if (this.#signal !== null) {
            GLib.source_remove(this.#signal);
            this.#signal = null;
        }
    }
}

export class ChannelExecutor<X> {
    #channel: Array<X> = [];
    #head: number = 0;

    #signal: null | number = null;
    #apply: ((value: X) => boolean) | null = null;
    #delay = 0;

    clear() {
        this.#channel.length = 0;
        this.#head = 0;
    }

    get length(): number {
        return this.#channel.length - this.#head;
    }

    send(v: X) {
        this.#channel.push(v);
        const apply = this.#apply;
        if (!apply || this.#signal !== null) return;

        const source = GLib.timeout_source_new(this.#delay);
        source.set_callback(() => {
            if (this.#head < this.#channel.length) {
                const event = this.#channel[this.#head++];
                try {
                    const keep = apply(event);
                    if (keep && this.#head < this.#channel.length) {
                        if (this.#head >= 32) {
                            this.#channel = this.#channel.slice(this.#head);
                            this.#head = 0;
                        }
                        return GLib.SOURCE_CONTINUE;
                    }
                } catch (e) {
                    log.error(`o-tiling: unhandled exception while processing input: ${e}`);
                    if (this.#head < this.#channel.length) return GLib.SOURCE_CONTINUE;
                }
            }

            if (this.#head >= this.#channel.length) {
                this.#channel.length = 0;
                this.#head = 0;
            }
            if (this.#signal === id) this.#signal = null;
            return GLib.SOURCE_REMOVE;
        });
        // Dispatch the first input without delay, then throttle key repeats.
        source.set_ready_time(0);
        const id = source.attach(null);
        this.#signal = id;
    }

    start(delay: number, apply: (v: X) => boolean) {
        this.stop();
        this.#delay = delay;
        this.#apply = apply;
    }

    stop() {
        if (this.#signal !== null) {
            GLib.source_remove(this.#signal);
            this.#signal = null;
        }
        this.clear();
        this.#apply = null;
    }
}
