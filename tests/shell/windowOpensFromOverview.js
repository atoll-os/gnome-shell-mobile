/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {WindowPreview} from 'resource:///org/gnome/shell/ui/windowPreview.js';

// This script tests that a window that opens while the overview is shown, and
// that no launcher of the overview opened (a call, Settings from the quick
// settings), takes the overview's place instead of staying a thumbnail in it.

export var METRICS = {};

/**
 * run:
 */
export async function run() {
    // The phone's workspaces hold one window each
    Main.wm.workspaceTracker.singleWindowWorkspaces = true;

    Main.overview.showApps();
    await Scripting.waitLeisure();
    console.assert(Main.overview.visible, 'Expected the overview to be shown');

    await Scripting.createTestWindow({width: 320, height: 240});
    await Scripting.waitTestWindows();
    await Scripting.waitLeisure();
    console.assert(!Main.overview._shown,
        'Expected the overview to be left for the new window');

    // A second window, which gets a workspace of its own
    Main.overview.showApps();
    await Scripting.waitLeisure();
    await Scripting.createTestWindow({width: 320, height: 240});
    await Scripting.waitTestWindows();
    await Scripting.waitLeisure();
    console.assert(!Main.overview._shown,
        'Expected the overview to be left for the second window');

    // Back in the overview, both windows' cards are drawn at full size: the
    // grow-in that leaving the overview stopped must not leave them at scale 0
    Main.overview.show();
    await Scripting.waitLeisure();
    const previews = [];
    const walk = actor => {
        if (actor instanceof WindowPreview)
            previews.push(actor);
        actor.get_children().forEach(walk);
    };
    walk(Main.layoutManager.overviewGroup);
    console.assert(previews.length >= 2,
        `Expected two window cards in the overview, found ${previews.length}`);
    for (const preview of previews) {
        console.assert(preview.scale_x === 1 && preview.scale_y === 1,
            `Expected a card at full size, got scale ${preview.scale_x}x${preview.scale_y}`);
    }
    Main.overview.hide();
    await Scripting.waitLeisure();

    await Scripting.destroyTestWindows();
    await Scripting.waitLeisure();
}
