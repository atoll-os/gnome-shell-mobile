/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */
import Clutter from 'gi://Clutter';

import * as UserVerifier from 'resource:///org/gnome/shell/gdm/userVerifier.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the call window of Calls, and no other window, shows
// on the lock screen during a call, next to the lock screen dialog, and goes
// back to the window group once the call ends or the screen is unlocked.

export var METRICS = {};

// The window of the test helper stands in for the call window of Calls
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

    // The test helper stands in for Calls, but does not own its name and has no
    // calls
    screenShield._phoneCalls.destroy();
    const calls = screenShield._phoneCalls = {pid: 0, ongoing: false};
    screenShield._callWindowAppId = TEST_APP_ID;
    const isOnTop = window =>
        window.get_compositor_private().get_parent() === overlayWindowGroup;
    const setCalls = params => {
        Object.assign(calls, params);
        screenShield._syncOverlayWindows();
    };

    const window = await openTestWindow();
    const pid = window.get_pid();
    setCalls({pid, ongoing: true});
    console.assert(!isOnTop(window),
        'Expected the call window among the others while the screen is not locked');

    screenShield.lock(false);
    await Scripting.waitLeisure();
    console.assert(screenShield.locked, 'Expected the screen to be locked');
    console.assert(isOnTop(window),
        'Expected the window of an ongoing call to show on top of the lock screen');
    console.assert(global.display.focus_window === window,
        'Expected the window on top of the lock screen to have the focus');
    await waitForSlide(screenShield);
    console.assert(screenShield._showingOverlayWindows && overlayWindowGroup.translation_x === 0,
        'Expected the lock screen to slide over to the window');

    // Content that would like to be wider than the screen, or has to be, does
    // not make the dialog reach over the window next to it
    const {width, height} = Main.layoutManager.primaryMonitor;
    const windowActor = window.get_compositor_private();
    const hasInput = () => {
        const [x, y] = windowActor.get_transformed_position();
        return windowActor.contains(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
            x + windowActor.width / 2, y + windowActor.height / 2));
    };
    const dialog = screenShield._dialog;
    // As when the user wakes up the screen
    screenShield._longLightbox.lightOff();
    screenShield._shortLightbox.lightOff();
    console.assert(hasInput(), 'Expected the window to get the input');
    const addActor = params => {
        const actor = new Clutter.Actor({height: 10, ...params});
        dialog._clock.add_child(actor);
        return actor;
    };
    // The second and later messages of a group ask for the width of their text
    const addNotifications = () => {
        const source = new MessageTray.Source({title: 'Test'});
        Main.messageTray.add(source);
        for (let i = 0; i < 2; i++) {
            source.addNotification(new MessageTray.Notification({
                source,
                title: 'A long title '.repeat(20),
            }));
        }
        return source;
    };
    for (const [what, add] of [
        ['content that would like to be wide', () => addActor({min_width: 0, natural_width: width * 5})],
        ['content that has to be wide', () => addActor({min_width: width * 1.5, natural_width: width * 1.5})],
        ['two notifications with long titles', addNotifications],
    ]) {
        const wide = add();
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(300);
        const dialogWidth = dialog.get_allocation_box().get_width();
        console.assert(dialogWidth === width,
            `Expected the dialog to be as wide as the screen with ${what}, not ${dialogWidth}`);
        console.assert(hasInput(),
            `Expected the window to get the input next to a dialog with ${what}`);
        wide.destroy();
    }

    // Nor does anything that sticks out of the dialog
    const beyond = new Clutter.Actor({reactive: true, x: width, width, height});
    dialog.add_child(beyond);
    await Scripting.sleep(200);
    console.assert(hasInput(),
        'Expected the window to get the input next to what sticks out of the dialog');
    beyond.destroy();

    // Each of the conditions alone sends the window back behind the lock screen
    for (const [params, what] of [
        [{ongoing: false}, 'without a call'],
        [{pid: pid + 1}, 'of another process than Calls'],
        [{pid: 0}, 'while the process of Calls is not known'],
    ]) {
        setCalls(params);
        console.assert(!isOnTop(window),
            `Expected a window ${what} to stay behind the lock screen`);
        const keyFocus = global.stage.get_key_focus();
        console.assert(keyFocus && screenShield.actor.contains(keyFocus),
            'Expected the lock screen to have the key focus again');
        setCalls({pid, ongoing: true});
        console.assert(isOnTop(window),
            'Expected the call window back on top of the lock screen');
    }
    screenShield._callWindowAppId = 'org.gnome.Calls.CallWindow';
    setCalls({});
    console.assert(!isOnTop(window),
        'Expected another window of Calls to stay behind the lock screen');

    await waitForSlide(screenShield);
    console.assert(!screenShield._showingOverlayWindows,
        'Expected the lock screen to slide back to its dialog');
    await Scripting.destroyTestWindows();
    await Scripting.waitLeisure();

    // A window that maps before Calls tells about the call
    screenShield._callWindowAppId = TEST_APP_ID;
    setCalls({ongoing: false});
    const nextCall = await openTestWindow();
    console.assert(!isOnTop(nextCall),
        'Expected the window to wait for the call');
    setCalls({ongoing: true});
    console.assert(isOnTop(nextCall),
        'Expected the window on top of the lock screen with the call');

    screenShield.deactivate(false);
    await Scripting.waitLeisure();
    console.assert(!screenShield.locked, 'Expected the screen to be unlocked');
    console.assert(nextCall.get_compositor_private().get_parent() === global.window_group,
        'Expected the window to be back in the window group');
    console.assert(!screenShield._showingOverlayWindows,
        'Expected the next lock to start on the lock screen dialog');

    await Scripting.destroyTestWindows();
    await Scripting.waitLeisure();
}
