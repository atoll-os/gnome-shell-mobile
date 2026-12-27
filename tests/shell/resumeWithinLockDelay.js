// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: The Atoll authors

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as UserVerifier from 'resource:///org/gnome/shell/gdm/userVerifier.js';

// This script tests the end of a suspend within the lock delay. Nothing says
// whether a user ended it, so the lock screen shows, not locked, until the
// first input leads back to the session. A notification before that locks, and
// so does the end of the delay.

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

    const action = global.display.grab_accelerator('F9', Meta.KeyBindingFlags.NONE);
    Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), Shell.ActionMode.ALL);
    const pressAccelerator = () => {
        for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED])
            keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_F9, state);
    };
    const touchscreen = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    const touch = () => {
        touchscreen.notify_touch_down(GLib.get_monotonic_time(), 0, 100, 100);
        touchscreen.notify_touch_up(GLib.get_monotonic_time(), 0);
    };

    // What Mutter does at the end of a suspend, before or after the shell
    // hears of it
    GLib.setenv('MUTTER_DEBUG_RESET_IDLETIME', '1', true);
    const resetIdleTime = () => new Promise((resolve, reject) => {
        Gio.DBus.session.call('org.gnome.Mutter.IdleMonitor',
            '/org/gnome/Mutter/IdleMonitor/Core', 'org.gnome.Mutter.IdleMonitor',
            'ResetIdletime', null, null, Gio.DBusCallFlags.NONE, -1, null,
            (connection, res) => {
                try {
                    resolve(connection.call_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });

    // The wall clock goes on during a suspend, the timeouts do not
    const getRealTime = GLib.get_real_time;
    let offset = 0;
    GLib.get_real_time = () => getRealTime() + offset * 1000000;
    screensaver.set_uint('lock-delay', 60);

    let lit = 0;
    const wakeUpId = shield.connect('wake-up-screen', () => lit++);

    const failures = [];
    const expect = (what, active, locked) => {
        if (shield.active !== active || shield.locked !== locked) {
            failures.push(`${what}: expected active ${active}, locked ${locked}, ` +
                `got ${shield.active}, ${shield.locked}`);
        }
    };
    const suspend = async (seconds, {resetFirst = false} = {}) => {
        shield._prepareForSleep(null, true);
        await waitFor('the screen to go off', () => shield.active);
        await Scripting.waitLeisure();
        offset += seconds;
        lit = 0;
        if (resetFirst)
            await resetIdleTime();
        shield._prepareForSleep(null, false);
        if (!resetFirst)
            await resetIdleTime();
        await Scripting.sleep(300);
        await Scripting.waitLeisure();
        if (lit === 0 || shield._shortLightbox.visible || shield._longLightbox.visible)
            failures.push('expected the screen lit after a suspend');
    };
    const settle = async () => {
        await Scripting.sleep(500);
        await Scripting.waitLeisure();
    };
    const backToSession = async () => {
        shield.deactivate(false);
        await waitFor('the unlock', () => !shield.locked && !shield.active);
        await Scripting.waitLeisure();
        offset = 0;
    };

    for (const [what, input] of [
        ['a key', pressKey],
        ['a touch', touch],
        ['a key with a grab', pressAccelerator],
    ]) {
        /* eslint-disable no-await-in-loop */
        await suspend(10, {resetFirst: what === 'a touch'});
        expect(`before ${what}`, true, false);
        input();
        await settle();
        expect(`after ${what}`, false, false);

        // The user is there now
        const source = notify();
        await settle();
        expect(`a notification after ${what}`, false, false);
        source.destroy();
        await backToSession();
        /* eslint-enable no-await-in-loop */
    }

    await suspend(10);
    const source = notify();
    await settle();
    expect('a notification without input', true, true);
    pressKey();
    await settle();
    expect('a key after the notification', true, true);
    source.destroy();
    await backToSession();

    await suspend(10);
    shield._wakeUpScreen();
    await settle();
    expect('an alarm without input', true, true);
    await backToSession();

    // Two suspends share one delay
    await suspend(30);
    await suspend(28);
    expect('58 s of the delay', true, false);
    await Scripting.sleep(2500);
    expect('the end of the delay without input', true, true);
    await backToSession();

    await suspend(61);
    expect('a suspend longer than the delay', true, true);
    await backToSession();

    // The system is back before the screen went off, while the lock screen
    // comes in and just after
    for (const ms of [0, 100]) {
        /* eslint-disable no-await-in-loop */
        shield._prepareForSleep(null, true);
        if (ms > 0) {
            await waitFor('the lock screen', () => shield.lockScreenShown);
            await Scripting.sleep(ms);
        }
        lit = 0;
        shield._prepareForSleep(null, false);
        await resetIdleTime();
        await Scripting.sleep(1000);
        await Scripting.waitLeisure();
        expect(`back after ${ms} ms`, true, false);
        if (lit === 0 || shield._shortLightbox.visible)
            failures.push(`back after ${ms} ms: expected the screen lit`);
        pressKey();
        await settle();
        expect(`back after ${ms} ms, a key`, false, false);
        await backToSession();
        /* eslint-enable no-await-in-loop */
    }

    // Without the lock the end of a suspend leads back to the session
    lockdown.set_boolean('disable-lock-screen', true);
    await suspend(61);
    await settle();
    expect('the lock locked down', false, false);
    lockdown.reset('disable-lock-screen');
    await backToSession();

    shield.disconnect(wakeUpId);
    global.display.ungrab_accelerator(action);
    GLib.get_real_time = getRealTime;
    screensaver.reset('lock-delay');
    prototype._getUserVerifierProxies = _getUserVerifierProxies;

    if (failures.length > 0)
        throw new Error(failures.join('; '));
}
