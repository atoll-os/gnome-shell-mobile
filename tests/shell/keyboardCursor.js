/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {SizeClass} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that a finger that slides sideways on the space bar moves
// the text cursor, and that taps and long presses stay what they are.

export var METRICS = {};

const TEXT = 'The quick brown fox jumps over the lazy dog';

function assert(condition, what) {
    if (!condition)
        throw new Error(what);
}

/**
 * run:
 */
export async function run() {
    // First, as it changes the size class
    const seat = global.stage.context.get_backend().get_default_seat();
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);

    const sources = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    sources.set_value('sources', new GLib.Variant('a(ss)', [['xkb', 'us'], ['xkb', 'de']]));
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    settings.set_boolean('screen-keyboard-enabled', true);
    Main.overview.hide();
    await Scripting.waitLeisure();

    Main.layoutManager._sizeClass = SizeClass.XSMALL;
    const keyboard = Main.keyboard._keyboard;
    keyboard._updateKeys();

    const entry = new St.Entry({text: TEXT, y: 100, width: 300});
    Main.uiGroup.add_child(entry);
    entry.grab_key_focus();
    const open = async () => {
        keyboard.open();
        for (let i = 0; i < 100 && !(keyboard.mapped && keyboard.translation_y === 0); i++) {
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(100);
        }
        await Scripting.sleep(500);
    };
    await open();

    let typed = '';
    keyboard._keyboardController.commit = text => {
        typed += text;
        return Promise.resolve();
    };

    const find = (accept, actor = keyboard._currentPage) => {
        if (actor.keyButton)
            return accept(actor) ? actor : null;
        for (const child of actor.get_children()) {
            const key = find(accept, child);
            if (key)
                return key;
        }
        return null;
    };
    const center = key => {
        const {origin, size} = key.get_transformed_extents();
        return [origin.x + size.width / 2, origin.y + size.height / 2];
    };
    const space = () => find(key => key._commitString === ' ');
    const now = () => GLib.get_monotonic_time();

    // Goes along the x offsets to the start, in small motions
    const slide = async (offsets, {from = 0, down = 0, dy = 0, hold = 20, wait = 0} = {}) => {
        const [x, middle] = center(space());
        const y = middle + down;
        const start = x + from;
        let at = 0;
        touch.notify_touch_down(now(), 0, start, y);
        await Scripting.sleep(hold);
        for (const offset of offsets) {
            const n = Math.max(1, Math.ceil(Math.hypot(offset - at, dy) / 6));
            for (let i = 1; i <= n; i++) {
                touch.notify_touch_motion(now(), 0,
                    start + at + (offset - at) * i / n, y + dy * i / n);
                // eslint-disable-next-line no-await-in-loop
                await Scripting.sleep(10);
            }
            at = offset;
        }
        await Scripting.sleep(wait);
        touch.notify_touch_up(now(), 0);
        await Scripting.sleep(200);
    };
    const check = async (what, expected, ...args) => {
        entry.clutter_text.set_cursor_position(20);
        typed = '';
        await slide(...args);
        const moved = entry.clutter_text.get_cursor_position() - 20;
        assert(expected.includes(moved), `${what}: the cursor moved by ${moved}`);
        assert(typed === '', `${what}: typed "${typed}"`);
        assert(!keyboard._languagePopup, `${what}: opened the menu`);
        assert(!space().keyButton.has_style_pseudo_class('active'), `${what}: still pressed`);
        assert(entry.text === TEXT, `${what}: the text is "${entry.text}"`);
    };

    // One step after 16 pixels, then one each 10
    await check('To the right', [9, 10], [104]);
    await check('To the left', [-9, -10], [-104]);
    await check('There and back', [-1, 0, 1], [64, 0]);
    // Off the space bar, onto the next key, before it is a slide
    await check('From the edge', [7, 8], [84], {from: space().width / 2 - 6});
    await check('Held after the slide', [5, 6], [64], {wait: 900});

    // Typing is not that exact
    typed = '';
    entry.clutter_text.set_cursor_position(20);
    await slide([12]);
    assert(typed === ' ', `A tap that slips typed "${typed}"`);
    assert(entry.clutter_text.get_cursor_position() === 20, 'A tap that slips moved the cursor');

    // On its way at a leisurely pace
    typed = '';
    await slide([12], {wait: 900});
    assert(!keyboard._languagePopup, 'A slow slide opened the menu');

    // The other thumb comes first
    typed = '';
    entry.clutter_text.set_cursor_position(20);
    const letter = center(find(key => key._commitString === 'g'));
    const [x, y] = center(space());
    touch.notify_touch_down(now(), 0, x, y);
    await Scripting.sleep(30);
    touch.notify_touch_down(now(), 1, ...letter);
    await Scripting.sleep(30);
    for (let i = 1; i <= 8; i++) {
        touch.notify_touch_motion(now(), 0, x + i * 8, y);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(10);
    }
    touch.notify_touch_up(now(), 1);
    touch.notify_touch_up(now(), 0);
    await Scripting.sleep(200);
    assert(typed === ' g', `Two thumbs typed "${typed}"`);
    assert(entry.clutter_text.get_cursor_position() === 20, 'Two thumbs moved the cursor');

    // The menu is open before the finger goes on
    typed = '';
    await slide([-64], {hold: 900});
    assert(keyboard._languagePopup?.isOpen, 'A long press opened no menu');
    assert(entry.clutter_text.get_cursor_position() === 20, 'A long press moved the cursor');
    assert(typed === '', `A long press typed "${typed}"`);
    keyboard._languagePopup.close();

    // Also after a way up, too far to become a slide and not yet the edge's
    typed = '';
    await slide([1], {down: space().height / 2 - 4, dy: -20, wait: 900});
    assert(typed === '', `A long press after a way up typed "${typed}"`);
    assert(keyboard._languagePopup?.isOpen, 'A long press after a way up opened no menu');
    keyboard._languagePopup.close();

    keyboard.close();
    entry.hide();

    // Over a window the bottom edge has its own swipes, and the space bar's
    // lower half is near it. Sideways is the cursor's, up is still the edge's.
    await Scripting.createTestWindow({width: 300, height: 300, textInput: true});
    await Scripting.waitTestWindows();
    const [{metaWindow: window}] = global.get_window_actors();
    Main.overview.hide();
    window.activate(global.get_current_time());
    await Scripting.sleep(1000);
    await open();
    assert(!Main.overview.visible, 'The overview is still there');

    const sent = [];
    keyboard._keyboardController.keyvalPress = keyval => sent.push(Number(keyval));
    keyboard._keyboardController.keyvalRelease = () => {};
    const down = space().height / 2 - 4;
    await slide([-64], {down});
    assert([5, 6].includes(sent.length) && sent.every(k => k === Clutter.KEY_Left),
        `Over a window, sent ${sent.join()}`);
    assert(global.workspace_manager.get_active_workspace_index() === 0,
        'A slide switched the workspace');
    assert(keyboard.visible, 'A slide closed the keyboard');

    sent.length = 0;
    await slide([1], {down, dy: -300});
    assert(sent.length === 0, `A swipe up sent ${sent.join()}`);

    keyboard.close();
    await Scripting.destroyTestWindows();
    await Scripting.sleep(500);
}
