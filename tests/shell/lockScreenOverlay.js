/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that a window that opens while the screen is locked shows
// on top of the lock screen if its app is allowed to, and goes back to the
// window group once the screen is unlocked.

export var METRICS = {};

// The windows of the test helper stand in for the call window of Calls
const TEST_APP_ID = 'org.gnome.Shell.PerfHelper';

/**
 * @returns {Meta.Window} the window the test helper opened, once it maps
 */
async function openTestWindow() {
    // The helper reports the window as shown before the shell maps it
    const mapped = new Promise(resolve => {
        const id = global.window_manager.connect('map', (shellwm, actor) => {
            global.window_manager.disconnect(id);
            resolve(actor.meta_window);
        });
    });
    await Scripting.createTestWindow({width: 320, height: 240});
    await Scripting.waitTestWindows();
    const window = await mapped;
    await Scripting.waitLeisure();
    return window;
}

/**
 * run:
 */
export async function run() {
    // The shell only creates the screen shield when GDM can lock the screen
    const screenShield = Main.screenShield ?? new ScreenShield.ScreenShield();
    const overlayWindowGroup = global.compositor.get_overlay_window_group();
    const {uiGroup, screenShieldGroup} = Main.layoutManager;
    const children = uiGroup.get_children();
    console.assert(
        children.indexOf(overlayWindowGroup) === children.indexOf(screenShieldGroup) + 1,
        'Expected the overlay window group right above the screen shield');

    const openedBeforeLock = await openTestWindow();

    screenShield.lock(false);
    await Scripting.waitLeisure();
    console.assert(screenShield.locked, 'Expected the screen to be locked');

    const notAllowed = await openTestWindow();
    ScreenShield.LOCK_SCREEN_OVERLAY_APP_IDS.push(TEST_APP_ID);
    const call = await openTestWindow();

    console.assert(
        openedBeforeLock.get_compositor_private().get_parent() === global.window_group,
        'Expected a window that opened before locking to stay behind the lock screen');
    console.assert(
        notAllowed.get_compositor_private().get_parent() === global.window_group,
        'Expected a window of another app to stay behind the lock screen');
    console.assert(call.get_compositor_private().get_parent() === overlayWindowGroup,
        'Expected the window to show on top of the lock screen');
    console.assert(global.display.focus_window === call,
        'Expected the window on top of the lock screen to have the focus');

    // Closing the window gives the key focus back to the lock screen
    await Scripting.destroyTestWindows();
    await Scripting.waitLeisure();
    const keyFocus = global.stage.get_key_focus();
    console.assert(keyFocus && screenShield.actor.contains(keyFocus),
        'Expected the lock screen to have the key focus again');

    const nextCall = await openTestWindow();
    const actor = nextCall.get_compositor_private();
    console.assert(actor.get_parent() === overlayWindowGroup,
        'Expected the next window to show on top of the lock screen');

    screenShield.deactivate(false);
    await Scripting.waitLeisure();
    console.assert(!screenShield.locked, 'Expected the screen to be unlocked');
    console.assert(actor.get_parent() === global.window_group,
        'Expected the window to be back in the window group');

    await Scripting.destroyTestWindows();
    await Scripting.waitLeisure();
}
