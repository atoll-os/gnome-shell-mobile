/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that a window and the on-screen keyboard move as one: in
// every painted frame the window ends where the keyboard begins, with no gap
// between them and no part of the window under the keys.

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

    // Early: with a touchscreen the keyboard of a phone gets another row, and the
    // finger below has to go down above it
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

    const window = global.display.focus_window;
    const actor = window.get_compositor_private();
    window.maximize();
    await Scripting.sleep(1000);

    const keyboard = Main.keyboard._keyboard;
    const monitor = Main.layoutManager.keyboardMonitor;
    const full = window.get_frame_rect().height;
    const area = window.get_work_area_current_monitor();

    const fail = what => {
        throw new Error(what);
    };

    // What is on the screen is the actor's place, not the window's: that may
    // be ahead of the picture. The client may have room for a shadow in it.
    let frames = null;
    let shadow = 0;
    const paintId = global.stage.connect('after-paint', () => {
        const buffer = window.get_buffer_rect();
        const frame = window.get_frame_rect();
        if (buffer.height === actor.height)
            shadow = buffer.y + buffer.height - frame.y - frame.height;
        frames?.push({
            bottom: actor.y + actor.height - shadow + actor.translation_y,
            shift: actor.translation_y,
            height: actor.height,
            pull: keyboard.translation_y,
            keys: monitor.y + monitor.height - keyboard.height + keyboard.translation_y,
        });
    });
    const record = async (action, ms) => {
        frames = [];
        await action();
        await Scripting.sleep(ms);
        const recorded = frames;
        frames = null;
        return recorded;
    };
    const together = (what, recorded) => {
        const moving = recorded.filter(f => f.pull > 0 && f.pull < keyboard.height);
        if (moving.length < 2)
            fail(`${what}: only ${moving.length} frames of the slide`);
        for (const f of recorded) {
            const expected = Math.min(f.keys, area.y + area.height);
            if (Math.abs(f.bottom - expected) > 1.5) {
                fail(`${what}: the window ends at ${f.bottom} instead of ${expected}, ` +
                    `in frame ${recorded.indexOf(f)} of ${recorded.length}`);
            }
        }
        if (moving.some(f => f.height < full))
            fail(`${what}: the window was resized during the slide`);
    };
    const fitted = what => {
        const rect = window.get_frame_rect();
        const keys = monitor.y + monitor.height - keyboard.height;
        if (rect.y !== area.y || Math.abs(rect.y + rect.height - keys) > 1 || actor.translation_y !== 0)
            fail(`${what}: at ${rect.y}+${rect.height}, moved by ${actor.translation_y}`);
    };
    const whole = what => {
        if (window.get_frame_rect().height !== full || !window.maximized_vertically || actor.translation_y !== 0)
            fail(`${what}: ${window.get_frame_rect().height} high, moved by ${actor.translation_y}`);
    };

    // The first time the keyboard is laid out, and only then it is known
    // how high it is: twice
    for (const time of ['first', 'second']) {
        // eslint-disable-next-line no-await-in-loop
        together(`Open, the ${time} time`, await record(() => keyboard.open(), 900));
        fitted(`Open, the ${time} time`);
        // eslint-disable-next-line no-await-in-loop
        together(`Close, the ${time} time`, await record(() => keyboard.close(), 900));
        whole(`Close, the ${time} time`);
    }

    // Changed its mind on the way
    await record(async () => {
        keyboard.open();
        await Scripting.sleep(60);
        keyboard.close();
        await Scripting.sleep(60);
        keyboard.open();
    }, 1000);
    fitted('Open, close and open');

    keyboard.close();
    await Scripting.sleep(900);

    // A fullscreen window goes by as much as its text cursor needs, with
    // the keyboard too
    window.make_fullscreen();
    await Scripting.sleep(600);
    for (const action of ['open', 'close']) {
        // Each time, as the client tells where its own cursor is too
        Main.inputMethod.emit('cursor-location-changed',
            new Graphene.Rect().init(monitor.x + 10, monitor.y + monitor.height - 25, 1, 20));
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(300);
        // eslint-disable-next-line no-await-in-loop
        const recorded = await record(() => keyboard[action](), 900);
        const farthest = Math.min(...recorded.map(f => f.shift));
        if (recorded.filter(f => f.shift < 0 && f.shift > farthest).length < 2)
            fail(`Fullscreen, ${action}: the window jumped`);
    }
    if (actor.translation_y !== 0)
        fail(`Fullscreen, closed: moved by ${actor.translation_y}`);
    window.unmake_fullscreen();
    await Scripting.sleep(600);

    // No motion wanted: the window changes its size and nothing else
    stSettings.inhibit_animations();
    const still = [
        ...await record(() => keyboard.open(), 700),
        ...await record(() => keyboard.close(), 700),
    ];
    stSettings.uninhibit_animations();
    if (still.some(f => f.shift !== 0))
        fail('Without animations: the window moved');
    whole('Without animations');

    // Under a finger, down and up again
    keyboard.open();
    await Scripting.sleep(900);
    const x = monitor.x + monitor.width / 2;
    const y = monitor.y + monitor.height - keyboard.height - 40;
    const pulled = await record(async () => {
        const steps = [];
        for (let i = 1; i <= 15; i++)
            steps.push(y + i * 12);
        touch.notify_touch_down(GLib.get_monotonic_time(), 0, x, y);
        for (const to of [...steps, ...steps.toReversed(), y - 20]) {
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(16);
            touch.notify_touch_motion(GLib.get_monotonic_time(), 0, x, to);
        }
        touch.notify_touch_up(GLib.get_monotonic_time(), 0);
    }, 1000);
    together('Pulled down and back', pulled);
    fitted('Pulled down and back');
    keyboard._animateHide();
    await Scripting.sleep(900);
    whole('Closed after the pull');

    global.stage.disconnect(paintId);
    await Scripting.destroyTestWindows();
}
