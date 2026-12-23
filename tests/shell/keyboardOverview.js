/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Keyboard from 'resource:///org/gnome/shell/ui/keyboard.js';
import {SizeClass} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests what happens to a window and the on-screen keyboard above
// which it was fitted when the overview opens: the keyboard goes, the window's
// card can never be looked through, and both are back after a swipe that was
// given up.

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

    // Before anything is measured: on a small monitor it makes the shell a phone's,
    // and that has a bottom panel
    const seat = global.stage.context.get_backend().get_default_seat();
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);

    Main.overview.hide();
    await Scripting.waitLeisure();
    await Scripting.createTestWindow({width: 300, height: 300, textInput: true, redraws: true});
    await Scripting.waitTestWindows();
    const until = async condition => {
        for (let i = 0; i < 150 && !condition(); i++) {
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(100);
        }
    };
    const [{metaWindow: window}] = global.get_window_actors();
    window.activate(global.get_current_time());
    await until(() => global.display.focus_window === window);
    window.maximize();
    await until(() => window.maximized_vertically && window.get_frame_rect().height > 300);
    await Scripting.sleep(500);

    const {keyboardMonitor: monitor} = Main.layoutManager;
    const keyboard = Main.keyboard._keyboard;
    const full = window.get_frame_rect().height;
    const fail = what => {
        throw new Error(what);
    };

    // A shell extension may hold close() back until the finger lifts, and the
    // finger that swipes is never seen to
    const {close} = Keyboard.Keyboard.prototype;
    Keyboard.Keyboard.prototype.close = () => {};

    // How much of the window's card nothing is drawn on
    let holes = null;
    const paintId = global.stage.connect('after-paint', () => {
        if (!holes || !Main.overview._overview.mapped ||
            Main.layoutManager.size_class !== SizeClass.XSMALL)
            return;

        const {_workspacesViews: views} = Main.overview._overview.controls._workspacesDisplay;
        const workspace = views[Main.layoutManager.primaryIndex].getActiveWorkspace();
        const area = workspace._container.allocation.get_height();
        const panel = area * Main.layoutManager.bottomPanelBox.height /
            (full + Main.layoutManager.bottomPanelBox.height);
        const drawn = [...workspace._windows, workspace._fill]
            .filter(actor => actor?.allocation.get_height() > 0)
            .map(actor => actor.allocation.y2);
        holes.push(area - Math.max(0, ...drawn) - (workspace._bottomPanelBox?.visible ? panel : 0));
    });
    const noHole = what => {
        const worst = Math.max(0, ...holes);
        holes = null;
        if (worst > 1)
            fail(`${what}: ${worst} rows of the card can be looked through`);
    };

    const fitted = what => {
        const rect = window.get_frame_rect();
        const keys = monitor.y + monitor.height - keyboard.height;
        if (!keyboard._keyboardVisible || keyboard.translation_y !== 0)
            fail(`${what}: the keyboard is not there`);
        if (Math.abs(rect.y + rect.height - keys) > 1)
            fail(`${what}: the window ends at ${rect.y + rect.height}, the keyboard begins at ${keys}`);
    };
    const gone = what => {
        if (keyboard._keyboardVisible || Main.layoutManager.keyboardBox.visible)
            fail(`${what}: the keyboard is still there`);
        if (window.get_frame_rect().height !== full)
            fail(`${what}: the window is ${window.get_frame_rect().height} high instead of ${full}`);
    };
    const show = async () => {
        keyboard.open();
        await Scripting.sleep(900);
        fitted('Opened');
    };

    const swipe = async points => {
        const now = () => GLib.get_monotonic_time();
        touch.notify_touch_down(now(), 0, ...points[0]);
        for (const [x, y] of points.slice(1)) {
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(16);
            touch.notify_touch_motion(now(), 0, x, y);
        }
        await Scripting.sleep(16);
        touch.notify_touch_up(now(), 0);
        await Scripting.sleep(1200);
    };
    const line = (dx, dy, n) => Array.from({length: n + 1}, (_, i) => [
        monitor.x + monitor.width / 3 + dx * i / n,
        monitor.y + monitor.height - 4 + dy * i / n,
    ]);
    const back = points => [...points, ...points.toReversed(), points[0]];

    // Swipes that are given up: all is as it was
    const {currentFocus} = Main.inputMethod;
    for (const [what, points] of [
        ['Swiped up and back', back(line(0, -monitor.height / 4, 14))],
        ['Swiped left and back', back(line(-monitor.width / 4, 0, 14))],
        // There is no workspace on that side
        ['Swiped right and back', back(line(monitor.width / 4, 0, 14))],
    ]) {
        // On a wide monitor that is far enough for the next workspace
        if (points[1][0] !== points[0][0] &&
            Main.layoutManager.size_class !== SizeClass.XSMALL)
            continue;

        // eslint-disable-next-line no-await-in-loop
        await show();
        holes = [];
        // eslint-disable-next-line no-await-in-loop
        await swipe(points);
        noHole(what);
        if (Main.overview.visible)
            fail(`${what}: the overview is there`);
        fitted(what);
        if (Main.inputMethod.currentFocus !== currentFocus)
            fail(`${what}: the text field lost the focus`);
    }

    // Swiped to the next workspace, and there the way back past an end again
    if (Main.layoutManager.size_class === SizeClass.XSMALL) {
        const {workspace_manager: workspaceManager} = global;
        const active = () => workspaceManager.get_active_workspace_index();

        await swipe(line(-monitor.width / 4, 0, 14));
        if (active() !== 1)
            fail(`Swiped left: on workspace ${active()} instead of 1`);
        await swipe(line(monitor.width / 4, 0, 14));
        if (active() !== 0)
            fail(`Swiped right: on workspace ${active()} instead of 0`);
        await until(() => global.display.focus_window === window);
    }

    // Swiped up
    await show();
    holes = [];
    await swipe(line(0, -monitor.height / 2, 14));
    noHole('Swiped up');
    if (!Main.overview.visible)
        fail('Swiped up: no overview');
    gone('Swiped up');

    // Search opens the keyboard, and the window behind stays as it is
    keyboard.open();
    await Scripting.sleep(900);
    if (window.get_frame_rect().height !== full)
        fail('Search: the window was resized');
    Main.overview.hide();
    await Scripting.sleep(900);
    gone('Left the search');

    // Without a finger, and with a client that does not draw for a while
    await show();
    const signal = name => Gio.Subprocess.new(
        ['kill', `-${name}`, `${window.get_pid()}`], Gio.SubprocessFlags.NONE).wait(null);
    signal('STOP');
    holes = [];
    Main.overview.show();
    await Scripting.sleep(900);
    signal('CONT');
    noHole('A slow client');
    await Scripting.sleep(500);
    gone('A slow client');
    Main.overview.hide();
    await Scripting.sleep(500);

    Keyboard.Keyboard.prototype.close = close;
    global.stage.disconnect(paintId);
    await Scripting.destroyTestWindows();
}
