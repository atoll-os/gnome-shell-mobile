// SPDX-FileCopyrightText: The Atoll authors
// SPDX-License-Identifier: GPL-2.0-or-later

/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Gio from 'gi://Gio';
import MetaTest from 'gi://MetaTest';
import St from 'gi://St';

import {SizeClass} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as UserVerifier from 'resource:///org/gnome/shell/gdm/userVerifier.js';

// This script tests that a phone's lock screen fits on the screen with text of
// 100 % to 150 %, upright and sideways: the clock and the notifications, which
// are as wide as the prompt on top of them, the PIN keypad with all its keys, and
// the password entry, which with its buttons is above the on-screen keyboard.

export var METRICS = {};

const SIZES = [[360, 780], [780, 360]];
const SCALES = [1, 1.25, 1.5];
const MIN_KEY_SIZE = 44;

async function waitFor(what, condition) {
    for (let i = 0; i < 50 && !condition(); i++)
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);

    if (!condition())
        throw new Error(`Timed out waiting for ${what}`);
}

function getBox(actor) {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return {x, y, width, height, right: x + width, bottom: y + height};
}

function getActors(actor) {
    if (!actor.mapped || actor.get_paint_opacity() === 0)
        return [];
    return [actor, ...actor.get_children().flatMap(getActors)];
}

/**
 * run:
 */
export async function run() {
    // Leave the user's verification pending, see lockTwice.js
    const {prototype} = UserVerifier.ShellUserVerifier;
    const {_getUserVerifierProxies} = prototype;
    prototype._getUserVerifierProxies = () => new Promise(() => {});

    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    a11y.set_boolean('screen-keyboard-enabled', true);

    let monitor = MetaTest.TestMonitor.new(global.context, ...SIZES[0], 60.0);
    await Scripting.waitLeisure();
    Main.layoutManager._sizeClass = SizeClass.XSMALL;
    Main.layoutManager.uiGroup.add_style_class_name('xsmall');

    const source = new MessageTray.Source({
        title: 'Test',
        iconName: 'dialog-information-symbolic',
    });
    Main.messageTray.add(source);
    source.addNotification(new MessageTray.Notification({
        source,
        title: 'A notification with a title that is longer than the screen is wide',
        body: 'and a body that is longer than the screen is wide as well',
    }));

    // There is a screen shield only where logind lets the session lock
    const shield = Main.screenShield ?? new ScreenShield.ScreenShield();
    shield.lock(false);
    await waitFor('the lock', () => shield.locked && shield.lockScreenShown);
    const dialog = shield._dialog;

    const failures = [];
    const check = (what, ok) => {
        if (!ok)
            failures.push(what);
    };
    const checkWidth = (what, page) => {
        const actors = getActors(page);
        check(`${what}: nothing is shown`, actors.length > 5);
        const wide = actors.map(actor => ({actor, box: getBox(actor)}))
            .filter(({box}) => box.x < -0.5 || box.right > global.stage.width + 0.5);
        if (wide.length) {
            const {actor, box} = wide[0];
            failures.push(`${what}: ${wide.length} actors are beyond the screen, ` +
                `like ${actor} at ${box.x}, ${box.width} wide`);
        }
    };

    for (const size of SIZES) {
        /* eslint-disable no-await-in-loop */
        if (size !== SIZES[0]) {
            const old = monitor;
            monitor = MetaTest.TestMonitor.new(global.context, ...size, 60.0);
            old.destroy();
            await Scripting.waitLeisure();
            Main.layoutManager._sizeClass = SizeClass.XSMALL;
            Main.layoutManager.uiGroup.add_style_class_name('xsmall');
        }

        for (const scale of SCALES) {
            const what = `${size.join('x')}, ${scale * 100} %`;
            iface.set_double('text-scaling-factor', scale);

            // The prompt anew, as after a lock, with its question
            dialog._showClock();
            await Scripting.sleep(400);
            dialog._maybeDestroyAuthPrompt();
            dialog._ensureAuthPrompt();
            // The longest text there is for it, in German
            dialog._useKeypadButton.label = 'PIN verwenden';
            dialog._authPrompt._onAskQuestion({
                serviceName: 'gdm-password',
                question: 'Password:',
                secret: true,
                answerHandler: () => {},
            });
            await Scripting.sleep(400);
            checkWidth(`${what}, clock`, dialog._clockNotificationsBox);

            dialog._showPrompt();
            await Scripting.sleep(500);
            checkWidth(`${what}, PIN`, dialog._promptBox);
            const keys = getActors(dialog._pinUnlockKeyboard).filter(actor =>
                actor instanceof St.Widget && actor.has_style_class_name('pin-button'));
            check(`${what}: ${keys.length} keys`, keys.length === 12);
            for (const key of [...keys, dialog._emergencyButton]) {
                const {width, height, y, bottom} = getBox(key);
                const isKey = key !== dialog._emergencyButton;
                check(`${what}: a key at ${y}, ${width}x${height}`,
                    y >= Main.panel.height && bottom <= global.stage.height &&
                    (!isKey || Math.min(width, height) >= MIN_KEY_SIZE));
            }

            dialog._pinUnlockKeyboard.emit('show-full-keyboard');
            await waitFor('the on-screen keyboard', () =>
                Main.keyboard._keyboard?._keyboardVisible);
            await Scripting.sleep(500);
            checkWidth(`${what}, password`, dialog._promptBox);
            const keyboardTop = getBox(Main.keyboard._keyboard).y;
            const {_entry: entry} = dialog._authPrompt;
            for (const actor of [entry, dialog._useKeypadButton, dialog._passwordEmergencyButton]) {
                const {bottom} = getBox(actor);
                check(`${what}: ${actor} ends at ${bottom}, the keyboard is at ${keyboardTop}`,
                    actor.mapped && bottom <= keyboardTop);
            }
            check(`${what}: the entry is ${getBox(entry).width} wide`,
                getBox(entry).width >= Math.min(...size) / 2);
        }
        /* eslint-enable no-await-in-loop */
    }

    dialog._showClock();
    await Scripting.sleep(400);
    shield.deactivate(false);
    await waitFor('the unlock', () => !shield.locked && !shield.active);
    source.destroy();
    iface.reset('text-scaling-factor');
    a11y.reset('screen-keyboard-enabled');
    prototype._getUserVerifierProxies = _getUserVerifierProxies;
    await Scripting.waitLeisure();
    monitor.destroy();

    if (failures.length)
        throw new Error(`${failures.length} failures:\n${failures.join('\n')}`);
}
