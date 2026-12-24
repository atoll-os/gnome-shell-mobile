/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests what the on-screen keyboard does to the popups of a window:
// the handle below a text cursor stays with the cursor, also right above the
// keys and while the window moves, a bubble below the text opens above it when
// the keys would cover it, and a menu that fits nowhere goes up over its label.

export var METRICS = {};

// A text field at the window's bottom edge. A tap on the upper label opens a
// menu that is too high for the room below and above it, one on the lower label
// opens and closes a bubble without a grab, as GTK's own with "Paste" is.
const CLIENT = menuHeight => `
imports.gi.versions.Gtk = '4.0';
const {Gtk} = imports.gi;
const app = new Gtk.Application({application_id: 'org.gnome.Shell.Test.KeyboardPopups'});
app.connect('activate', () => {
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    const label = new Gtk.Label({label: 'menu', vexpand: true});
    const popover = new Gtk.Popover({
        position: Gtk.PositionType.BOTTOM,
        child: new Gtk.Label({label: 'item', height_request: ${menuHeight}}),
    });
    popover.set_parent(label);
    const press = new Gtk.GestureClick();
    press.connect('released', () => popover.popup());
    label.add_controller(press);
    box.append(label);
    const view = new Gtk.TextView({top_margin: 8, bottom_margin: 8});
    const bubble = new Gtk.Popover({
        position: Gtk.PositionType.BOTTOM,
        autohide: false,
        child: new Gtk.Label({label: 'bubble', height_request: 40}),
    });
    bubble.set_parent(view);
    const button = new Gtk.Label({label: 'bubble', height_request: 60});
    const toggle = new Gtk.GestureClick();
    toggle.connect('released', () => bubble.visible ? bubble.popdown() : bubble.popup());
    button.add_controller(toggle);
    box.append(button);
    box.append(view);
    const win = new Gtk.ApplicationWindow({application: app, title: 'popups', child: box});
    win.maximize();
    win.present();
});
app.run([]);
`;

/**
 * run:
 */
export async function run() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    settings.set_boolean('screen-keyboard-enabled', true);

    // Off where there is no hardware rendering
    const stSettings = St.Settings.get();
    if (!stSettings.enable_animations)
        stSettings.uninhibit_animations();

    const fail = what => {
        throw new Error(what);
    };
    const until = async (what, condition) => {
        for (let i = 0; i < 100; i++) {
            if (condition())
                return;
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(100);
        }
        fail(`${what}: waited in vain`);
    };

    Main.overview.hide();
    await Scripting.waitLeisure();

    const {primaryMonitor} = Main.layoutManager;
    const menuHeight = Math.round(primaryMonitor.height * 0.45);
    const launcher = new Gio.SubprocessLauncher();
    launcher.setenv('GDK_DEBUG', 'no-portals', true);
    const client = launcher.spawnv(['gjs', '-c', CLIENT(menuHeight)]);
    await until('Window', () => global.display.focus_window?.title === 'popups');
    await Scripting.sleep(1000);

    const window = global.display.focus_window;
    const actor = window.get_compositor_private();
    const keyboard = Main.keyboard._keyboard;
    const monitor = Main.layoutManager.keyboardMonitor;
    const popups = () => global.get_window_actors().filter(
        a => a.meta_window.get_transient_for() === window);

    const seat = global.stage.context.get_backend().get_default_seat();
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    const tap = async (x, y) => {
        touch.notify_touch_down(GLib.get_monotonic_time(), 0, x, y);
        await Scripting.sleep(60);
        touch.notify_touch_up(GLib.get_monotonic_time(), 0);
        await Scripting.sleep(800);
    };
    const bottom = () => {
        const rect = window.get_frame_rect();
        return rect.y + rect.height;
    };

    keyboard.open();
    await Scripting.sleep(1000);
    const keys = monitor.y + monitor.height - keyboard.height;

    // The handle, which reaches over the keys
    await tap(monitor.x + monitor.width / 2, bottom() - 16);
    await until('Handle', () => popups().length > 0);
    if (!popups().some(a => a.y + a.height > keys + 1))
        fail('No popup reaches over the keys, nothing is tested');
    for (const popup of popups()) {
        if (popup.translation_y !== 0)
            fail(`The handle is ${popup.translation_y} away from its cursor`);
    }

    // On the way, up and down, it goes where the window goes
    let moving = 0;
    let apart = null;
    const paintId = global.stage.connect('after-paint', () => {
        if (actor.translation_y !== 0 && popups().length > 0)
            moving++;
        for (const popup of popups()) {
            if (Math.abs(popup.translation_y - actor.translation_y) > 0.5)
                apart ??= `${popup.translation_y} instead of ${actor.translation_y}`;
        }
    });
    keyboard.close();
    await Scripting.sleep(1000);
    keyboard.open();
    await Scripting.sleep(1000);
    global.stage.disconnect(paintId);
    if (moving < 2)
        fail(`Only ${moving} frames of a handle on the way`);
    if (apart)
        fail(`On the way the handle was moved by ${apart}`);

    // A bubble may open above the text, and it is not to be under the keys. It
    // follows the window as well, and has its place again once the keys are gone.
    const end = popup => popup.y + popup.height + popup.translation_y;
    const others = new Set(popups());
    await tap(monitor.x + monitor.width / 2, bottom() - 66);
    const bubble = popups().find(a => !others.has(a));
    if (!bubble)
        fail('No bubble');
    if (end(bubble) > keys + 1)
        fail(`The bubble ends at ${end(bubble)}, the keys begin at ${keys}`);

    const bubbleId = global.stage.connect('after-paint', () => {
        if (Math.abs(bubble.translation_y - actor.translation_y) > 0.5)
            apart ??= `${bubble.translation_y} instead of ${actor.translation_y}`;
    });
    keyboard.close();
    await Scripting.sleep(1000);
    const area = window.get_work_area_current_monitor();
    if (end(bubble) > area.y + area.height + 1)
        fail(`Without the keys the bubble ends at ${end(bubble)}`);
    keyboard.open();
    await Scripting.sleep(1000);
    global.stage.disconnect(bubbleId);
    if (apart)
        fail(`On the way the bubble was moved by ${apart}`);
    if (end(bubble) > keys + 1)
        fail(`With the keys back the bubble ends at ${end(bubble)}, they begin at ${keys}`);
    await tap(monitor.x + monitor.width / 2, bottom() - 66);

    // A menu has the focus, and it is not to be under the keys
    await tap(monitor.x + monitor.width / 2, monitor.y + 200);
    keyboard.open();
    await Scripting.sleep(1000);
    const menu = popups().find(a => a.height > menuHeight);
    if (!menu)
        fail('No menu');
    if (menu.y + menu.height <= keys)
        fail('The menu does not reach over the keys, nothing is tested');
    if (menu.y + menu.height + menu.translation_y > keys + 1)
        fail(`The menu ends at ${menu.y + menu.height + menu.translation_y}, the keys begin at ${keys}`);

    client.force_exit();
    await Scripting.sleep(500);
}
