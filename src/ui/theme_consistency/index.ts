import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as log from '../../utils/log.js';
import { getGnomeShellCss } from './gnome_shell.js';

/** Manages the GNOME Shell session-level CSS injection for theme consistency. This works even if the "User Themes" extension is NOT installed. */
export class ThemeConsistencyManager {
    private _file: Gio.File | null = null;
    private _currentStyle: 'rounded' | 'sharp' = 'rounded';
    private _loadedCss: string | null = null;

    enable(style: 'rounded' | 'sharp' = 'rounded'): void {
        const css = getGnomeShellCss(style);
        if (this._file && (this._currentStyle === style || this._loadedCss === css)) {
            this._currentStyle = style;
            return;
        }

        if (this._file) {
            this.disable();
        }

        this._currentStyle = style;
        const path = `/tmp/o-tiling-theme-consistency-${GLib.get_monotonic_time()}.css`;

        try {
            GLib.file_set_contents(path, css);
            this._file = Gio.File.new_for_path(path);
            const theme = St.ThemeContext.get_for_stage(
                (global as any).stage as Clutter.Stage,
            ).get_theme() as any;

            if (theme) {
                theme.load_stylesheet(this._file);
                this._loadedCss = css;
                log.info(`ThemeConsistencyManager: session CSS (${style}) injected`);
            } else {
                if (this._file && this._file.query_exists(null)) {
                    try {
                        this._file.delete(null);
                    } catch (err) {
                        log.warn(`Failed to delete temporary CSS file: ${err}`);
                    }
                }
                this._file = null;
            }
        } catch (e) {
            log.error(`ThemeConsistencyManager: failed to inject CSS: ${e}`);
            if (this._file && this._file.query_exists(null)) {
                try {
                    this._file.delete(null);
                } catch (err) {
                    log.warn(`Failed to delete temporary CSS file: ${err}`);
                }
            }
            this._file = null;
        }
    }

    disable(): void {
        if (!this._file) return;

        const theme = St.ThemeContext.get_for_stage(
            (global as any).stage as Clutter.Stage,
        ).get_theme() as any;

        if (theme) {
            try {
                theme.unload_stylesheet(this._file);
            } catch (e) {
                log.warn(`ThemeConsistencyManager: failed to unload stylesheet: ${e}`);
            }
        }

        if (this._file.query_exists(null)) {
            try {
                this._file.delete(null);
            } catch (e) {
                log.warn(`ThemeConsistencyManager: failed to delete CSS file: ${e}`);
            }
        }

        this._file = null;
        this._loadedCss = null;
    }

    get isEnabled(): boolean {
        return this._file !== null;
    }

    updateStyle(style: 'rounded' | 'sharp'): void {
        if (this.isEnabled) {
            this.enable(style);
        }
    }
}
