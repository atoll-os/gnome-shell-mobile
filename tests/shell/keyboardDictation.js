/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {SizeClass} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests where the on-screen keyboard offers dictation: on a phone
// at the end of the suggestions, which leaves the space bar its width, and
// otherwise next to the emoji key.

export var METRICS = {};

const {InputContentPurpose: Purpose, InputContentHintFlags: Hints} = Clutter;

function assert(condition, what) {
    if (!condition)
        throw new Error(what);
}

/**
 * run:
 */
export async function run() {
    // First, as it changes the size class
    const seat = global.stage.context.get_backend().get_default_seat();
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);

    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    settings.set_boolean('screen-keyboard-enabled', true);
    Main.overview.hide();
    await Scripting.waitLeisure();

    const keyboard = Main.keyboard._keyboard;
    const controller = keyboard._keyboardController;
    const {_suggestions: suggestions, _dictationButton: button} = keyboard;

    // An extension may fill the suggestions whenever it likes
    const {setSuggestionsVisible} = Main.keyboard;
    Main.keyboard.setSuggestionsVisible = () => {};
    const suggest = (...words) => {
        Main.keyboard.resetSuggestions();
        words.forEach(word => keyboard.addSuggestion(word, () => {}));
        keyboard.setSuggestionsVisible(words.length > 0);
    };

    const setField = async (purpose, hints = 0) => {
        controller._purpose = purpose;
        controller.emit('purpose-changed', purpose);
        controller.emit('content-hints-changed', hints);
        await Scripting.sleep(100);
    };
    const setSizeClass = async sizeClass => {
        Main.layoutManager._sizeClass = sizeClass;
        keyboard._updateKeys();
        await Scripting.sleep(100);
    };

    const keys = () => {
        const found = [];
        const walk = actor => {
            if (actor.keyButton)
                found.push(actor);
            else
                actor.get_children().forEach(walk);
        };
        walk(keyboard._layers['default']);
        return found;
    };
    const hasKey = () => keys().some(
        key => key._icon?.icon_name === 'audio-input-microphone-symbolic');
    const spaceShare = () =>
        keys().find(key => key._commitString === ' ').width / keyboard.width;
    const extents = actor => {
        const {origin, size} = actor.get_transformed_extents();
        return {x: origin.x, y: origin.y, width: size.width, height: size.height};
    };

    await setSizeClass(SizeClass.XSMALL);
    await setField(Purpose.NORMAL);
    keyboard.open();
    await Scripting.sleep(1000);

    suggest('one', 'two', 'three');
    assert(!button.visible, 'Dictation is offered without a recognizer');

    keyboard._speechClient.findRecognizer = () => ({busName: ':1.0', language: 'en'});
    keyboard._syncDictationTarget();
    await Scripting.sleep(300);

    assert(button.mapped, 'No button for dictation');
    assert(!hasKey(), 'A phone has a key for dictation');
    assert(spaceShare() >= 0.39, `The space bar takes ${spaceShare()} of the width`);

    const at = extents(button);
    const words = [...suggestions].map(extents).sort((a, b) => a.x - b.x);
    assert(at.width >= 44, `The button is ${at.width} wide`);
    assert(at.x >= words[2].x + words[2].width, 'The button is not at the end');
    assert(at.x + at.width <= extents(keyboard).x + keyboard.width, 'The button is cut off');
    for (const word of words) {
        assert(Math.abs(word.width - words[0].width) <= 1, 'The suggestions differ in width');
        assert(word.y === at.y && word.height === at.height,
            `The button is ${at.height} high at ${at.y}, a suggestion ${word.height} at ${word.y}`);
    }

    // Without suggestions nothing moves
    const {height} = keyboard;
    suggest();
    await Scripting.sleep(300);
    assert(button.mapped, 'No button without suggestions');
    assert(JSON.stringify(extents(button)) === JSON.stringify(at), 'The button moved');
    assert(keyboard.height === height, `The keyboard is ${keyboard.height} high instead of ${height}`);

    let toggled = 0;
    keyboard._toggleDictation = () => toggled++;
    touch.notify_touch_down(GLib.get_monotonic_time(), 0,
        at.x + at.width / 2, at.y + at.height / 2);
    await Scripting.sleep(50);
    touch.notify_touch_up(GLib.get_monotonic_time(), 0);
    await Scripting.sleep(300);
    assert(toggled === 1, `A tap toggled dictation ${toggled} times`);

    keyboard._setDictationActive(true);
    assert(button.has_style_pseudo_class('latched'), 'Dictation does not show');
    keyboard._setDictationActive(false);
    assert(!button.has_style_pseudo_class('latched'), 'Dictation still shows');

    // Fields without suggestions have no row for the button alone, and
    // what must not be heard is not dictated
    for (const [what, purpose, hints] of [
        ['A password', Purpose.PASSWORD],
        ['A PIN', Purpose.DIGITS],
        ['A number', Purpose.NUMBER],
        ['An address', Purpose.URL],
        ['A terminal', Purpose.TERMINAL],
        ['Sensitive data', Purpose.NORMAL, Hints.SENSITIVE_DATA],
        ['Hidden text', Purpose.NORMAL, Hints.HIDDEN_TEXT],
    ]) {
        // eslint-disable-next-line no-await-in-loop
        await setField(purpose, hints);
        assert(!keyboard._strip.visible, `${what} has the row of the suggestions`);
        assert(!hasKey(), `${what} has a key for dictation`);
        // eslint-disable-next-line no-await-in-loop
        await setField(Purpose.NORMAL);
        assert(button.mapped, `No button after: ${what}`);
    }

    // Larger screens keep the key
    await setSizeClass(SizeClass.LARGE);
    assert(!keyboard._strip.visible, 'A tablet has the row of the suggestions');
    assert(hasKey(), 'A tablet has no key for dictation');
    await setField(Purpose.PASSWORD);
    assert(!hasKey(), 'A password has a key for dictation on a tablet');

    Main.keyboard.setSuggestionsVisible = setSuggestionsVisible;
    keyboard.close();
    await Scripting.sleep(500);
}
