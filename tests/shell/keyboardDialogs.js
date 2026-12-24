/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests the on-screen keyboard over a dialog that is a window of its
// own, which is not maximized: it goes up only as far as its field needs, and
// its popups with it.

export var METRICS = {};

// Left between the field and the keys, as in a fullscreen window
const MARGIN = 12;

// A dialog with a field of its own kind, which reports all of itself as the
// text cursor, between two labels. With an entry in place of it for a height of 0.
const CLIENT = (above, height, below) => `
imports.gi.versions.Gtk = '4.0';
const {Gdk, GLib, Gtk} = imports.gi;
const createField = () => {
    const field = new Gtk.DrawingArea({content_width: 65, content_height: ${height}, focusable: true});
    const context = new Gtk.IMMulticontext();
    const key = new Gtk.EventControllerKey();
    key.set_im_context(context);
    field.add_controller(key);
    const focus = new Gtk.EventControllerFocus();
    focus.connect('enter', () => {
        context.set_client_widget(field);
        context.focus_in();
        context.set_cursor_location(new Gdk.Rectangle({x: 0, y: 0, width: 65, height: ${height}}));
    });
    focus.connect('leave', () => context.focus_out());
    field.add_controller(focus);
    return field;
};
const app = new Gtk.Application({application_id: 'org.gnome.Shell.Test.KeyboardDialogs'});
app.connect('activate', () => {
    const parent = new Gtk.ApplicationWindow({application: app, title: 'parent'});
    parent.maximize();
    parent.present();
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    const field = ${height} > 0 ? createField() : new Gtk.Entry({text: 'text'});
    box.append(new Gtk.Label({label: 'above', height_request: ${above}}));
    box.append(field);
    box.append(new Gtk.Label({label: 'below', height_request: ${below}}));
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
        new Gtk.Window({title: 'dialog', transient_for: parent, modal: true, child: box}).present();
        field.grab_focus();
        return false;
    });
});
app.run([]);
`;

/**
 * run:
 */
export async function run() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    settings.set_boolean('screen-keyboard-enabled', true);

    // One of the system would lie over the dialog on a low screen and take the tap
    Main.messageTray.bannerBlocked = true;

    // Off where there is no hardware rendering
    const stSettings = St.Settings.get();
    if (!stSettings.enable_animations)
        stSettings.uninhibit_animations();

    Main.overview.hide();
    await Scripting.waitLeisure();

    const keyboard = Main.keyboard._keyboard;
    const monitor = Main.layoutManager.keyboardMonitor;
    const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
    const keys = () => monitor.y + monitor.height - keyboard.height;
    const near = (a, b) => Math.abs(a - b) <= 1;

    // Early, or its first touch gets lost
    const seat = global.stage.context.get_backend().get_default_seat();
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);

    let what = '';
    const assert = (condition, message) => {
        if (!condition)
            throw new Error(`${what}: ${message}`);
    };
    const until = async (name, condition) => {
        for (let i = 0; i < 100; i++) {
            if (condition())
                return;
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(100);
        }
        assert(false, `waited in vain for ${name}`);
    };

    const withDialog = async (name, sizes, func) => {
        what = name;
        const launcher = new Gio.SubprocessLauncher();
        launcher.setenv('GDK_DEBUG', 'no-portals', true);
        const client = launcher.spawnv(['gjs', '-c', CLIENT(...sizes)]);
        await until('the dialog', () => global.display.focus_window?.title === 'dialog');
        await Scripting.sleep(500);

        const window = global.display.focus_window;
        const actor = window.get_compositor_private();
        const parent = window.get_transient_for().get_compositor_private();
        const field = () => {
            const {y1, y2} = keyboard._cursor;
            return {y1: y1 + actor.translation_y, y2: y2 + actor.translation_y};
        };
        keyboard.open();
        await Scripting.sleep(1000);
        assert(!window.maximized_vertically, 'The dialog is maximized, nothing is tested');
        await func({window, actor, parent, field});

        keyboard.close();
        await Scripting.sleep(700);
        assert(actor.translation_y === 0,
            `without the keyboard the dialog is still moved by ${actor.translation_y}`);
        client.force_exit();
        await until('the end', () => global.get_window_actors().length === 0);
    };

    keyboard.open();
    await Scripting.sleep(700);
    const room = keys() - workArea.y;
    keyboard.close();
    await Scripting.sleep(700);
    const high = Math.round(workArea.height - 130);

    await withDialog('Field at the bottom', [high, 52, 40], async ({actor, parent, field}) => {
        assert(keyboard._cursor.y2 > keys(), 'the keys would not cover the field, nothing is tested');
        assert(near(field().y2, keys() - MARGIN), `it ends at ${field().y2}, the keys begin at ${keys()}`);
        assert(parent.translation_y === 0, 'the window below moved as well');

        // Another row, as with suggestions
        const before = keys();
        keyboard.height += 30;
        await Scripting.sleep(700);
        assert(keys() < before, 'the keyboard did not grow, nothing is tested');
        assert(near(field().y2, keys() - MARGIN),
            `with a higher keyboard it ends at ${field().y2}, the keys begin at ${keys()}`);
        keyboard.set_height(-1);
        await Scripting.sleep(700);

        // As one: in every frame as far on its way as the keyboard is on its own
        const slide = async func => {
            const frames = [];
            const id = global.stage.connect('after-paint', () => {
                const shown = 1 - keyboard.translation_y / keyboard.allocation.get_height();
                if (shown > 0 && shown < 1)
                    frames.push([shown, actor.translation_y]);
            });
            const start = actor.translation_y;
            func();
            await Scripting.sleep(700);
            global.stage.disconnect(id);
            const way = start || actor.translation_y;
            assert(frames.length > 1, `only ${frames.length} frames on the way`);
            assert(way < 0, 'the dialog has no way to go');
            for (const [shown, moved] of frames)
                assert(near(moved, way * shown), `on the way it was moved by ${moved} instead of ${way * shown}`);
        };
        await slide(() => keyboard.close());
        await slide(() => keyboard.open());
    });

    await withDialog('Field at the top', [10, 40, high], ({actor}) => {
        assert(keyboard._cursor.y2 + MARGIN < keys(), 'the keys would cover the field, nothing is tested');
        assert(actor.translation_y === 0, `it was moved by ${actor.translation_y}`);
    });

    await withDialog('Field higher than the room', [40, Math.round(room) + 20, 10], ({field}) => {
        assert(keyboard._cursor.y2 > keys(), 'the keys would not cover the field, nothing is tested');
        assert(near(field().y1, workArea.y), `it begins at ${field().y1}, the work area at ${workArea.y}`);
    });

    await withDialog('Entry', [high, 0, 40], async ({window, actor}) => {
        assert(actor.translation_y < 0, 'the dialog did not move, nothing is tested');
        const rect = window.get_frame_rect();
        const {y1, y2} = keyboard._cursor;
        touch.notify_touch_down(GLib.get_monotonic_time(), 0,
            rect.x + 20, (y1 + y2) / 2 + actor.translation_y);
        await Scripting.sleep(60);
        touch.notify_touch_up(GLib.get_monotonic_time(), 0);
        const popups = () => global.get_window_actors().filter(
            a => a.meta_window.get_transient_for() === window);
        await until('a popup', () => popups().length > 0);
        await Scripting.sleep(500);
        for (const popup of popups()) {
            assert(near(popup.translation_y, actor.translation_y),
                `a popup was moved by ${popup.translation_y}, the dialog by ${actor.translation_y}`);
        }
    });

    // The shell's extensions leave a window out this way
    const {_animateWindow} = keyboard;
    keyboard._animateWindow = () => {};
    await withDialog('Left out', [high, 52, 40], ({actor}) => {
        assert(actor.translation_y === 0, `it was moved by ${actor.translation_y}`);
    });
    keyboard._animateWindow = _animateWindow;
}
