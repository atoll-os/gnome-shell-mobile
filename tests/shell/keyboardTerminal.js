/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';

import {SizeClass} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests the phone layout for terminals: it has Esc, and Ctrl and
// Alt go with the next key, whether that is a letter or an arrow, and are off
// after it.

export var METRICS = {};

const NAMES = {
    [Clutter.KEY_Control_L]: 'Ctrl',
    [Clutter.KEY_Alt_L]: 'Alt',
    [Clutter.KEY_Escape]: 'Esc',
    [Clutter.KEY_Right]: 'Right',
    [Clutter.KEY_BackSpace]: 'BackSpace',
    [Clutter.KEY_x]: 'x',
};

function assertEqual(what, actual, expected) {
    if (actual !== expected)
        throw new Error(`${what}: expected "${expected}", got "${actual}"`);
}

/**
 * run:
 */
export async function run() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    settings.set_boolean('screen-keyboard-enabled', true);
    await Scripting.waitLeisure();

    const keyboard = Main.keyboard._keyboard;
    const controller = keyboard._keyboardController;

    let sent = [];
    controller._virtualDevice = {
        notify_keyval(_time, keyval, state) {
            const sign = state === Clutter.KeyState.PRESSED ? '+' : '-';
            sent.push(`${sign}${NAMES[Number(keyval)] ?? keyval}`);
        },
    };

    // A phone's size class and a terminal's text field
    Main.layoutManager._sizeClass = SizeClass.XSMALL;
    controller._purpose = Clutter.InputContentPurpose.TERMINAL;
    keyboard._updateKeys();

    const keys = [];
    const walk = actor => {
        if (actor.keyButton)
            keys.push(actor);
        actor.get_children().forEach(walk);
    };
    walk(keyboard._layers['default']);

    const find = (name, test) => {
        const key = keys.find(test);
        if (!key)
            throw new Error(`No ${name} key in the terminal layout`);
        return key;
    };
    const byLabel = label => find(label, k => k.keyButton.label === label);
    const byIcon = icon => find(icon, k => k._icon?.icon_name === icon);
    const tap = async key => {
        key.press();
        key.release();
        // Text is committed asynchronously
        await Scripting.sleep(50);
    };
    const check = async (what, taps, expected) => {
        sent = [];
        for (const key of taps)
            // eslint-disable-next-line no-await-in-loop
            await tap(key);
        assertEqual(what, sent.join(' '), expected);
        assertEqual(`${what}, modifiers left`, keyboard._modifiers.size, 0);
    };

    const ctrl = byLabel('Ctrl');
    const alt = byLabel('Alt');
    const x = byLabel('x');
    const right = byIcon('go-next-symbolic');
    const backspace = byIcon('osk-delete-symbolic');

    await check('Ctrl and a letter', [ctrl, x], '+Ctrl +x -x -Ctrl');
    await check('Ctrl and an arrow', [ctrl, right], '+Ctrl +Right -Right -Ctrl');
    await check('Alt and Backspace', [alt, backspace],
        '+Alt +BackSpace -BackSpace -Alt');

    // A held arrow keeps the modifiers down as long as the arrow
    sent = [];
    await tap(ctrl);
    right.press();
    right.longPressBegin();
    assertEqual('Ctrl and an arrow, held', sent.join(' '), '+Ctrl +Right');
    right.release();
    assertEqual('Ctrl and an arrow, let go', sent.join(' '),
        '+Ctrl +Right -Right -Ctrl');
    assertEqual('Modifiers left after a held arrow', keyboard._modifiers.size, 0);

    await check('Esc', [byLabel('Esc')], '+Esc -Esc');

    settings.reset('screen-keyboard-enabled');
    await Scripting.waitLeisure();
}
