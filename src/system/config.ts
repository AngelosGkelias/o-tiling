import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as log from '../utils/log.js';


const CONF_DIR: string = GLib.get_user_config_dir() + '/o-tiling';
export let CONF_FILE: string = CONF_DIR + '/config.json';

export interface FloatRule {
    class?: string;
    title?: string;
    disabled?: boolean;
    /** User-added rules match literally; built-in rules may be regular expressions. */
    literal?: boolean;
}

interface Ok<T> {
    tag: 0;
    value: T;
}

interface Error {
    tag: 1;
    why: string;
}

type Result<T> = Ok<T> | Error;

export const DEFAULT_FLOAT_RULES: Array<FloatRule> = [
    { class: 'Authy Desktop' },
    { class: 'Com.github.amezin.ddterm' },
    { class: 'Com.github.donadigo.eddy' },
    { class: 'Conky' },
    { title: 'Discord Updater' },
    { class: 'Enpass', title: 'Enpass Assistant' },
    { class: '^(o-tiling-exceptions|com[.]o_tiling[.]floating_exceptions)$' },
    { class: 'Gjs', title: 'Settings' },
    { class: 'Gnome-initial-setup' },
    { class: 'Gnome-terminal', title: 'Preferences – General' },
    { class: 'Guake' },
    { class: 'Io.elementary.sideload' },
    { title: 'JavaEmbeddedFrame' },
    { class: 'KotatogramDesktop', title: 'Media viewer' },
    { class: 'Mozilla VPN' },
    { class: 'update-manager', title: 'Software Updater' },
    { class: 'Solaar' },
    { class: 'Steam', title: '^((?!Steam).)*$' },
    { class: 'Steam', title: '^.*(Guard|Login).*' },
    { class: 'TelegramDesktop', title: 'Media viewer' },
    { class: 'Zotero', title: 'Quick Format Citation' },
    { class: 'firefox', title: '^(?!.*Mozilla Firefox).*$' },
    // Gecko forks inherit Firefox's PIP behavior (title != normal window title), Chromium always titles it "Picture in picture"
    { class: '^zen', title: '^(?!.*Zen Browser).*$' },
    { class: 'librewolf', title: '^(?!.*LibreWolf).*$' },
    { class: 'Brave-browser', title: 'Picture.in.picture' },
    { class: 'Microsoft-edge', title: 'Picture.in.picture' },
    { class: 'Google-chrome', title: 'Picture.in.picture' },
    { class: 'Chromium', title: 'Picture.in.picture' },
    { class: 'Vivaldi-stable', title: 'Picture.in.picture' },
    { class: 'gnome-screenshot' },
    { class: 'ibus-.*' },
    { class: 'jetbrains-toolbox' },
    { class: 'jetbrains-webstorm', title: 'Customize WebStorm' },
    { class: 'jetbrains-webstorm', title: 'License Activation' },
    { class: 'jetbrains-webstorm', title: 'Welcome to WebStorm' },
    { class: 'krunner' },
    { class: 'pritunl' },
    { class: 're.sonny.Junction' },
    { class: 'system76-driver' },
    { class: 'tilda' },
    { class: 'zoom' },
    { class: '^.*action=join.*$' },
    { class: 'gjs' },
    { class: 'io.github.bugaevc.wl-clipboard' },
];

export interface WindowRule {
    class?: string;
    title?: string;
    disabled?: boolean;
    literal?: boolean;
}

/** These windows will skip showing in Overview, Thumbnails or SwitcherList And any rule here should be added on the DEFAULT_RULES above */
export const SKIPTASKBAR_EXCEPTIONS: Array<WindowRule> = [
    { class: 'Conky' },
    { class: 'gjs' },
    { class: 'Guake' },
    { class: 'Com.github.amezin.ddterm' },
    { class: 'plank' },
];



/** Compiled rule with pre-built RegExp for hot-path matching. */
interface CompiledRule {
    classRe: RegExp | null;
    titleRe: RegExp | null;
    disabled?: boolean;
}

function escape_regex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compile_pattern(pattern: string, literal: boolean | undefined): RegExp {
    if (literal) return new RegExp(escape_regex(pattern), 'i');

    try {
        return new RegExp(pattern, 'i');
    } catch {
        log.warn(`floating exception rule is not a valid regex, matching it literally: ${pattern}`);
        return new RegExp(escape_regex(pattern), 'i');
    }
}

function compile_rules(rules: Array<FloatRule | WindowRule>): CompiledRule[] {
    return rules.map(rule => ({
        classRe: rule.class ? compile_pattern(rule.class, rule.literal) : null,
        titleRe: rule.title ? compile_pattern(rule.title, rule.literal) : null,
        disabled: rule.disabled,
    }));
}

export class Config {
    /** List of windows that should float, regardless of their WM hints */
    float: Array<FloatRule> = [];

    /** List of Windows with skip taskbar true but still hidden in Overview, Switchers, Workspace Thumbnails */
    skiptaskbarhidden: Array<WindowRule> = [];

    /** Logs window details on focus of window */
    log_on_focus: boolean = false;

    /** Pre-compiled float rules for hot-path matching */
    private _compiled_float: CompiledRule[] = compile_rules(DEFAULT_FLOAT_RULES);
    /** Pre-compiled skip-taskbar rules for hot-path matching */
    private _compiled_skip: CompiledRule[] = compile_rules(SKIPTASKBAR_EXCEPTIONS);
    private _float_cache: Map<string, boolean> = new Map();
    private _title_rule_cache: Map<string, boolean> = new Map();

    /** Rebuild compiled rule caches after any mutation */
    private _rebuild_caches() {
        this._compiled_float = compile_rules(this.float.concat(DEFAULT_FLOAT_RULES));
        this._compiled_skip = compile_rules(this.skiptaskbarhidden.concat(SKIPTASKBAR_EXCEPTIONS));
        this._float_cache.clear();
        this._title_rule_cache.clear();
    }

    /** Add a floating exception which matches by wm_class */
    add_app_exception(wmclass: string) {
        for (const r of this.float) {
            if (r.class === wmclass && r.title === undefined) return;
        }

        this.float.push({ class: wmclass, literal: true });
        this._rebuild_caches();
        this.sync_to_disk();
    }

    /** Add a floating exception which matches by wm_title */
    add_window_exception(wmclass: string, title: string) {
        for (const r of this.float) {
            if (r.class === wmclass && r.title === title) return;
        }

        this.float.push({ class: wmclass, title, literal: true });
        this._rebuild_caches();
        this.sync_to_disk();
    }

    has_title_float_rule(wclass: string): boolean {
        const cached = this._title_rule_cache.get(wclass);
        if (cached !== undefined) return cached;

        let matched = false;
        for (const rule of this._compiled_float) {
            if (!rule.titleRe) continue;
            if (!rule.classRe || rule.classRe.test(wclass)) {
                matched = true;
                break;
            }
        }
        if (this._title_rule_cache.size >= 256) this._title_rule_cache.clear();
        this._title_rule_cache.set(wclass, matched);
        return matched;
    }

    window_shall_float(wclass: string, title: string): boolean {
        const key = `${wclass}\0${title}`;
        const cached = this._float_cache.get(key);
        if (cached !== undefined) return cached;

        let result = false;
        for (const rule of this._compiled_float) {
            if (rule.classRe) {
                if (!rule.classRe.test(wclass)) {
                    continue;
                }
            }

            if (rule.titleRe) {
                if (!rule.titleRe.test(title)) {
                    continue;
                }
            }

            result = rule.disabled ? false : true;
            break;
        }

        if (this._float_cache.size >= 512) this._float_cache.clear();
        this._float_cache.set(key, result);
        return result;
    }

    skiptaskbar_shall_hide(meta_window: any) {
        const isSkip = typeof meta_window.is_skip_taskbar === 'function' ? meta_window.is_skip_taskbar() : !!meta_window.skip_taskbar;
        if (!isSkip) return false;

        const wmclass = meta_window.get_wm_class();
        const wmtitle = meta_window.get_title();

        for (const rule of this._compiled_skip) {
            if (rule.classRe) {
                if (!rule.classRe.test(wmclass)) {
                    continue;
                }
            }

            if (rule.titleRe) {
                if (!rule.titleRe.test(wmtitle)) {
                    continue;
                }
            }

            return rule.disabled ? false : true;
        }

        return false;
    }

    async reload() {
        const conf = await Config.from_config();

        if (conf.tag === 0) {
            const c = conf.value;
            this.float = Array.isArray(c.float)
                ? c.float.filter(rule => rule && typeof rule === 'object'
                    && (rule.class === undefined || typeof rule.class === 'string')
                    && (rule.title === undefined || typeof rule.title === 'string'))
                : [];
            this.log_on_focus = c.log_on_focus === true;
        } else {
            log.error(`error loading conf: ${conf.why}`);
        }


        this._rebuild_caches();
    }

    rule_disabled(rule: FloatRule): boolean {
        for (const value of this.float.values()) {
            if (value.disabled && rule.class === value.class && value.title === rule.title) {
                return true;
            }
        }

        return false;
    }

    to_json(): string {
        return JSON.stringify(
            {
                float: this.float,
                skiptaskbarhidden: this.skiptaskbarhidden,
                log_on_focus: this.log_on_focus,
            },
            set_to_json,
            2,
        );
    }

    toggle_system_exception(wmclass: string | undefined, wmtitle: string | undefined, disabled: boolean) {
        const matches = (value: FloatRule) => value.class === wmclass && value.title === wmtitle;

        if (disabled) {
            const rule = DEFAULT_FLOAT_RULES.find(matches);
            if (rule && !this.float.some(value => value.disabled && matches(value))) {
                this.float.push({ ...rule, disabled: true });
            }
        } else {
            this.float = this.float.filter(value => !(value.disabled && matches(value)));
        }

        this._rebuild_caches();
        this.sync_to_disk();
    }

    remove_user_exception(wmclass: string | undefined, wmtitle: string | undefined) {
        const before = this.float.length;
        this.float = this.float.filter(value => !(value.class === wmclass && value.title === wmtitle));

        if (this.float.length !== before) {
            this._rebuild_caches();
            this.sync_to_disk();
        }
    }

    static from_json(json: string): Config {
        try {
            const parsed = JSON.parse(json);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : new Config();
        } catch (error) {
            log.error(`failed to parse config JSON: ${error}`);
            return new Config();
        }
    }

    private static async from_config(): Promise<Result<Config>> {
        const stream = await Config.read();
        if (stream.tag === 1) return stream;
        const value = Config.from_json(stream.value);
        return { tag: 0, value };
    }

    private static gio_file(): Result<any> {
        try {
            const conf = Gio.File.new_for_path(CONF_FILE);

            if (!conf.query_exists(null)) {
                const dir = Gio.File.new_for_path(CONF_DIR);
                if (!dir.query_exists(null) && !dir.make_directory(null)) {
                    return { tag: 1, why: 'failed to create o-tiling config directory' };
                }

                const example = new Config();

                const stream = conf.create(Gio.FileCreateFlags.NONE, null);
                stream.write_all(example.to_json(), null);
                stream.close(null);
            }

            return { tag: 0, value: conf };
        } catch (why) {
            return { tag: 1, why: `Gio.File I/O error: ${why}` };
        }
    }

    private static async read(): Promise<Result<string>> {
        try {
            const file = Config.gio_file();
            if (file.tag === 1) return file;

            return new Promise((resolve) => {
                file.value.load_contents_async(null, (obj: any, res: any) => {
                    try {
                        const [, buffer] = obj.load_contents_finish(res);
                        resolve({ tag: 0, value: new TextDecoder().decode(buffer) });
                    } catch (e) {
                        resolve({ tag: 1, why: `failed to read config: ${e}` });
                    }
                });
            });
        } catch (why) {
            return { tag: 1, why: `failed to read o-tiling config: ${why}` };
        }
    }

    private static write_async(data: string) {
        const file = Config.gio_file();
        if (file.tag === 1) {
            log.error(`failed to save floating exceptions: ${file.why}`);
            return;
        }

        const bytes = new TextEncoder().encode(data);
        file.value.replace_contents_async(bytes, null, false, Gio.FileCreateFlags.NONE, null, (obj: any, res: any) => {
            try {
                obj.replace_contents_finish(res);
            } catch (why) {
                log.error(`failed to save floating exceptions: ${why}`);
            }
        });
    }

    sync_to_disk() {
        Config.write_async(this.to_json());
    }
}

function set_to_json(_key: string, value: any) {
    if (typeof value === 'object' && value instanceof Set) {
        return [...value];
    }
    return value;
}
