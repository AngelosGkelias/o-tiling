import type { Ext } from '../extension.js';
import Meta from 'gi://Meta';

export enum Side {
    LEFT,
    TOP,
    RIGHT,
    BOTTOM,
    CENTER,
}

export function xend(rect: Rectangular): number {
    return rect.x + rect.width;
}

export function xcenter(rect: Rectangular): number {
    return rect.x + rect.width / 2;
}

export function yend(rect: Rectangular): number {
    return rect.y + rect.height;
}

export function ycenter(rect: Rectangular): number {
    return rect.y + rect.height / 2;
}

export function center(rect: Rectangular): [number, number] {
    return [xcenter(rect), ycenter(rect)];
}

export function north(rect: Rectangular): [number, number] {
    return [xcenter(rect), rect.y];
}

export function east(rect: Rectangular): [number, number] {
    return [xend(rect), ycenter(rect)];
}

export function south(rect: Rectangular): [number, number] {
    return [xcenter(rect), yend(rect)];
}

export function west(rect: Rectangular): [number, number] {
    return [rect.x, ycenter(rect)];
}

export function distance([ax, ay]: [number, number], [bx, by]: [number, number]): number {
    return Math.sqrt(Math.pow(bx - ax, 2) + Math.pow(by - ay, 2));
}

export function directional_distance(
    a: Rectangular,
    b: Rectangular,
    fn_a: (rect: Rectangular) => [number, number],
    fn_b: (rect: Rectangular) => [number, number],
) {
    return distance(fn_a(a), fn_b(b));
}

export function window_distance(win_a: Meta.Window, win_b: Meta.Window) {
    return directional_distance(win_a.get_frame_rect(), win_b.get_frame_rect(), center, center);
}

export function upward_distance(win_a: Meta.Window, win_b: Meta.Window) {
    return directional_distance(win_a.get_frame_rect(), win_b.get_frame_rect(), south, north);
}

export function rightward_distance(win_a: Meta.Window, win_b: Meta.Window) {
    return directional_distance(win_a.get_frame_rect(), win_b.get_frame_rect(), west, east);
}

export function downward_distance(win_a: Meta.Window, win_b: Meta.Window) {
    return directional_distance(win_a.get_frame_rect(), win_b.get_frame_rect(), north, south);
}

export function leftward_distance(win_a: Meta.Window, win_b: Meta.Window) {
    return directional_distance(win_a.get_frame_rect(), win_b.get_frame_rect(), east, west);
}

function dist_sq(ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax;
    const dy = by - ay;
    return dx * dx + dy * dy;
}

export function nearest_side(
    ext: Ext,
    origin: [number, number],
    rect: Rectangular,
    allow_center?: boolean,
): [number, Side] {
    const ox = origin[0];
    const oy = origin[1];
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;

    const left_sq = dist_sq(ox, oy, rect.x, cy);
    const right_sq = dist_sq(ox, oy, rect.x + rect.width, cy);
    let min_sq = left_sq;
    let side = Side.LEFT;
    if (right_sq < min_sq) {
        min_sq = right_sq;
        side = Side.RIGHT;
    }

    const top_sq = dist_sq(ox, oy, cx, rect.y);
    if (top_sq < min_sq) {
        min_sq = top_sq;
        side = Side.TOP;
    }

    const bottom_sq = dist_sq(ox, oy, cx, rect.y + rect.height);
    if (bottom_sq < min_sq) {
        min_sq = bottom_sq;
        side = Side.BOTTOM;
    }

    if (allow_center ?? ext.settings.stacking_with_mouse()) {
        const center_sq = dist_sq(ox, oy, cx, cy);
        if (center_sq < min_sq) {
            min_sq = center_sq;
            side = Side.CENTER;
        }
    }

    return [Math.sqrt(min_sq), side];
}

export function shortest_side(origin: [number, number], rect: Rectangular): number {
    const ox = origin[0];
    const oy = origin[1];
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;

    let min_sq = dist_sq(ox, oy, rect.x, cy);
    const top_sq = dist_sq(ox, oy, cx, rect.y);
    if (top_sq < min_sq) min_sq = top_sq;
    const right_sq = dist_sq(ox, oy, rect.x + rect.width, cy);
    if (right_sq < min_sq) min_sq = right_sq;
    const bottom_sq = dist_sq(ox, oy, cx, rect.y + rect.height);
    if (bottom_sq < min_sq) min_sq = bottom_sq;
    return Math.sqrt(min_sq);
}
