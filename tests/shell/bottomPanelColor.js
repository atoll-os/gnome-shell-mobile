/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import MetaTest from 'gi://MetaTest';
import St from 'gi://St';
import System from 'system';

import {SizeClass} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the strip with the home bar has the color of the app
// above it, also when that is not the color of the system's style, after a switch
// between apps and after the splash screen of one, and that the card of the app
// in the overview has the same strip.

export var METRICS = {};

/**
 * run:
 */
export async function run() {
    // Only a phone has the strip
    const seat = global.stage.context.get_backend().get_default_seat();
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    MetaTest.TestMonitor.new(global.context, 360, 720, 60.0);
    const until = async (condition, what) => {
        for (let i = 0; i < 100 && !condition(); i++) {
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(100);
        }
        if (!condition())
            throw new Error(what());
    };
    await until(() => Main.layoutManager.size_class === SizeClass.XSMALL,
        () => 'The shell is not that of a phone');

    Main.overview.hide();
    await Scripting.waitLeisure();
    const createWindow = async params => {
        await Scripting.createTestWindow({width: 300, height: 300, maximized: true, ...params});
        await Scripting.waitTestWindows();
        const window = global.get_window_actors().map(actor => actor.metaWindow)
            .reduce((a, b) => a.get_stable_sequence() > b.get_stable_sequence() ? a : b);
        window.activate(global.get_current_time());
        await until(() => global.display.focus_window === window, () => 'The window has no focus');
        return window;
    };
    const window = await createWindow();

    const toString = ({red, green, blue}) => `${red},${green},${blue}`;
    const color = box => toString(box.get_theme_node().get_background_color());
    const strip = Main.layoutManager.bottomPanelBox;
    const stripColor = Main.layoutManager._bottomPanelColor;

    // The window is light, whatever the style of the system is
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const light = color(strip);
    settings.set_string('color-scheme', 'prefer-dark');
    await Scripting.sleep(1500);
    const pixel = Main.layoutManager.getBottomPanelColor(window);
    if (!pixel)
        throw new Error('The strip has the color of the style');
    const edge = toString(pixel);
    await until(() => color(strip) === edge,
        () => `The strip is ${color(strip)} below an app that is ${edge} (${light} before)`);

    const dark = strip.has_style_class_name('dark-mode-enabled');
    if (dark !== (pixel.red < 100))
        throw new Error(`The home bar cannot be seen on ${edge}`);

    // Windows that stand still: nothing corrects a color that was read too early.
    // Only the lowest row counts, so the rest has another color
    const paint = (actor, ...colors) => {
        const layout = new Clutter.BoxLayout({homogeneous: true});
        const row = new Clutter.Actor({layout_manager: layout});
        for (const [i, name] of ['yellow', ...colors].entries()) {
            const [, background] = Cogl.Color.from_string(name);
            const child = new Clutter.Actor({background_color: background, x_expand: true, y_expand: true});
            const parent = i === 0 ? actor : row;
            parent.add_child(child);
            if (i === 0)
                child.add_constraint(new Clutter.BindConstraint({source: actor, coordinate: Clutter.BindCoordinate.SIZE}));
        }
        actor.add_child(row);
        row.add_constraint(new Clutter.BindConstraint({source: actor, coordinate: Clutter.BindCoordinate.WIDTH}));
        row.add_constraint(new Clutter.AlignConstraint({source: actor, align_axis: Clutter.AlignAxis.Y_AXIS, factor: 1}));
        row.height = 1;
    };
    const check = async (win, expected, what) => {
        // longer than any animation
        await Scripting.sleep(1500);
        const read = stripColor.getWindowColor(win);
        const stored = read ? toString(read) : 'none';
        if (stored !== expected || (read && color(strip) !== expected))
            throw new Error(`${what}: the strip is ${color(strip)}, the color kept is ${stored}, not ${expected}`);
    };
    const switchTo = win => win.get_workspace().activate_with_focus(win, global.get_current_time());

    const green = await createWindow();
    await Scripting.sleep(1000);
    paint(green.get_compositor_private(), '#205020');
    const red = await createWindow();
    await Scripting.sleep(1000);
    paint(red.get_compositor_private(), '#a02020');
    for (let i = 0; i < 2; i++) {
        /* eslint-disable no-await-in-loop */
        switchTo(green);
        await check(green, '32,80,32', 'Switched to the green app');
        switchTo(red);
        await check(red, '160,32,32', 'Switched to the red app');
        /* eslint-enable no-await-in-loop */
    }

    const mixed = await createWindow();
    await Scripting.sleep(1000);
    paint(mixed.get_compositor_private(), '#101010', '#101010', '#e0e0e0');
    switchTo(red);
    await Scripting.sleep(1000);
    switchTo(mixed);
    await check(mixed, 'none', 'An edge with two colors');

    // An app that is started from its icon, below the splash screen that fades out
    const icon = new St.Icon({width: 60, height: 60, x: 150, y: 300});
    Main.uiGroup.add_child(icon);
    const app = {create_icon_texture: size => new St.Icon({icon_size: size})};
    Main.wm.workspaceTracker.maybeCreateWorkspaceForWindow(global.get_current_time(), app, icon);
    await Scripting.sleep(1000);
    const mapId = global.window_manager.connect('map', (_wm, actor) => paint(actor, '#803080'));
    const started = await createWindow();
    global.window_manager.disconnect(mapId);
    await check(started, '128,48,128', 'Started an app');
    icon.destroy();

    // The colors of apps without the focus are kept as long as their windows
    for (let i = 0; i < 3; i++) {
        System.gc();
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);
    }
    for (const actor of global.get_window_actors()) {
        if (!stripColor._colors.has(actor.metaWindow))
            throw new Error('The color of a window is lost');
    }

    // A video: 5 seconds are ten reads at the shortest interval
    await createWindow({redraws: true});
    const before = stripColor._nSamples;
    await Scripting.sleep(5000);
    const reads = stripColor._nSamples - before;
    if (reads < 2 || reads > 6)
        throw new Error(`Read ${reads} times in 5 seconds`);

    switchTo(window);
    await check(window, edge, 'Switched to the first app');

    Main.overview.show();
    await Scripting.waitLeisure();
    const {_workspacesViews: views} = Main.overview._overview.controls._workspacesDisplay;
    const workspace = views[Main.layoutManager.primaryIndex].getActiveWorkspace();
    await until(() => color(workspace._bottomPanelBox) === edge,
        () => `The strip of the card is ${color(workspace._bottomPanelBox)}, not ${edge}`);

    // The last app is closed: no other one takes its place
    await Scripting.destroyTestWindows();
    await until(() => global.get_window_actors().length === 0, () => 'The windows are still there');
    await until(() => stripColor._window === null, () => 'A closed window is kept');

    touch.run_dispose();
}
