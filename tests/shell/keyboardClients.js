/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Gio from 'gi://Gio';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests the on-screen keyboard over windows whose client does not
// do as it is asked: it cannot be that small, answers late, or goes away.

export var METRICS = {};

const MIN_HEIGHT = 600;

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

    Main.overview.hide();
    await Scripting.waitLeisure();

    const keyboard = Main.keyboard._keyboard;
    const monitor = Main.layoutManager.keyboardMonitor;
    const fail = what => {
        throw new Error(what);
    };

    const waitFocus = async focused => {
        for (let i = 0; i < 100 && !!global.display.focus_window !== focused; i++) {
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(100);
        }
    };
    const open = async height => {
        await Scripting.createTestWindow({width: 300, height, textInput: true, redraws: true});
        await Scripting.waitTestWindows();
        await waitFocus(true);
        await Scripting.sleep(500);

        const window = global.display.focus_window;
        window.maximize();
        await Scripting.sleep(1000);

        const actor = window.get_compositor_private();
        const count = {freezes: 0};
        const {freeze} = actor;
        actor.freeze = function () {
            count.freezes++;
            freeze.call(this);
        };
        return {window, actor, count, full: window.get_frame_rect().height};
    };
    const signal = (window, name) => Gio.Subprocess.new(
        ['kill', `-${name}`, `${window.get_pid()}`], Gio.SubprocessFlags.NONE).wait(null);
    const cursorAt = async y => {
        Main.inputMethod.emit('cursor-location-changed',
            new Graphene.Rect().init(monitor.x + 10, y, 1, 20));
        await Scripting.sleep(300);
    };

    // Cannot be as small as the room above the keyboard
    {
        const {window, actor, count, full} = await open(MIN_HEIGHT);
        keyboard.open();
        await Scripting.sleep(1500);
        const {height} = window.get_frame_rect();
        const top = monitor.y + monitor.height - keyboard.height;
        if (height < MIN_HEIGHT)
            fail(`Minimum height: the window is only ${height} high, nothing to test`);
        if (count.freezes !== 1)
            fail(`Minimum height: held back ${count.freezes} times`);
        await Scripting.sleep(1500);
        if (count.freezes !== 1 || keyboard._fitted.pending.length > 0)
            fail(`Minimum height: held back again, ${count.freezes} times`);

        const {y} = window.get_frame_rect();
        await cursorAt(y + 10);
        if (actor.translation_y !== 0)
            fail(`Minimum height, cursor at the top: moved by ${actor.translation_y}`);
        await cursorAt(y + height - 25);
        if (y + height - 5 + actor.translation_y > top)
            fail(`Minimum height, cursor at the bottom: moved by ${actor.translation_y}`);
        if (y + height + actor.translation_y < top - 1)
            fail(`Minimum height, cursor at the bottom: a gap, moved by ${actor.translation_y}`);

        keyboard.close();
        await Scripting.sleep(1000);
        if (window.get_frame_rect().height !== full || actor.translation_y !== 0)
            fail(`Minimum height, closed: moved by ${actor.translation_y}`);
        await Scripting.destroyTestWindows();
        await waitFocus(false);
    }

    {
        const {window, actor, count, full} = await open(300);

        // Answers only after the keyboard stopped waiting
        signal(window, 'STOP');
        keyboard.open();
        await Scripting.sleep(1200);
        if (count.freezes !== 1)
            fail(`Late: held back ${count.freezes} times`);
        signal(window, 'CONT');
        await Scripting.sleep(800);
        const small = window.get_frame_rect().height;
        if (small >= full || actor.translation_y !== 0 || keyboard._fitted.refused !== null)
            fail(`Late: ${small} high, moved by ${actor.translation_y}`);

        // From one field to the next: open again while the close still waits
        signal(window, 'STOP');
        keyboard.close();
        await Scripting.sleep(100);
        if (keyboard.translation_y !== 0 || !keyboard._fitted.onReady)
            fail('Reopened: the close did not wait');
        keyboard.open();
        let lowest = 0;
        const id = keyboard.connect('notify::translation-y',
            () => (lowest = Math.max(lowest, keyboard.translation_y)));
        await Scripting.sleep(100);
        signal(window, 'CONT');
        await Scripting.sleep(1200);
        keyboard.disconnect(id);
        if (lowest > 0 || !keyboard.visible)
            fail(`Reopened: the keyboard went down by ${lowest}`);
        if (window.get_frame_rect().height !== small || actor.translation_y !== 0)
            fail(`Reopened: ${window.get_frame_rect().height} high, moved by ${actor.translation_y}`);

        await Scripting.destroyTestWindows();
        await waitFocus(false);
        keyboard.close();
        await Scripting.sleep(500);
    }

    // Goes away: with the keyboard up, while it is asked for a size, and while
    // the keyboard waits to close
    const setMaximized = keyboard._setMaximizedVertically;
    let gone = false;
    let touched = false;
    const onUnmanaging = () => (gone = true);
    keyboard._setMaximizedVertically = function (...args) {
        touched ||= gone;
        setMaximized.apply(this, args);
    };
    for (const when of ['up', 'opening', 'closing']) {
        /* eslint-disable no-await-in-loop */
        // One that cannot be small enough is waited for the longest
        const {window} = await open(when === 'opening' ? MIN_HEIGHT : 300);
        window.connect('unmanaging', onUnmanaging);
        keyboard.open();
        await Scripting.sleep(when === 'opening' ? 300 : 800);
        if (when === 'closing') {
            signal(window, 'STOP');
            keyboard.close();
            await Scripting.sleep(50);
        }
        if ((keyboard._fitted.pending.length > 0) !== (when !== 'up'))
            fail(`Gone, ${when}: not the state to test`);

        if (when === 'closing') {
            // It is stopped, and with that the helper is gone: the last one
            await Scripting.disableHelperAutoExit();
            window.kill();
        } else {
            await Scripting.destroyTestWindows();
        }
        await waitFocus(false);
        gone = false;
        keyboard.close();
        await Scripting.sleep(800);
        if (keyboard._fitted || keyboard.visible || Main.layoutManager.keyboardBox.visible)
            fail(`Gone, ${when}: the keyboard is still there`);
        if (touched)
            fail(`Gone, ${when}: the window was still changed`);
        /* eslint-enable no-await-in-loop */
    }
}
