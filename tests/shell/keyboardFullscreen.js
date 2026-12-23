/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Gio from 'gi://Gio';
import Graphene from 'gi://Graphene';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the on-screen keyboard leaves the text cursor of a
// fullscreen window in sight, and the window where it is if there is no need.

export var METRICS = {};

/**
 * run:
 */
export async function run() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    settings.set_boolean('screen-keyboard-enabled', true);

    Main.overview.hide();
    await Scripting.waitLeisure();
    await Scripting.createTestWindow({width: 300, height: 300, textInput: true});
    await Scripting.waitTestWindows();
    for (let i = 0; i < 100 && !global.display.focus_window; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);
    }
    await Scripting.sleep(1000);

    const window = global.display.focus_window;
    const actor = window.get_compositor_private();
    window.make_fullscreen();
    await Scripting.sleep(1000);

    const keyboard = Main.keyboard._keyboard;
    const monitor = Main.layoutManager.keyboardMonitor;
    const cursorAt = async (y, height = 20) => {
        Main.inputMethod.emit('cursor-location-changed',
            new Graphene.Rect().init(monitor.x + 10, y, 1, height));
        await Scripting.sleep(300);
    };
    const check = (what, ok) => {
        if (!ok)
            throw new Error(`${what}: the window is at ${actor.translation_y}`);
    };

    // A video or a game: nobody told where a cursor is
    keyboard._cursor = null;
    keyboard.open();
    await Scripting.sleep(500);
    check('No text cursor', actor.translation_y === 0);

    const top = monitor.y + monitor.height - keyboard.allocation.get_height();
    const bottom = monitor.y + monitor.height;

    await cursorAt(monitor.y + 50);
    check('Cursor above the keyboard', actor.translation_y === 0);

    await cursorAt(bottom - 25);
    const shifted = actor.translation_y;
    check('Cursor under the keyboard', shifted < 0 && bottom - 5 + shifted <= top);
    check('No gap above the keyboard', bottom + shifted >= top - 1);

    await cursorAt(bottom - 60);
    check('Cursor a few lines up, still in sight', actor.translation_y === shifted);

    await cursorAt(monitor.y + 20);
    check('Cursor at the top', actor.translation_y > shifted &&
        monitor.y + 20 + actor.translation_y >= monitor.y);

    await cursorAt(bottom - 25);
    check('Cursor at the bottom again', actor.translation_y === shifted);
    window.unmake_fullscreen();
    await Scripting.sleep(1000);
    check('Not fullscreen any more', actor.translation_y === 0);

    window.make_fullscreen();
    await Scripting.sleep(1000);
    await cursorAt(bottom - 25);
    check('Fullscreen again', actor.translation_y === shifted);
    keyboard.close();
    await Scripting.sleep(500);
    check('Keyboard closed', actor.translation_y === 0);

    await Scripting.destroyTestWindows();
}
