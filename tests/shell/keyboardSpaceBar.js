/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {SizeClass} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests the bottom row of the phone layouts: the space bar is wide
// and in the middle, the period is out of the thumb's way, and the language
// menu is on a long press of the space bar, which names the language.

export var METRICS = {};

const LAYOUTS = '/org/gnome/shell/osk-layouts';

function assert(condition, what) {
    if (!condition)
        throw new Error(what);
}

function checkLayouts() {
    const files = Gio.resources_enumerate_children(LAYOUTS, Gio.ResourceLookupFlags.NONE)
        .filter(name => name.endsWith('-mobile.json'));
    let checked = 0;

    for (const file of files) {
        const bytes = Gio.resources_lookup_data(`${LAYOUTS}/${file}`, Gio.ResourceLookupFlags.NONE);
        const {levels} = JSON.parse(new TextDecoder().decode(bytes.toArray()));

        for (const {level, rows} of levels) {
            const row = rows.at(-1);
            // Number pads have none
            if (!row.some(key => key.action === 'emoji'))
                continue;

            const what = `${file}, ${level}`;
            const width = keys => keys.reduce((sum, key) => sum + (key.width ?? 1), 0);
            const space = row.findIndex(key => key.strings?.[0] === ' ');
            const total = width(row);

            assert(!row.some(key => key.action === 'languageMenu'), `${what}: has a language key`);
            assert(width([row[space]]) / total >= 0.4, `${what}: the space bar is too small`);
            // Second to last, before Enter
            const period = width(row.slice(0, -2)) / total;
            assert(period >= 0.75 && period <= 0.8, `${what}: the period begins at ${period}`);
            assert(row.at(-1).iconName === 'osk-enter-symbolic', `${what}: Enter is not last`);
            checked++;
        }
    }
    assert(checked > 200, `Only ${checked} levels checked`);
}

/**
 * run:
 */
export async function run() {
    checkLayouts();

    // First, as it changes the size class
    const seat = global.stage.context.get_backend().get_default_seat();
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);

    const sources = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    const setSources = async (...ids) => {
        sources.set_value('sources', new GLib.Variant('a(ss)', ids.map(id => ['xkb', id])));
        await Scripting.sleep(500);
    };
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    settings.set_boolean('screen-keyboard-enabled', true);
    Main.overview.hide();
    await Scripting.waitLeisure();
    await setSources('us', 'de');

    Main.layoutManager._sizeClass = SizeClass.XSMALL;
    const keyboard = Main.keyboard._keyboard;
    keyboard._updateKeys();
    keyboard.open();
    await Scripting.sleep(1000);

    let sent = '';
    keyboard._keyboardController.commit = text => {
        sent += text;
        return Promise.resolve();
    };

    const find = accept => {
        const walk = actor => {
            if (actor.keyButton)
                return accept(actor) ? actor : null;
            for (const child of actor.get_children()) {
                const key = walk(child);
                if (key)
                    return key;
            }
            return null;
        };
        return walk(keyboard._layers['default']);
    };
    const space = () => find(key => key._commitString === ' ');
    const press = async (actor, ms) => {
        const {origin, size} = actor.get_transformed_extents();
        touch.notify_touch_down(GLib.get_monotonic_time(), 0,
            origin.x + size.width / 2, origin.y + size.height / 2);
        await Scripting.sleep(ms);
        touch.notify_touch_up(GLib.get_monotonic_time(), 0);
        await Scripting.sleep(500);
    };

    // On the screen, over the full width, also below rows of eleven keys
    const {keyboardMonitor: monitor} = Main.layoutManager;
    const starts = key => (key.get_transformed_position()[0] - monitor.x) / monitor.width;
    for (const language of ['us', 'de']) {
        // eslint-disable-next-line no-await-in-loop
        await setSources(language, language === 'us' ? 'de' : 'us');
        const at = starts(find(key => key._commitString === '.'));
        if (keyboard.width === monitor.width && monitor.width < monitor.height)
            assert(Math.abs(at - 0.75) < 0.02, `${language}: the period is at ${at}`);
    }

    await setSources('us', 'de');
    assert(space().keyButton.label === 'English (US)', `The space bar says "${space().keyButton.label}"`);

    await press(space(), 50);
    assert(sent === ' ', `A tap on the space bar sent "${sent}"`);
    assert(!keyboard._languagePopup, 'A tap on the space bar opened the menu');

    await press(space(), 900);
    assert(sent === ' ', `A long press on the space bar sent "${sent}"`);
    assert(keyboard._languagePopup?.isOpen, 'A long press on the space bar opened no menu');

    const german = keyboard._languagePopup._getMenuItems()
        .find(item => item.label?.text === 'German');
    await press(german, 50);
    assert(space().keyButton.label === 'German', `After the choice it says "${space().keyButton.label}"`);
    assert(find(key => key._commitString === 'ü'), 'The keys are not German');

    // Nothing to tell apart
    await setSources('de');
    assert(!space().keyButton.label?.trim(), `With one language it says "${space().keyButton.label}"`);

    keyboard.close();
    await Scripting.sleep(500);
}
