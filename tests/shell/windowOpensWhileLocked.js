// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: The Atoll authors

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ControlsState, OverviewAdjustment} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as UserVerifier from 'resource:///org/gnome/shell/gdm/userVerifier.js';

// This script tests what the unlock brings: the overview where the screen was
// locked in it or the session started locked, but not over a window that
// opened on the lock screen since, and again once that window is gone.

export var METRICS = {};

async function waitFor(what, condition) {
    for (let i = 0; i < 50 && !condition(); i++)
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);

    if (!condition())
        throw new Error(`Timed out waiting for ${what}`);
}

/**
 * run:
 */
export async function run() {
    // The phone's workspaces hold one window each
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    mutter.set_boolean('dynamic-workspaces', true);
    const tracker = Main.wm.workspaceTracker;
    tracker.singleWindowWorkspaces = true;
    await waitFor('the phone\'s workspaces', () => tracker.zeroOpenWindows);

    // Leave the user's verification pending, see lockTwice.js
    const {prototype} = UserVerifier.ShellUserVerifier;
    const {_getUserVerifierProxies} = prototype;
    prototype._getUserVerifierProxies = () => new Promise(() => {});

    // There is a screen shield only where logind lets the session lock
    const shield = Main.screenShield ?? new ScreenShield.ScreenShield();

    const lock = async () => {
        shield.lock(false);
        await waitFor('the lock', () => shield.locked && shield.lockScreenShown);
        await Scripting.waitLeisure();
        if (!Main.overview.isDummy)
            throw new Error('Expected no overview on the lock screen');
    };
    const unlock = async () => {
        shield.deactivate(false);
        await waitFor('the unlock', () => !shield.locked && !shield.active);
        await Scripting.waitLeisure();
    };
    const openWindow = async () => {
        await Scripting.createTestWindow({width: 320, height: 240});
        // The tracker maximizes the window as it takes it in
        await waitFor('the window', () => global.get_window_actors().some(
            ({metaWindow}) => metaWindow.maximizedVertically));
        await Scripting.waitLeisure();
    };
    const closeWindows = async () => {
        await Scripting.destroyTestWindows();
        await waitFor('the windows to close', () => tracker.zeroOpenWindows);
        await Scripting.waitLeisure();
    };
    const failures = [];
    const expectOverview = (shown, when) => {
        if (Main.overview._shown !== shown || Main.overview.visible !== shown)
            failures.push(`${when}: expected the overview ${shown ? 'shown' : 'left'}`);
    };

    // An overview that was never shown is where the home swipe starts
    const {value} = new OverviewAdjustment(new Clutter.Actor());
    if (value !== ControlsState.HIDDEN)
        failures.push(`the overview starts in state ${value}`);

    Main.overview.showApps();
    await Scripting.waitLeisure();

    await lock();
    await unlock();
    expectOverview(true, 'nothing opened');

    await lock();
    await openWindow();
    await unlock();
    expectOverview(false, 'a window opened');

    // The screen locks over the window, which closes: no empty desktop
    await lock();
    await closeWindows();
    await unlock();
    expectOverview(true, 'the last window closed');

    // A missed call
    await lock();
    await openWindow();
    await closeWindows();
    await unlock();
    expectOverview(true, 'a window opened and closed');

    // A startup that was held until the lock screen was up ends like this
    Main.overview.hide();
    await Scripting.waitLeisure();
    await lock();
    Main.overview.showAfterHeldStartup();
    await openWindow();
    await unlock();
    expectOverview(false, 'a window opened after a locked startup');
    await closeWindows();

    prototype._getUserVerifierProxies = _getUserVerifierProxies;
    mutter.reset('dynamic-workspaces');

    if (failures.length > 0)
        throw new Error(failures.join('; '));
}
