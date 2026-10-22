/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Shell from 'gi://Shell';

import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests reading the properties of a tray icon, here one without
// a tray client.

export var METRICS = {};

/**
 * run:
 */
export async function run() {
    const trayIcon = new Shell.TrayIcon();
    console.assert(trayIcon.pid === 0, 'Expected no pid without a tray client');
    console.assert(trayIcon.title === null, 'Expected no title without a tray client');
    trayIcon.destroy();

    await Scripting.waitLeisure();
}
