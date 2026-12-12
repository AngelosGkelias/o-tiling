import type { ShellWindow } from './window.js';
import type { Ext } from '../extension.js';

export enum FocusPosition {
    TopLeft = 'Top Left',
    TopRight = 'Top Right',
    BottomLeft = 'Bottom Left',
    BottomRight = 'Bottom Right',
    Center = 'Center',
}

export class FocusSelector {
    select(
        ext: Ext,
        direction: (a: ShellWindow, b: Array<ShellWindow>) => ShellWindow | null,
        window: ShellWindow | null,
    ): ShellWindow | null {
        window = window ?? ext.focus_window();
        if (window) {
            return direction(window, ext.active_window_list());
        }

        return null;
    }

    down(ext: Ext, window: ShellWindow | null): ShellWindow | null {
        return this.select(ext, window_down, window);
    }

    left(ext: Ext, window: ShellWindow | null): ShellWindow | null {
        return this.select(ext, window_left, window);
    }

    right(ext: Ext, window: ShellWindow | null): ShellWindow | null {
        return this.select(ext, window_right, window);
    }

    up(ext: Ext, window: ShellWindow | null): ShellWindow | null {
        return this.select(ext, window_up, window);
    }
}

function window_down(focused: ShellWindow, windows: Array<ShellWindow>): ShellWindow | null {
    const fr = focused.meta.get_frame_rect();
    const fcx = fr.x + fr.width / 2;
    const fbottom = fr.y + fr.height;
    let best: ShellWindow | null = null;
    let best_sq = Infinity;

    for (const win of windows) {
        if (win.meta.minimized) continue;
        const r = win.meta.get_frame_rect();
        if (r.y <= fr.y) continue;
        const dx = fcx - (r.x + r.width / 2);
        const dy = fbottom - r.y;
        const sq = dx * dx + dy * dy;
        if (sq < best_sq) {
            best_sq = sq;
            best = win;
        }
    }
    return best;
}

function window_left(focused: ShellWindow, windows: Array<ShellWindow>): ShellWindow | null {
    const fr = focused.meta.get_frame_rect();
    const fcy = fr.y + fr.height / 2;
    let best: ShellWindow | null = null;
    let best_sq = Infinity;

    for (const win of windows) {
        if (win.meta.minimized) continue;
        const r = win.meta.get_frame_rect();
        if (r.x >= fr.x) continue;
        const dx = fr.x - (r.x + r.width);
        const dy = fcy - (r.y + r.height / 2);
        const sq = dx * dx + dy * dy;
        if (sq < best_sq) {
            best_sq = sq;
            best = win;
        }
    }
    return best;
}

function window_right(focused: ShellWindow, windows: Array<ShellWindow>): ShellWindow | null {
    const fr = focused.meta.get_frame_rect();
    const fright = fr.x + fr.width;
    const fcy = fr.y + fr.height / 2;
    let best: ShellWindow | null = null;
    let best_sq = Infinity;

    for (const win of windows) {
        if (win.meta.minimized) continue;
        const r = win.meta.get_frame_rect();
        if (r.x <= fr.x) continue;
        const dx = fright - r.x;
        const dy = fcy - (r.y + r.height / 2);
        const sq = dx * dx + dy * dy;
        if (sq < best_sq) {
            best_sq = sq;
            best = win;
        }
    }
    return best;
}

function window_up(focused: ShellWindow, windows: Array<ShellWindow>): ShellWindow | null {
    const fr = focused.meta.get_frame_rect();
    const fcx = fr.x + fr.width / 2;
    let best: ShellWindow | null = null;
    let best_sq = Infinity;

    for (const win of windows) {
        if (win.meta.minimized) continue;
        const r = win.meta.get_frame_rect();
        if (r.y >= fr.y) continue;
        const dx = fcx - (r.x + r.width / 2);
        const dy = fr.y - (r.y + r.height);
        const sq = dx * dx + dy * dy;
        if (sq < best_sq) {
            best_sq = sq;
            best = win;
        }
    }
    return best;
}
