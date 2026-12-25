import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the helper that makes the test windows can close when
// a script ends with a window still open. With Vulkan the helper then waits for
// an answer of the shell, which must not be waiting for the helper itself.

export var METRICS = {};

/**
 * run:
 */
export async function run() {
    Main.overview.hide();
    await Scripting.waitLeisure();
    await Scripting.createTestWindow({width: 300, height: 300});
    await Scripting.waitTestWindows();
}
