/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import * as UserVerifier from 'resource:///org/gnome/shell/gdm/userVerifier.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that a sideways swipe on the lock screen's list of
// notifications leads to the window of a call, and that the list still scrolls.

export var METRICS = {};

// The window of the test helper stands in for the call window of Calls
const TEST_APP_ID = 'org.gnome.Shell.PerfHelper';

/**
 * run:
 */
export async function run() {
    // No GDM to ask in the test runner: leave the verification pending
    UserVerifier.ShellUserVerifier.prototype._getUserVerifierProxies =
        () => new Promise(() => {});

    const screenShield = Main.screenShield ?? new ScreenShield.ScreenShield();
    const fail = what => {
        throw new Error(what);
    };
    const until = async condition => {
        for (let i = 0; i < 100 && !condition(); i++) {
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(100);
        }
        return condition();
    };

    const touch = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    const swipe = async (x1, y1, x2, y2) => {
        touch.notify_touch_down(GLib.get_monotonic_time(), 0, x1, y1);
        for (let i = 1; i <= 20; i++) {
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(16);
            touch.notify_touch_motion(GLib.get_monotonic_time(), 0,
                x1 + (x2 - x1) * i / 20, y1 + (y2 - y1) * i / 20);
        }
        touch.notify_touch_up(GLib.get_monotonic_time(), 0);
        await Scripting.sleep(1000);
    };

    await Scripting.createTestWindow({width: 320, height: 240});
    await Scripting.waitTestWindows();
    const findWindow = () => global.display.list_all_windows()
        .find(w => w.get_client_type() === 0 && w.get_compositor_private()?.mapped);
    await until(findWindow);

    screenShield._phoneCalls.destroy();
    screenShield._phoneCalls = {pid: findWindow().get_pid(), ongoing: true};
    screenShield._callWindowAppId = TEST_APP_ID;
    screenShield.lock(false);
    if (!await until(() => screenShield._showingOverlayWindows))
        fail('The call window does not show on the lock screen');
    await Scripting.sleep(1000);

    const monitor = Main.layoutManager.primaryMonitor;
    const list = screenShield._dialog._notificationsBox;
    const view = list._scrollView;
    const toLockScreen = () => {
        screenShield._lockDialogGroup.translation_x = 0;
        screenShield._showingOverlayWindows = false;
    };

    // In the middle and near the end of the empty list
    for (const part of [0.5, 0.9]) {
        toLockScreen();
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(200);
        if (!view.mapped)
            fail('The list of notifications does not show');
        const {origin, size} = view.get_transformed_extents();
        const y = origin.y + size.height * part;
        // eslint-disable-next-line no-await-in-loop
        await swipe(origin.x + size.width - 20, y, origin.x + 20, y);
        if (!screenShield._showingOverlayWindows)
            fail(`A sideways swipe at ${part} of the list does not lead to the call`);
    }

    // More notifications than there is room for
    toLockScreen();
    for (let i = 0; i < 20; i++) {
        const source = new MessageTray.Source({title: `App ${i}`});
        Main.messageTray.add(source);
        source.addNotification(new MessageTray.Notification({
            source, title: `Message ${i}`, body: 'On the lock screen',
        }));
    }
    const adjustment = view.vadjustment;
    if (!await until(() => adjustment.upper > adjustment.page_size + 100))
        fail('The list cannot scroll, nothing to test');
    await Scripting.sleep(500);
    const {origin, size} = view.get_transformed_extents();
    const x = monitor.x + monitor.width / 2;
    await swipe(x, origin.y + size.height * 0.8, x, origin.y + size.height * 0.3);
    if (!(adjustment.value > 0))
        fail('The list does not scroll any more');

    screenShield.deactivate(false);
    await Scripting.waitLeisure();
    await Scripting.destroyTestWindows();
}
