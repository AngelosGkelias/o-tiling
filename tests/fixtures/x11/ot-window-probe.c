/*
 * Geometry/hints probe used with ot-fixture-window. Prints one line per
 * managed top-level X11 window; replaces xwininfo (not installed here).
 *
 * Build:
 *   gcc -O2 -Wall -Wextra -o /tmp/ot-window-probe \
 *       tests/fixtures/x11/ot-window-probe.c -lX11
 *
 * Run:
 *   DISPLAY=:2 XAUTHORITY=/tmp/.../.mutter-Xwaylandauth.XXXX /tmp/ot-window-probe
 */
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/Xatom.h>

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static char *get_text_property(Display *dpy, Window win, const char *name, Atom type) {
    Atom prop = XInternAtom(dpy, name, True);
    if (prop == None) return NULL;

    Atom actual_type;
    int actual_format;
    unsigned long nitems, bytes_after;
    unsigned char *data = NULL;
    if (XGetWindowProperty(dpy, win, prop, 0, 4096, False, type, &actual_type,
                           &actual_format, &nitems, &bytes_after, &data) != Success) {
        return NULL;
    }
    if (!data) return NULL;
    char *result = strndup((const char *)data, nitems);
    XFree(data);
    return result;
}

static void print_atoms(Display *dpy, Window win, const char *name) {
    Atom prop = XInternAtom(dpy, name, True);
    if (prop == None) return;
    Atom actual_type;
    int actual_format;
    unsigned long nitems, bytes_after;
    unsigned char *data = NULL;
    if (XGetWindowProperty(dpy, win, prop, 0, 32, False, XA_ATOM, &actual_type,
                           &actual_format, &nitems, &bytes_after, &data) == Success &&
        data) {
        printf(" %s=[", name);
        Atom *atoms = (Atom *)data;
        for (unsigned long i = 0; i < nitems; ++i) {
            char *n = XGetAtomName(dpy, atoms[i]);
            printf("%s%s", i ? "," : "", n ? n : "?");
            if (n) XFree(n);
        }
        printf("]");
        XFree(data);
    }
}

static void print_window(Display *dpy, Window win) {
    XWindowAttributes attrs;
    if (!XGetWindowAttributes(dpy, win, &attrs)) return;

    Window child;
    int abs_x = 0, abs_y = 0;
    XTranslateCoordinates(dpy, win, DefaultRootWindow(dpy), 0, 0, &abs_x, &abs_y, &child);

    char *title = get_text_property(dpy, win, "_NET_WM_NAME", XInternAtom(dpy, "UTF8_STRING", False));
    if (!title) title = get_text_property(dpy, win, "WM_NAME", XA_STRING);

    XClassHint class_hint = {0};
    XGetClassHint(dpy, win, &class_hint);

    printf("XID=0x%lx x=%d y=%d w=%d h=%d", (unsigned long)win, abs_x, abs_y,
           attrs.width, attrs.height);
    printf(" class=\"%s\" title=\"%s\"", class_hint.res_class ? class_hint.res_class : "",
           title ? title : "");
    if (class_hint.res_name) XFree(class_hint.res_name);
    if (class_hint.res_class) XFree(class_hint.res_class);
    if (title) XFree(title);

    XSizeHints hints;
    long supplied = 0;
    if (XGetWMNormalHints(dpy, win, &hints, &supplied)) {
        printf(" hints=");
        if (hints.flags & PMinSize) printf("min=%dx%d,", hints.min_width, hints.min_height);
        if (hints.flags & PMaxSize) printf("max=%dx%d,", hints.max_width, hints.max_height);
        if (hints.flags & PResizeInc) printf("inc=%dx%d,", hints.width_inc, hints.height_inc);
        if (!(hints.flags & (PMinSize | PMaxSize | PResizeInc))) printf("none");
    }

    Atom extents = XInternAtom(dpy, "_NET_FRAME_EXTENTS", True);
    if (extents != None) {
        Atom actual_type;
        int actual_format;
        unsigned long nitems, bytes_after;
        unsigned char *data = NULL;
        if (XGetWindowProperty(dpy, win, extents, 0, 4, False, XA_CARDINAL,
                               &actual_type, &actual_format, &nitems,
                               &bytes_after, &data) == Success &&
            data && nitems == 4) {
            long *e = (long *)data;
            printf(" extents=%ld,%ld,%ld,%ld", e[0], e[1], e[2], e[3]);
        }
        if (data) XFree(data);
    }

    print_atoms(dpy, win, "_NET_WM_WINDOW_TYPE");
    print_atoms(dpy, win, "_NET_WM_STATE");
    printf("\n");
    fflush(stdout);
}

static void walk(Display *dpy, Window win, int depth) {
    if (depth > 3) return;
    Window root_return, parent_return, *children = NULL;
    unsigned int nchildren = 0;
    if (!XQueryTree(dpy, win, &root_return, &parent_return, &children, &nchildren)) return;
    for (unsigned int i = 0; i < nchildren; ++i) {
        XWindowAttributes attrs;
        if (!XGetWindowAttributes(dpy, children[i], &attrs)) continue;
        if (attrs.map_state == IsViewable) print_window(dpy, children[i]);
        walk(dpy, children[i], depth + 1);
    }
    if (children) XFree(children);
}

int main(int argc, char **argv) {
    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) {
        fprintf(stderr, "cannot open DISPLAY=%s\n", getenv("DISPLAY") ?: "(unset)");
        return 1;
    }

    Window root = DefaultRootWindow(dpy);
    Window root_return, parent_return, *children = NULL;
    unsigned int nchildren = 0;
    if (!XQueryTree(dpy, root, &root_return, &parent_return, &children, &nchildren)) {
        XCloseDisplay(dpy);
        return 1;
    }

    if (argc > 2 && strcmp(argv[1], "-id") == 0) {
        Window wanted = (Window)strtoul(argv[2], NULL, 0);
        print_window(dpy, wanted);
    } else {
        Atom client_list = XInternAtom(dpy, "_NET_CLIENT_LIST", True);
        if (client_list != None) {
            Atom actual_type;
            int actual_format;
            unsigned long nitems, bytes_after;
            unsigned char *data = NULL;
            if (XGetWindowProperty(dpy, root, client_list, 0, 4096, False, XA_WINDOW,
                                   &actual_type, &actual_format, &nitems,
                                   &bytes_after, &data) == Success &&
                data) {
                Window *wins = (Window *)data;
                for (unsigned long i = 0; i < nitems; ++i) print_window(dpy, wins[i]);
                if (nitems == 0) walk(dpy, root, 0);
                XFree(data);
            }
        } else {
            walk(dpy, root, 0);
        }
    }

    if (children) XFree(children);
    XCloseDisplay(dpy);
    return 0;
}
