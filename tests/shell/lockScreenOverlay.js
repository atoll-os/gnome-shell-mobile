/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import * as UserVerifier from 'resource:///org/gnome/shell/gdm/userVerifier.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that a window that opens while the screen is locked shows
// on the lock screen if its app is allowed to, next to the lock screen dialog,
// and goes back to the window group once the screen is unlocked.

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
 * @param {ScreenShield.ScreenShield} screenShield - the screen shield
 */
async function waitForSlide(screenShield) {
    const transition = screenShield._lockDialogGroup.get_transition('translation-x');
    if (transition)
        await new Promise(resolve => transition.connect('stopped', () => resolve()));
}

/**
 * run:
 */
export async function run() {
    // The phone's unlock dialog starts verifying the user when the screen
    // locks, over a reauthentication channel to GDM that the mocked GDM of the
    // test runner can't open: leave the verification pending instead
    UserVerifier.ShellUserVerifier.prototype._getUserVerifierProxies =
        () => new Promise(() => {});

    // The shell only creates the screen shield when GDM can lock the screen
    const screenShield = Main.screenShield ?? new ScreenShield.ScreenShield();
    const overlayWindowGroup = global.compositor.get_overlay_window_group();
    console.assert(overlayWindowGroup.get_parent() === Main.layoutManager.screenShieldGroup,
        'Expected the overlay window group in the screen shield');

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
    await waitForSlide(screenShield);
    console.assert(screenShield._showingOverlayWindows && overlayWindowGroup.translation_x === 0,
        'Expected the lock screen to slide over to the window');

    // Closing the window gives the key focus back to the lock screen
    await Scripting.destroyTestWindows();
    await Scripting.waitLeisure();
    const keyFocus = global.stage.get_key_focus();
    console.assert(keyFocus && screenShield.actor.contains(keyFocus),
        'Expected the lock screen to have the key focus again');
    await waitForSlide(screenShield);
    console.assert(!screenShield._showingOverlayWindows,
        'Expected the lock screen to slide back to its dialog');

    const nextCall = await openTestWindow();
    const actor = nextCall.get_compositor_private();
    console.assert(actor.get_parent() === overlayWindowGroup,
        'Expected the next window to show on top of the lock screen');

    screenShield.deactivate(false);
    await Scripting.waitLeisure();
    console.assert(!screenShield.locked, 'Expected the screen to be unlocked');
    console.assert(actor.get_parent() === global.window_group,
        'Expected the window to be back in the window group');
    console.assert(!screenShield._showingOverlayWindows,
        'Expected the next lock to start on the lock screen dialog');

    await Scripting.destroyTestWindows();
    await Scripting.waitLeisure();

    // The emergency button brings over a call that started before locking
    const ongoingCall = await openTestWindow();
    screenShield.lock(false);
    await Scripting.waitLeisure();
    console.assert(ongoingCall.get_compositor_private().get_parent() === global.window_group,
        'Expected the ongoing call to stay behind the lock screen');
    screenShield._dialog.emit('show-emergency-calls');
    await waitForSlide(screenShield);
    console.assert(ongoingCall.get_compositor_private().get_parent() === overlayWindowGroup,
        'Expected the emergency button to show the ongoing call');
    console.assert(screenShield._showingOverlayWindows,
        'Expected the lock screen to slide over to the ongoing call');

    screenShield.deactivate(false);
    await Scripting.waitLeisure();
    console.assert(ongoingCall.get_compositor_private().get_parent() === global.window_group,
        'Expected the ongoing call to be back in the window group');

    await Scripting.destroyTestWindows();
    await Scripting.waitLeisure();
}
