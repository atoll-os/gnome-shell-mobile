/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the shell shuts down cleanly with a search active
// in the overview: the overview controls destroy the search entry before the
// search controller, which must not reset it then.

export var METRICS = {};

/**
 * run:
 */
export async function run() {
    Main.overview.show();
    await Scripting.waitLeisure();

    Main.overview.searchEntry.text = 'shutdown';
    await Scripting.waitLeisure();
    console.assert(Main.overview.searchController.searchActive,
        'Expected a search to be active');
}
