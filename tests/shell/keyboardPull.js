/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests what a finger that pulls at the on-screen keyboard leaves
// behind when the keyboard closes meanwhile: it has to be gone, and not be on
// the screen without being open, where nothing would close it.

export var METRICS = {};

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

    // Early: with a touchscreen the keyboard of a phone gets another row
    const seat = global.stage.context.get_backend().get_default_seat();
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);

    Main.overview.hide();
    await Scripting.waitLeisure();
    await Scripting.createTestWindow({width: 300, height: 300, textInput: true});
    await Scripting.waitTestWindows();
    for (let i = 0; i < 100 && !global.display.focus_window; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);
    }
    await Scripting.sleep(500);
    global.display.focus_window.maximize();
    await Scripting.sleep(1000);

    const keyboard = Main.keyboard._keyboard;
    const {keyboardBox, keyboardMonitor: monitor} = Main.layoutManager;
    const failures = [];

    const state = () => `open ${keyboard._keyboardVisible}, on the screen ${keyboardBox.visible}, ` +
        `pulled down by ${Math.round(keyboard.translation_y)}`;
    const show = async () => {
        keyboard.open();
        await Scripting.sleep(900);
    };
    const there = what => {
        if (!keyboard._keyboardVisible || !keyboardBox.visible || keyboard.translation_y !== 0)
            failures.push(`${what}: the keyboard is not there: ${state()}`);
    };
    const gone = what => {
        if (keyboard._keyboardVisible || keyboardBox.visible)
            failures.push(`${what}: the keyboard is still there: ${state()}`);
    };

    // The finger begins on the keys: on the window it may be a tap on its text
    // field, which asks for the keyboard
    const x = monitor.x + monitor.width / 2;
    const top = () => monitor.y + monitor.height - keyboard.height;
    const now = () => GLib.get_monotonic_time();
    const down = y => touch.notify_touch_down(now(), 0, x, y);
    const up = () => touch.notify_touch_up(now(), 0);
    const move = async (from, to, steps) => {
        for (let i = 1; i <= steps; i++) {
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(12);
            touch.notify_touch_motion(now(), 0, x, from + (to - from) * i / steps);
        }
    };
    const swipe = async (from, distance) => {
        down(from);
        await move(from, from + distance, 10);
        up();
    };

    // The second swipe takes the keyboard while it still slides out, so it begins
    // at once, and far down, where there are keys yet
    for (const time of ['first', 'second']) {
        /* eslint-disable no-await-in-loop */
        await show();
        there(`Before two swipes, the ${time} time`);
        await swipe(top() + 20, 160);
        await swipe(monitor.y + monitor.height - 45, 40);
        await Scripting.sleep(1200);
        gone(`Two swipes, the ${time} time`);
        /* eslint-enable no-await-in-loop */
    }

    // Its text field goes away while the finger is on it
    await show();
    let y = top() + 20;
    down(y);
    await move(y, y + 60, 8);
    if (!(keyboard.translation_y > 0))
        failures.push(`Closed under the finger: not pulled, ${state()}`);
    keyboard.close();
    await move(y + 60, y + 70, 4);
    await Scripting.sleep(600);
    gone('Closed under the finger');
    up();
    await Scripting.sleep(300);

    // And comes back when it is only the gesture that is given up
    await show();
    there('Opened again');
    y = top() + 20;
    down(y);
    await move(y, y + 60, 8);
    keyboard._panGesture.enabled = false;
    keyboard._panGesture.enabled = true;
    await Scripting.sleep(600);
    there('Given up');
    up();
    keyboard.close();
    await Scripting.sleep(900);
    gone('Closed');

    await Scripting.destroyTestWindows();
    if (failures.length > 0)
        throw new Error(failures.join('\n'));
}
