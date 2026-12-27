// SPDX-FileCopyrightText: The Atoll authors
// SPDX-License-Identifier: GPL-2.0-or-later

/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import MetaTest from 'gi://MetaTest';

import {SizeClass} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the labels on the keys of a phone's keyboard fit on
// them with text of 100 % to 200 %, upright and sideways, on the letters, the
// digits, the emoji and in the popup of a held key, and that large text makes
// neither the keyboard higher nor the letters smaller than they were. The levels
// of a layout share one size of letters. The keyboard stays open all the time, so
// it has to follow every change.

export var METRICS = {};

const SIZES = [[360, 780], [780, 360]];
const SCALES = [1, 1.25, 1.5, 1.75, 2];

function getKeys(actor) {
    return actor.get_children().flatMap(
        child => child.keyButton ? [child] : getKeys(child));
}

function getLabels(buttons) {
    return buttons.filter(button => button.label && button.mapped).map(button => {
        const text = button.get_child().clutter_text ?? button.get_child();
        const layout = text.get_layout();
        const [width, height] = layout.get_pixel_size();
        const fits = !layout.is_ellipsized() &&
            width <= button.width && height <= button.height;
        return {label: button.label, width, height, button, fits};
    });
}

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
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const sources = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    sources.set_value('sources', new GLib.Variant('a(ss)', [['xkb', 'de']]));
    a11y.set_boolean('screen-keyboard-enabled', true);

    let monitor = MetaTest.TestMonitor.new(global.context, ...SIZES[0], 60.0);
    await Scripting.waitLeisure();
    Main.overview.hide();
    // The keyboard closes with the overview, also when that is only on its way
    await Scripting.waitLeisure();

    const failures = [];
    const check = (what, buttons, count) => {
        const labels = getLabels(buttons);
        if (labels.length < count)
            failures.push(`${what}: ${labels.length} labels, expected ${count}`);
        const cut = labels.filter(({fits}) => !fits);
        if (cut.length) {
            const {label, width, height, button} = cut[0];
            failures.push(`${what}: ${cut.length} labels are cut, like "${label}", ` +
                `${width}x${height} on ${button.width}x${button.height}`);
        }
        return labels;
    };

    for (const size of SIZES) {
        if (size !== SIZES[0]) {
            const old = monitor;
            monitor = MetaTest.TestMonitor.new(global.context, ...size, 60.0);
            old.destroy();
            // eslint-disable-next-line no-await-in-loop
            await Scripting.waitLeisure();
        }
        Main.layoutManager._sizeClass = SizeClass.XSMALL;

        for (const purpose of ['NORMAL', 'TERMINAL']) {
            const first = {};

            for (const scale of SCALES) {
                const what = `${size.join('x')}, ${scale * 100} %, ${purpose}`;
                iface.set_double('text-scaling-factor', scale);

                const keyboard = Main.keyboard._keyboard;
                if (scale === SCALES[0]) {
                    keyboard._keyboardController._purpose =
                        Clutter.InputContentPurpose[purpose];
                    keyboard._updateKeys();
                    Main.keyboard.open(Main.layoutManager.primaryIndex);
                }
                /* eslint-disable no-await-in-loop */
                await Scripting.sleep(400);

                const heights = [];
                for (const level of Object.keys(keyboard._layers)) {
                    keyboard._setActiveLevel(level);
                    await Scripting.sleep(50);

                    const buttons = getKeys(keyboard._currentPage).map(key => key.keyButton);
                    const labels = check(`${what}, ${level}`, buttons, 25);

                    const {height} = labels.find(({label}) => [...label].length === 1);
                    heights.push(height);
                    first[level] ??= {height, keyboard: keyboard.height};
                    // A size that is made to fit is in whole pixels, the theme's is not
                    if (height < first[level].height - 1)
                        failures.push(`${what}, ${level}: the letters got smaller, ${height} from ${first[level].height} px`);
                    if (keyboard.height > first[level].keyboard)
                        failures.push(`${what}, ${level}: the keyboard got higher`);
                }
                if (new Set(heights).size > 1)
                    failures.push(`${what}: letters of ${heights.join(', ')} px`);
                keyboard._setActiveLevel('default');
                await Scripting.sleep(50);

                const key = getKeys(keyboard._currentPage)
                    .find(({keyButton}) => keyButton.label === 'a');
                key.longPressBegin();
                await Scripting.sleep(300);
                check(`${what}, popup`, key._extendedKeyboard.get_children(), 5);
                key._hideSubkeys();

                keyboard._setEmojiActive(true);
                await Scripting.sleep(300);
                check(`${what}, emoji`,
                    getKeys(keyboard._emojiSelection).map(k => k.keyButton), 31);
                const dot = keyboard._emojiSelection._pageIndicator.get_first_child().child;
                if (dot.opacity !== 255)
                    failures.push(`${what}, emoji: the first page's dot is not shown`);
                keyboard._setEmojiActive(false);
                /* eslint-enable no-await-in-loop */
            }
        }
    }

    // The text gets larger just as the keyboard closes
    const keyboard = Main.keyboard._keyboard;
    iface.set_double('text-scaling-factor', SCALES[0]);
    await Scripting.sleep(400);
    iface.set_double('text-scaling-factor', SCALES.at(-1));
    keyboard.ensure_style();
    keyboard.get_parent().hide();
    await waitFor('the keyboard to close', () => !keyboard.mapped);
    await Scripting.sleep(400);
    keyboard.get_parent().show();
    await waitFor('the keyboard to open', () => keyboard.mapped);
    await Scripting.sleep(400);
    check('Opened with larger text',
        getKeys(keyboard._currentPage).map(key => key.keyButton), 25);

    iface.reset('text-scaling-factor');
    sources.reset('sources');
    a11y.reset('screen-keyboard-enabled');
    await Scripting.waitLeisure();
    monitor.destroy();

    if (failures.length)
        throw new Error(`${failures.length} failures:\n${failures.join('\n')}`);
}
