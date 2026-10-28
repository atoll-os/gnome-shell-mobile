/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the shell shuts down cleanly with the key focus in
// the app grid: the overview controls destroy the search entry before the app
// grid, whose destruction changes the key focus while the search controller
// is still around.

export var METRICS = {};

/**
 * run:
 */
export async function run() {
    Main.overview.showApps();
    await Scripting.waitLeisure();

    const appDisplay = Main.overview._overview.controls._appDisplay;
    appDisplay.grab_key_focus();
    await Scripting.waitLeisure();
    console.assert(global.stage.get_key_focus() === appDisplay,
        'Expected the app grid to have the key focus');
}
