import Clutter from 'gi://Clutter';
import MetaTest from 'gi://MetaTest';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the top bar and the windows keep off the camera hole or
// notch of a phone, upright and turned, and that nothing changes without one.

export var METRICS = {};

// 1080 pixels at a scale of 3. A hole in the corner and a notch in the middle
const HOLE = {width: 1080, boxes: [[60, 60, 60, 60]]};
const NOTCH = {width: 1080, boxes: [[355, 0, 369, 80]]};
const DEPTH = 40;

let monitor = null;

/** @returns {void} */
export function init() {
    monitor = MetaTest.TestMonitor.new(global.context, 360, 800, 60.0);
}

/**
 * Turns the phone, or lights another monitor.
 *
 * @param {number} width - of the monitor
 * @param {number} height - of the monitor
 * @param {?number} transform - of the built-in panel, null for another monitor
 */
async function setMonitor(width, height, transform) {
    Main.layoutManager.cutout._queryTransform = () => Promise.resolve(transform);
    const manager = global.backend.get_monitor_manager();
    await new Promise(resolve => {
        const id = manager.connect('monitors-changed', () => {
            manager.disconnect(id);
            resolve();
        });
        monitor.destroy();
        monitor = MetaTest.TestMonitor.new(global.context, width, height, 60.0);
    });
    await settle();
}

/** @returns {Promise} resolved once the layout stands still */
async function settle() {
    await Scripting.waitLeisure();
    await Scripting.sleep(300);
    await Scripting.waitLeisure();
}

/**
 * run:
 */
export async function run() {
    const {layoutManager, panel} = Main;
    const {cutout, cutoutBar: bar} = layoutManager;
    layoutManager._chassisType = 'handset';
    layoutManager._updateSizeClass();
    cutout._queryTransform = () => Promise.resolve(0);
    Main.overview.hide();
    await settle();

    const failures = [];
    const check = (what, is, expected) => {
        const ok = JSON.stringify(is) === JSON.stringify(expected);
        console.log(`${what}: ${JSON.stringify(is)}${ok ? '' : ` instead of ${JSON.stringify(expected)}`}`);
        if (!ok)
            failures.push(what);
    };
    const span = actor => {
        const [x] = actor.get_transformed_position();
        return [Math.round(x), Math.round(x + actor.width)];
    };
    const rect = ({x, y, width, height}) => [x, y, width, height];
    const bannersKeepOff = () => Main.messageTray.get_constraints()[0].workArea;
    const workArea = () => rect(layoutManager.getWorkAreaForMonitor(layoutManager.primaryIndex));

    const plain = {
        left: span(panel._leftBox),
        right: span(panel._rightBox),
        height: panel.height,
        workArea: workArea(),
    };
    check('Without a hole there is no bar', [bar.visible, bar.width, bar.height], [false, 0, 0]);
    check('Without a hole the content starts at the edge', plain.left[0], 0);

    // The hole of the corner
    cutout.setPanel(HOLE);
    await settle();
    check('The clock starts after the hole', span(panel._leftBox)[0], DEPTH);
    check('The indicators stay', span(panel._rightBox), plain.right);
    check('The top bar covers the hole', panel.height, Math.max(plain.height, DEPTH));
    check('The windows start below it', workArea()[1], panel.height);
    check('The top bar is enough', [bar.visible, bar.height], [false, 0]);

    panel.set_text_direction(Clutter.TextDirection.RTL);
    await settle();
    check('From right to left the indicators start after the hole',
        span(panel._rightBox)[0], DEPTH);
    check('From right to left the clock is at the edge', span(panel._leftBox)[1], 360);
    panel.set_text_direction(Clutter.TextDirection.LTR);
    await settle();

    // Fullscreen, there is no top bar
    await Scripting.createTestWindow({width: 200, height: 200});
    await Scripting.waitTestWindows();
    for (let i = 0; i < 100 && !global.display.focus_window; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);
    }
    await settle();
    const window = global.display.focus_window;
    window.make_fullscreen();
    await settle();
    check('A fullscreen window starts below the hole',
        rect(window.get_frame_rect()), [0, DEPTH, 360, 800 - DEPTH]);
    check('A bar is over the hole', [bar.visible, bar.x, bar.y, bar.width, bar.height],
        [true, 0, 0, 360, DEPTH]);
    check('Notifications are below the hole', bannersKeepOff(), true);

    // Turned, both ways
    await setMonitor(800, 360, 1);
    check('Turned to the left, a fullscreen window is off the right side',
        rect(window.get_frame_rect()), [0, 0, 800 - DEPTH, 360]);
    await setMonitor(800, 360, 3);
    check('Turned to the right, a fullscreen window is off the left side',
        rect(window.get_frame_rect()), [DEPTH, 0, 800 - DEPTH, 360]);

    window.unmake_fullscreen();
    await settle();
    check('Turned, the bar stays', [bar.visible, bar.x, bar.y, bar.width, bar.height],
        [true, 0, 0, DEPTH, 360]);
    check('Turned, the clock starts after it', span(panel._leftBox)[0], DEPTH);
    check('Turned, the windows start after it',
        [workArea()[0], workArea()[2]], [DEPTH, 800 - DEPTH]);

    await setMonitor(800, 360, 1);
    check('On the other side, the indicators end before it',
        span(panel._rightBox)[1], 800 - DEPTH);
    check('On the other side, the windows end before it',
        [workArea()[0], workArea()[2]], [0, 800 - DEPTH]);

    // Another monitor has no hole
    window.make_fullscreen();
    await setMonitor(800, 360, null);
    check('On another monitor a fullscreen window has all of it',
        rect(window.get_frame_rect()), [0, 0, 800, 360]);
    check('On another monitor there is no bar', bar.visible, false);
    check('On another monitor notifications are at the edge', bannersKeepOff(), false);
    window.unmake_fullscreen();

    // The notch in the middle
    await setMonitor(360, 800, 0);
    cutout.setPanel(NOTCH);
    await settle();
    check('Beside a notch the clock stays', span(panel._leftBox)[0], 0);
    check('The clock ends before the notch',
        span(panel._leftBox)[1] <= Math.floor(355 / 3), true);
    check('The indicators stay beside a notch', span(panel._rightBox), plain.right);
    check('The top bar keeps its height over a flat notch', panel.height, plain.height);

    // And without one all is as before
    cutout.setPanel(null);
    await settle();
    check('Without a hole all is as before', {
        left: span(panel._leftBox),
        right: span(panel._rightBox),
        height: panel.height,
        workArea: workArea(),
    }, plain);

    await Scripting.destroyTestWindows();
    monitor.destroy();
    monitor = null;
    if (failures.length > 0)
        throw new Error(`${failures.length} failed:\n${failures.join('\n')}`);
}
