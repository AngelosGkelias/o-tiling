import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {
    DEFAULT_FLOAT_RULES,
    SKIPTASKBAR_EXCEPTIONS,
    type FloatRule,
    type WindowRule,
} from '../system/config.js';

export { DEFAULT_FLOAT_RULES, SKIPTASKBAR_EXCEPTIONS };
export type { FloatRule, WindowRule };

const CONF_DIR: string = GLib.get_user_config_dir() + '/o-tiling';
export let CONF_FILE: string = CONF_DIR + '/config.json';

interface Ok<T> {
    tag: 0;
    value: T;
}

interface Error {
    tag: 1;
    why: string;
}

type Result<T> = Ok<T> | Error;

export class Config {
    float: Array<FloatRule> = [];
    skiptaskbarhidden: Array<WindowRule> = [];
    log_on_focus: boolean = false;

    add_app_exception(wmclass: string) {
        for (const r of this.float) {
            if (r.class === wmclass && r.title === undefined) return;
        }

        this.float.push({ class: wmclass, literal: true });
        this.sync_to_disk();
    }

    add_window_exception(wmclass: string, title: string) {
        for (const r of this.float) {
            if (r.class === wmclass && r.title === title) return;
        }

        this.float.push({ class: wmclass, title, literal: true });
        this.sync_to_disk();
    }

    window_shall_float(wclass: string, title: string): boolean {
        for (const rule of this.float.concat(DEFAULT_FLOAT_RULES)) {
            if (rule.class) {
                if (!new RegExp(rule.class, 'i').test(wclass)) {
                    continue;
                }
            }

            if (rule.title) {
                if (!new RegExp(rule.title, 'i').test(title)) {
                    continue;
                }
            }

            return rule.disabled ? false : true;
        }

        return false;
    }

    skiptaskbar_shall_hide(meta_window: any) {
        let wmclass = meta_window.get_wm_class();
        let wmtitle = meta_window.get_title();

        if (!meta_window.is_skip_taskbar()) return false;

        for (const rule of this.skiptaskbarhidden.concat(SKIPTASKBAR_EXCEPTIONS)) {
            if (rule.class) {
                if (!new RegExp(rule.class, 'i').test(wmclass)) {
                    continue;
                }
            }

            if (rule.title) {
                if (!new RegExp(rule.title, 'i').test(wmtitle)) {
                    continue;
                }
            }

            return rule.disabled ? false : true;
        }

        return false;
    }

    reload() {
        const conf = Config.from_config();

        if (conf.tag === 0) {
            const c = conf.value;
            this.float = Array.isArray(c.float)
                ? c.float.filter(rule => rule && typeof rule === 'object'
                    && (rule.class === undefined || typeof rule.class === 'string')
                    && (rule.title === undefined || typeof rule.title === 'string'))
                : [];
            this.log_on_focus = c.log_on_focus === true;
        } else {
            console.error(`error loading conf: ${conf.why}`);
        }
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
        return JSON.stringify(this, set_to_json, 2);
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

        this.sync_to_disk();
    }

    remove_user_exception(wmclass: string | undefined, wmtitle: string | undefined) {
        const before = this.float.length;
        this.float = this.float.filter(value => !(value.class === wmclass && value.title === wmtitle));

        if (this.float.length !== before) this.sync_to_disk();
    }

    static from_json(json: string): Config {
        try {
            const parsed = JSON.parse(json);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : new Config();
        } catch (error) {
            console.error(`floating_exceptions/config: failed to parse config JSON: ${error}`);
            return new Config();
        }
    }

    private static from_config(): Result<Config> {
        const stream = Config.read();
        if (stream.tag === 1) return stream;
        let value = Config.from_json(stream.value);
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
                stream.write_all(JSON.stringify(example, undefined, 2), null);
                stream.close(null);
            }

            return { tag: 0, value: conf };
        } catch (why) {
            return { tag: 1, why: `Gio.File I/O error: ${why}` };
        }
    }

    private static read(): Result<string> {
        try {
            const file = Config.gio_file();
            if (file.tag === 1) return file;

            const [, buffer] = file.value.load_contents(null);

            return { tag: 0, value: new TextDecoder().decode(buffer) };
        } catch (why) {
            return { tag: 1, why: `failed to read o-tiling config: ${why}` };
        }
    }

    private static write(data: string): Result<null> {
        try {
            const file = Config.gio_file();
            if (file.tag === 1) return file;

            file.value.replace_contents(data, null, false, Gio.FileCreateFlags.NONE, null);

            return { tag: 0, value: null };
        } catch (why) {
            return { tag: 1, why: `failed to write to config: ${why}` };
        }
    }

    sync_to_disk() {
        const result = Config.write(this.to_json());
        if (result.tag === 1) {
            console.error(`floating_exceptions/config: failed to save config: ${result.why}`);
        }
    }
}

function set_to_json(_key: string, value: any) {
    if (typeof value === 'object' && value instanceof Set) {
        return [...value];
    }
    return value;
}
