/*
 * X11 window fixture for testing late metadata and sizing on GNOME/XWayland.
 *
 * Build:
 *   gcc -O2 -Wall -Wextra -o /tmp/ot-fixture-window \
 *       tests/fixtures/x11/ot-fixture-window.c -lX11
 *
 * Run:
 *   DISPLAY=:2 /tmp/ot-fixture-window --mode fixed
 *   DISPLAY=:2 /tmp/ot-fixture-window --mode late-title-float
 *
 * Each process prints "XID <hex>" after mapping so scripts can xprop/xwininfo
 * the exact window. Modes are independent; run several processes for layouts.
 */
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/Xatom.h>
#include <X11/Xos.h>

#include <errno.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/select.h>
#include <sys/time.h>
#include <unistd.h>

typedef struct {
    const char *name;
    const char *title;
    int width;
    int height;
    int min_width;
    int min_height;
    int max_width;
    int max_height;
    bool late_class;
    bool late_title_float;
    bool late_dialog_type;
    bool late_fixed;
    bool maximized_at_map;
    bool fullscreen_at_map;
    bool toggle_minimize;
    bool unfullscreen_after;
    int late_class_delay_ms;
    int late_resize_width;
    int late_resize_height;
} Fixture;

static volatile sig_atomic_t running = 1;

static void on_signal(int sig) {
    (void)sig;
    running = 0;
}

static long now_ms(void) {
    struct timeval tv;
    gettimeofday(&tv, NULL);
    return tv.tv_sec * 1000L + tv.tv_usec / 1000L;
}

static void set_class(Display *dpy, Window win, const char *instance, const char *klass) {
    XClassHint hint = {.res_name = (char *)instance, .res_class = (char *)klass};
    XSetClassHint(dpy, win, &hint);
}

static void set_title(Display *dpy, Window win, const char *title) {
    XStoreName(dpy, win, title);
    XChangeProperty(dpy, win, XInternAtom(dpy, "_NET_WM_NAME", False),
                    XInternAtom(dpy, "UTF8_STRING", False), 8, PropModeReplace,
                    (const unsigned char *)title, (int)strlen(title));
}

static void set_size_hints(Display *dpy, Window win, const Fixture *f) {
    XSizeHints hints;
    memset(&hints, 0, sizeof hints);
    hints.flags = 0;

    if (f->max_width > 0) {
        hints.flags |= PMinSize | PMaxSize;
        hints.min_width = f->min_width;
        hints.min_height = f->min_height;
        hints.max_width = f->max_width;
        hints.max_height = f->max_height;
    } else if (f->min_width > 0) {
        hints.flags |= PMinSize;
        hints.min_width = f->min_width;
        hints.min_height = f->min_height;
    }

    XSetWMNormalHints(dpy, win, &hints);
}

static void set_net_wm_state(Display *dpy, Window win, const char *state) {
    Atom wm_state = XInternAtom(dpy, "_NET_WM_STATE", False);
    Atom value = XInternAtom(dpy, state, False);
    XChangeProperty(dpy, win, wm_state, XA_ATOM, 32, PropModeReplace,
                    (const unsigned char *)&value, 1);
}

static void set_net_wm_type(Display *dpy, Window win, const char *type) {
    Atom wm_type = XInternAtom(dpy, "_NET_WM_WINDOW_TYPE", False);
    Atom value = XInternAtom(dpy, type, False);
    XChangeProperty(dpy, win, wm_type, XA_ATOM, 32, PropModeReplace,
                    (const unsigned char *)&value, 1);
}

static void set_wm_protocols(Display *dpy, Window win, Atom wm_delete) {
    XSetWMProtocols(dpy, win, &wm_delete, 1);
}

static void paint(Display *dpy, Window win, int width, int height, unsigned long pixel) {
    GC gc = XCreateGC(dpy, win, 0, NULL);
    XSetForeground(dpy, gc, pixel);
    XFillRectangle(dpy, win, gc, 0, 0, (unsigned)width, (unsigned)height);
    XFreeGC(dpy, gc);
}

static void print_windows(Window *wins, int count) {
    for (int i = 0; i < count; ++i) {
        printf("XID 0x%lx\n", (unsigned long)wins[i]);
    }
    fflush(stdout);
}

static void run(Display *dpy, Fixture *f) {
    int screen = DefaultScreen(dpy);
    Window root = RootWindow(dpy, screen);
    unsigned long white = WhitePixel(dpy, screen);
    unsigned long black = BlackPixel(dpy, screen);
    Atom wm_delete = XInternAtom(dpy, "WM_DELETE_WINDOW", False);

    int count = f->name && strcmp(f->name, "two-fixed") == 0 ? 2 : 1;
    Window wins[2];
    long start = now_ms();

    for (int i = 0; i < count; ++i) {
        wins[i] = XCreateSimpleWindow(dpy, root, 60 + i * 40, 60 + i * 40,
                                      (unsigned)f->width, (unsigned)f->height,
                                      1, black, white);
        XSelectInput(dpy, wins[i], ExposureMask | StructureNotifyMask | KeyPressMask);
        set_wm_protocols(dpy, wins[i], wm_delete);

        if (f->late_class) {
            /* No WM_CLASS at map: Mutter reports null until the property arrives. */
            XDeleteProperty(dpy, wins[i], XInternAtom(dpy, "WM_CLASS", False));
            set_title(dpy, wins[i], i == 0 ? "fixture-late-class" : "fixture-late-class-2");
        } else if (f->late_title_float) {
            set_class(dpy, wins[i], "fixture-late-title", "fixture-late-title");
            set_title(dpy, wins[i], "fixture-late-title");
        } else if (f->late_dialog_type) {
            set_class(dpy, wins[i], "fixture-late-type", "fixture-late-type");
            set_title(dpy, wins[i], "fixture-late-type");
            /* Starts as a normal window; becomes a dialog 1.5 s after map. */
            set_net_wm_type(dpy, wins[i], "_NET_WM_WINDOW_TYPE_NORMAL");
        } else if (f->late_fixed) {
            set_class(dpy, wins[i], "fixture-late-fixed", "fixture-late-fixed");
            set_title(dpy, wins[i], "fixture-late-fixed");
        } else {
            set_class(dpy, wins[i], f->name, f->name);
            set_title(dpy, wins[i], f->title ? f->title : f->name);
        }

        set_size_hints(dpy, wins[i], f);
        if (f->maximized_at_map) {
            Atom states[2] = {
                XInternAtom(dpy, "_NET_WM_STATE_MAXIMIZED_VERT", False),
                XInternAtom(dpy, "_NET_WM_STATE_MAXIMIZED_HORZ", False),
            };
            XChangeProperty(dpy, wins[i], XInternAtom(dpy, "_NET_WM_STATE", False),
                            XA_ATOM, 32, PropModeReplace,
                            (const unsigned char *)states, 2);
        }
        if (f->fullscreen_at_map) set_net_wm_state(dpy, wins[i], "_NET_WM_STATE_FULLSCREEN");

        XMapWindow(dpy, wins[i]);
    }

    print_windows(wins, count);
    bool did_late_class = false;
    bool did_late_title = false;
    bool did_late_type = false;
    bool did_late_fixed = false;
    bool did_late_resize = false;
    bool did_iconify = false;
    bool did_restore = false;
    bool did_unfullscreen = false;

    while (running) {
        while (XPending(dpy)) {
            XEvent ev;
            XNextEvent(dpy, &ev);
            if (ev.type == Expose && ev.xexpose.count == 0) {
                paint(dpy, ev.xexpose.window, f->width, f->height, white);
            } else if (ev.type == ClientMessage &&
                       (Atom)ev.xclient.data.l[0] == wm_delete) {
                running = 0;
            } else if (ev.type == KeyPress) {
                running = 0;
            }
        }

        long elapsed = now_ms() - start;
        long class_delay = f->late_class_delay_ms > 0 ? f->late_class_delay_ms : 1500;
        if (elapsed > class_delay && !did_late_class && f->late_class) {
            did_late_class = true;
            for (int i = 0; i < count; ++i) {
                set_class(dpy, wins[i], "fixture-late-class", "fixture-late-class");
            }
            XFlush(dpy);
        }
        if (elapsed > 1500 && !did_late_title && f->late_title_float) {
            did_late_title = true;
            for (int i = 0; i < count; ++i) {
                /* Matches the built-in JavaEmbeddedFrame floating rule. */
                set_title(dpy, wins[i], "JavaEmbeddedFrame");
            }
            XFlush(dpy);
        }
        if (elapsed > 1500 && !did_late_type && f->late_dialog_type) {
            did_late_type = true;
            for (int i = 0; i < count; ++i) {
                set_net_wm_type(dpy, wins[i], "_NET_WM_WINDOW_TYPE_DIALOG");
            }
            XFlush(dpy);
        }
        if (elapsed > 1500 && !did_late_fixed && f->late_fixed) {
            did_late_fixed = true;
            for (int i = 0; i < count; ++i) {
                Fixture fixed = *f;
                fixed.min_width = 1200;
                fixed.min_height = 900;
                fixed.max_width = 1200;
                fixed.max_height = 900;
                set_size_hints(dpy, wins[i], &fixed);
            }
            XFlush(dpy);
        }
        if (elapsed > 2500 && !did_unfullscreen && f->unfullscreen_after) {
            did_unfullscreen = true;
            Atom empty = None;
            XChangeProperty(dpy, wins[0], XInternAtom(dpy, "_NET_WM_STATE", False),
                            XA_ATOM, 32, PropModeReplace,
                            (const unsigned char *)&empty, 0);
            XFlush(dpy);
        }
        if (elapsed > 1200 && !did_iconify && f->toggle_minimize) {
            did_iconify = true;
            XIconifyWindow(dpy, wins[0], screen);
            XFlush(dpy);
        }
        if (elapsed > 2600 && !did_restore && f->toggle_minimize) {
            did_restore = true;
            for (int i = 0; i < count; ++i) XMapRaised(dpy, wins[i]);
            XFlush(dpy);
        }
        if (elapsed > 1500 && !did_late_resize && f->late_resize_width > 0) {
            did_late_resize = true;
            for (int i = 0; i < count; ++i) {
                XResizeWindow(dpy, wins[i], (unsigned)f->late_resize_width,
                              (unsigned)f->late_resize_height);
            }
            XFlush(dpy);
        }

        fd_set fds;
        FD_ZERO(&fds);
        FD_SET(ConnectionNumber(dpy), &fds);
        struct timeval timeout = {.tv_sec = 0, .tv_usec = 50000};
        select(ConnectionNumber(dpy) + 1, &fds, NULL, NULL, &timeout);
    }

    for (int i = 0; i < count; ++i) XDestroyWindow(dpy, wins[i]);
    XFlush(dpy);
}

static void usage(const char *argv0) {
    fprintf(stderr,
            "usage: %s --mode MODE [--width N --height N]\n"
            "modes: normal, fixed, min, two-fixed, late-class, late-title-float,\n"
            "       late-dialog-type, late-fixed, maximized-at-map,\n"
            "       fullscreen-at-map, late-resize\n",
            argv0);
}

int main(int argc, char **argv) {
    Fixture f = {
        .name = "fixture-normal",
        .title = "Fixture Normal",
        .width = 900,
        .height = 600,
    };
    const char *mode = "normal";

    for (int i = 1; i < argc; ++i) {
        if (strcmp(argv[i], "--mode") == 0 && i + 1 < argc) {
            mode = argv[++i];
        } else if (strcmp(argv[i], "--width") == 0 && i + 1 < argc) {
            f.width = atoi(argv[++i]);
        } else if (strcmp(argv[i], "--height") == 0 && i + 1 < argc) {
            f.height = atoi(argv[++i]);
        } else if (strcmp(argv[i], "--help") == 0) {
            usage(argv[0]);
            return 0;
        }
    }

    if (strcmp(mode, "normal") == 0) {
        f.name = "fixture-normal";
        f.title = "Fixture Normal";
    } else if (strcmp(mode, "fixed") == 0) {
        f.name = "fixture-fixed";
        f.title = "Fixture Fixed 1200x900";
        f.width = 1200;
        f.height = 900;
        f.min_width = 1200;
        f.min_height = 900;
        f.max_width = 1200;
        f.max_height = 900;
    } else if (strcmp(mode, "fixed-no-max-height") == 0) {
        f.name = "fixture-fixed-nomaxh";
        f.title = "Fixture Fixed NoMaxH 1200x900";
        f.width = 1200;
        f.height = 900;
        f.min_width = 1200;
        f.min_height = 900;
        f.max_width = 1200;
        f.max_height = 1048;
    } else if (strcmp(mode, "fixed-tall") == 0) {
        f.name = "fixture-fixed-tall";
        f.title = "Fixture Fixed Tall 1200x1048";
        f.width = 1200;
        f.height = 1048;
        f.min_width = 1200;
        f.min_height = 1048;
        f.max_width = 1200;
        f.max_height = 1048;
    } else if (strcmp(mode, "min") == 0) {
        f.name = "fixture-min";
        f.title = "Fixture Min 1000x800";
        f.width = 1400;
        f.height = 900;
        f.min_width = 1000;
        f.min_height = 800;
        f.max_width = 4000;
        f.max_height = 4000;
    } else if (strcmp(mode, "two-fixed") == 0) {
        f.name = "two-fixed";
        f.title = "Fixture Fixed A";
        f.width = 1200;
        f.height = 900;
        f.min_width = 1200;
        f.min_height = 900;
        f.max_width = 1200;
        f.max_height = 900;
    } else if (strcmp(mode, "late-class") == 0) {
        f.name = "late-class";
        f.title = "Fixture Late Class";
        f.late_class = true;
    } else if (strcmp(mode, "late-class-fixed") == 0) {
        f.name = "late-class-fixed";
        f.title = "Fixture Late Class Fixed 1200x900";
        f.late_class = true;
        f.late_class_delay_ms = 3500;
        f.width = 1200;
        f.height = 900;
        f.min_width = 1200;
        f.min_height = 900;
        f.max_width = 1200;
        f.max_height = 900;
    } else if (strcmp(mode, "late-title-float") == 0) {
        f.name = "late-title-float";
        f.title = "Fixture Late Title";
        f.late_title_float = true;
    } else if (strcmp(mode, "late-dialog-type") == 0) {
        f.name = "late-dialog-type";
        f.title = "Fixture Late Dialog Type";
        f.late_dialog_type = true;
    } else if (strcmp(mode, "late-fixed") == 0) {
        f.name = "late-fixed";
        f.title = "Fixture Late Fixed";
        f.late_fixed = true;
    } else if (strcmp(mode, "fullscreen-toggle") == 0) {
        f.name = "fixture-fullscreen-toggle";
        f.title = "Fixture Fullscreen Toggle";
        f.fullscreen_at_map = true;
        f.unfullscreen_after = true;
    } else if (strcmp(mode, "maximized-at-map") == 0) {
        f.name = "fixture-maximized";
        f.title = "Fixture Maximized At Map";
        f.maximized_at_map = true;
    } else if (strcmp(mode, "fullscreen-at-map") == 0) {
        f.name = "fixture-fullscreen";
        f.title = "Fixture Fullscreen At Map";
        f.fullscreen_at_map = true;
    } else if (strcmp(mode, "tile-via-unminimize") == 0) {
        f.name = "fixture-unminimize";
        f.title = "Fixture Unminimize";
        f.toggle_minimize = true;
    } else if (strcmp(mode, "fixed-toggle") == 0) {
        f.name = "fixture-fixed-toggle";
        f.title = "Fixture Fixed Toggle 1200x900";
        f.width = 1200;
        f.height = 900;
        f.min_width = 1200;
        f.min_height = 900;
        f.max_width = 1200;
        f.max_height = 900;
        f.toggle_minimize = true;
    } else if (strcmp(mode, "late-resize") == 0) {
        f.name = "fixture-late-resize";
        f.title = "Fixture Late Resize";
        f.late_resize_width = 1600;
        f.late_resize_height = 1000;
    } else {
        usage(argv[0]);
        return 2;
    }

    signal(SIGINT, on_signal);
    signal(SIGTERM, on_signal);

    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) {
        fprintf(stderr, "cannot open display %s: %s\n", getenv("DISPLAY") ?: "(unset)",
                strerror(errno));
        return 1;
    }

    run(dpy, &f);
    XCloseDisplay(dpy);
    return 0;
}
