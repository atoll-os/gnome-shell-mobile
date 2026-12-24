/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import MetaTest from 'gi://MetaTest';

import {SizeClass} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the strip with the home bar has the color of the app
// above it, also when that is not the color of the system's style, and that the
// card of the app in the overview has the same strip.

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
    await Scripting.createTestWindow({width: 300, height: 300, maximized: true});
    await Scripting.waitTestWindows();
    const [{metaWindow: window}] = global.get_window_actors();
    window.activate(global.get_current_time());

    const color = box => {
        const {red, green, blue} = box.get_theme_node().get_background_color();
        return `${red},${green},${blue}`;
    };
    const strip = Main.layoutManager.bottomPanelBox;

    // The window is light, whatever the style of the system is
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const light = color(strip);
    settings.set_string('color-scheme', 'prefer-dark');
    await Scripting.sleep(1500);
    const [pixel] = await Main.layoutManager._bottomPanelColor._screenshot.pick_color(
        Math.round(strip.width / 2), strip.y - 1);
    const edge = `${pixel.red},${pixel.green},${pixel.blue}`;
    await until(() => color(strip) === edge,
        () => `The strip is ${color(strip)} below an app that is ${edge} (${light} before)`);

    const dark = strip.has_style_class_name('dark-mode-enabled');
    if (dark !== (pixel.red < 100))
        throw new Error(`The home bar cannot be seen on ${edge}`);

    Main.overview.show();
    await Scripting.waitLeisure();
    const {_workspacesViews: views} = Main.overview._overview.controls._workspacesDisplay;
    const workspace = views[Main.layoutManager.primaryIndex].getActiveWorkspace();
    await until(() => color(workspace._bottomPanelBox) === edge,
        () => `The strip of the card is ${color(workspace._bottomPanelBox)}, not ${edge}`);

    touch.run_dispose();
}
