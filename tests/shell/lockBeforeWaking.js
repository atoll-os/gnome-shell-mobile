// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: The Atoll authors

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as UserVerifier from 'resource:///org/gnome/shell/gdm/userVerifier.js';

// This script tests what wakes up a screen that is off but not locked yet,
// within the lock delay: a notification, or an alarm that asks for the screen,
// locks it first; the user gets back to the session without unlocking.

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
    // Leave the user's verification pending, see lockTwice.js
    const {prototype} = UserVerifier.ShellUserVerifier;
    const {_getUserVerifierProxies} = prototype;
    prototype._getUserVerifierProxies = () => new Promise(() => {});

    // There is a screen shield only where logind lets the session lock
    const shield = Main.screenShield ?? new ScreenShield.ScreenShield();
    const screensaver = new Gio.Settings({schema_id: 'org.gnome.desktop.screensaver'});
    const lockdown = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
    const keyboard = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

    const notify = () => {
        const source = new MessageTray.Source({title: 'Test'});
        Main.messageTray.add(source);
        source.addNotification(new MessageTray.Notification({
            source,
            title: 'Test',
            urgency: MessageTray.Urgency.NORMAL,
        }));
        return source;
    };
    const pressKey = () => {
        for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED])
            keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, state);
    };

    const failures = [];
    const wake = async (what, locks, action) => {
        shield.activate(false);
        await waitFor('the screen to go off', () => shield.active);
        await Scripting.waitLeisure();
        if (shield.locked)
            throw new Error(`Expected no lock before ${what}`);

        const source = action();
        await Scripting.sleep(500);
        await Scripting.waitLeisure();
        if (shield.locked !== locks || shield.active !== locks) {
            failures.push(`${what}: expected the screen ${locks ? 'locked' : 'open'}, ` +
                `got active ${shield.active}, locked ${shield.locked}`);
        }
        if (shield._shortLightbox.visible || shield._longLightbox.visible)
            failures.push(`${what}: expected the screen lit`);

        source?.destroy();
        shield.deactivate(false);
        await waitFor('the unlock', () => !shield.locked && !shield.active);
        await Scripting.waitLeisure();
    };

    await wake('a notification', true, notify);
    await wake('an alarm', true, () => {
        shield._wakeUpScreen();
    });
    await wake('a key', false, pressKey);
    await wake('the end of a suspend', false, () => {
        shield._prepareForSleep(null, false);
    });

    screensaver.set_boolean('lock-enabled', false);
    await wake('a notification without the lock', false, notify);
    screensaver.reset('lock-enabled');

    lockdown.set_boolean('disable-lock-screen', true);
    await wake('a notification with the lock locked down', false, notify);
    lockdown.reset('disable-lock-screen');

    prototype._getUserVerifierProxies = _getUserVerifierProxies;

    if (failures.length > 0)
        throw new Error(failures.join('; '));
}
