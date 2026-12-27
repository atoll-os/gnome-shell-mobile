import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Graphene from 'gi://Graphene';
import IBus from 'gi://IBus';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Signals from '../misc/signals.js';

import * as BoxPointer from './boxpointer.js';
import * as InputSourceManager from './status/keyboard.js';
import * as IBusManager from '../misc/ibusManager.js';
import {getXkbInfo} from '../misc/keyboardManager.js';
import * as SpeechRecognizer from '../misc/speechRecognizer.js';
import * as Main from './main.js';
import {SizeClass} from './layout.js';
import * as PageIndicators from './pageIndicators.js';
import * as PopupMenu from './popupMenu.js';
import * as SwipeTracker from './swipeTracker.js';

export const KEYBOARD_ANIMATION_TIME = 150;

// Room left between the text cursor and the keyboard in a fullscreen window
const FULLSCREEN_CURSOR_MARGIN = 12;

// How long to wait for a client to draw itself in the size the keyboard leaves
// it, or in the full one
const WINDOW_RESIZE_TIMEOUT = 400;

// The same when it has the size already and only was to have another in between
const WINDOW_SAME_SIZE_TIMEOUT = 100;

const A11Y_APPLICATIONS_SCHEMA = 'org.gnome.desktop.a11y.applications';
const SHOW_KEYBOARD = 'screen-keyboard-enabled';
const EMOJI_PAGE_SEPARATION = 32;

/* KeyContainer puts keys in a grid where a 1:1 key takes this size */
const KEY_SIZE = 12;

const KEY_RELEASE_TIMEOUT = 50;

const PROBE_FONT_SIZE = 100;
// Room left at each side of a label
const LABEL_MARGIN = 2;

// How far a finger on the space bar moves for the text cursor's next step
const CURSOR_STEP = 10;

const BACKSPACE_WORD_DELETE_THRESHOLD = 50;

const AspectContainer = GObject.registerClass(
class AspectContainer extends St.Widget {
    _init(params) {
        super._init(params);
        this._ratio = 1;
    }

    setRatio(relWidth, relHeight) {
        this._ratio = relWidth / relHeight;
        this.queue_relayout();
    }

    vfunc_get_preferred_width(forHeight) {
        let [min, nat] = super.vfunc_get_preferred_width(forHeight);

        if (forHeight > 0)
            nat = Math.max(nat, forHeight * this._ratio);

        return [min, nat];
    }

    vfunc_get_preferred_height(forWidth) {
        let [min, nat] = super.vfunc_get_preferred_height(forWidth);

        if (forWidth > 0)
            nat = Math.max(nat, forWidth / this._ratio);

        return [min, nat];
    }

    vfunc_allocate(box) {
        if (box.get_width() > 0 && box.get_height() > 0) {
            const sizeRatio = box.get_width() / box.get_height();
            if (sizeRatio >= this._ratio) {
                /* Restrict horizontally */
                const width = box.get_height() * this._ratio;
                const diff = box.get_width() - width;

                box.x1 += Math.floor(diff / 2);
                box.x2 -= Math.ceil(diff / 2);
            }
        }

        super.vfunc_allocate(box);
    }
});

class NoGrabPopup extends PopupMenu.PopupMenu {
    constructor(actor, arrowSide) {
        super(actor, 0.5, arrowSide);

        actor.connectObject(
            'destroy', () => this.close(BoxPointer.PopupAnimation.FULL),
            'notify::mapped', () => {
                if (!actor.is_mapped())
                    this.close(BoxPointer.PopupAnimation.FULL);
            },
            this);

        this._clickGesture = new Clutter.ClickGesture();
        this._clickGesture.connect(
            'may-recognize', this._onMayRecognize.bind(this));
        this._clickGesture.connect(
            'recognize', () => this.close(BoxPointer.PopupAnimation.FULL));
    }

    _onMayRecognize(gesture) {
        const {x, y} = gesture.get_coords_abs();
        const targetActor = global.stage.get_actor_at_pos(Clutter.PickMode.ALL, x, y);

        return targetActor !== this.actor && !this.actor.contains(targetActor);
    }

    open(params = {}) {
        if (!super.open(params))
            return false;

        global.stage.add_action_full(
            'close-popup-gesture',
            Clutter.EventPhase.CAPTURE,
            this._clickGesture);
        return true;
    }

    close(params = {}) {
        if (!super.close(params))
            return false;
        global.stage.remove_action(this._clickGesture);
        return true;
    }

    destroy() {
        global.stage.remove_action(this._clickGesture);
        this.sourceActor.disconnectObject(this);
        super.destroy();
    }
};

function smallestCommons(arr) {
    var max = Math.max(...arr);
    var min = Math.min(...arr);
    var candidate = max;

    function smallestCommon(low, high) {
    // inner function to use 'high' variable
        function scm(l, h) {
            if (h % l === 0)
                return h;
            else
                return scm(l, h + high);
        }
        return scm(low, high);
    }

    for (var i = min; i <= max; i += 1)
        candidate = smallestCommon(i, candidate);


    return candidate;
}

/**
 * Gives the labels of some keys one font size: the theme's, or the largest
 * smaller one with which none of them is cut. The theme's follows the text
 * scaling, the size of the keys does not.
 *
 * @param {{button: St.Button, width: number, height: number}[]} keys - buttons
 *   with a label, and the size they get
 */
function fitLabels(keys) {
    if (keys.some(({width, height}) => width <= 0 || height <= 0))
        return;

    // Labels to measure with, one for each style: the buttons may have a font
    // size from here already
    const probes = new Map();
    for (const {button} of keys) {
        if (probes.has(button.style_class))
            continue;

        const probe = new St.Label({
            style_class: button.style_class,
            visible: false,
        });
        button.get_parent().add_child(probe);
        probe.ensure_style();
        probes.set(button.style_class, probe);
    }

    const getHeight = probe => probe.clutter_text.get_preferred_height(-1)[1];
    const setFontSize = (probe, size) => {
        probe.style = `font-size: ${size}px;`;
        probe.ensure_style();
    };
    // How much of a key's label has room on it, 1 for all of it
    const getRoom = ({button, width, height}) => {
        const {clutterText} = probes.get(button.style_class);
        const box = button.get_theme_node().get_content_box(
            new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));

        clutterText.text = button.label;
        const [, labelWidth] = clutterText.get_preferred_width(-1);
        const [, labelHeight] = clutterText.get_preferred_height(-1);
        return Math.min(1,
            box.get_width() / (labelWidth + 2 * LABEL_MARGIN),
            box.get_height() / labelHeight);
    };

    const rooms = keys.map(getRoom);
    let room = Math.min(...rooms);
    // The others fit when these do
    const tightKeys = keys.filter((_, i) => rooms[i] < room * 1.2);
    const sizes = new Map();
    if (room < 1) {
        for (const [styleClass, probe] of probes) {
            const height = getHeight(probe);
            setFontSize(probe, PROBE_FONT_SIZE);
            sizes.set(styleClass, Math.max(1,
                Math.ceil(PROBE_FONT_SIZE * room * height / getHeight(probe))));
        }

        // Text does not get smaller evenly, so see what comes out
        do {
            for (const [styleClass, probe] of probes)
                setFontSize(probe, sizes.get(styleClass));

            room = Math.min(...tightKeys.map(getRoom));
            if (room < 1)
                sizes.forEach((size, styleClass) => sizes.set(styleClass, Math.max(1, size - 1)));
        } while (room < 1 && Math.max(...sizes.values()) > 1);
    }

    for (const {button} of keys) {
        const size = sizes.get(button.style_class);
        button.style = size ? `font-size: ${size}px;` : null;
        button.ensure_style();
    }
    probes.forEach(probe => probe.destroy());
}

// Keys of a common size, whose labels fit on them
const KeyGrid = GObject.registerClass(
class KeyGrid extends St.Widget {
    _init(params) {
        super._init({
            layout_manager: new Clutter.GridLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                column_homogeneous: true,
                row_homogeneous: true,
            }),
            x_expand: true,
            y_expand: true,
            ...params,
        });

        this._fitLaterId = 0;
        this.connect('style-changed', () => this._fitLater());
        this.connect('notify::allocation', () => this._fitLater());
        // What changes while the keyboard is closed is made up for as it opens
        this.connect('notify::mapped', () => this._fitLater());
        this.connect('destroy', () => {
            if (this._fitLaterId)
                global.compositor.get_laters().remove(this._fitLaterId);
            this._fitLaterId = 0;
        });
    }

    // Not at once, as this can come in the middle of a layout
    _fitLater() {
        if (this._fitLaterId)
            return;

        this._fitLaterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._fitLaterId = 0;
                // Negative before the first layout
                const [width, height] = this.allocation.get_size();
                if (this.mapped && width > 0 && height > 0)
                    this.fitLabels(width, height);
                return GLib.SOURCE_REMOVE;
            });
    }

    // The keys take the size they get, whatever is on them: large text makes
    // no large keyboard
    vfunc_get_preferred_width(_forHeight) {
        return [0, 0];
    }

    vfunc_get_preferred_height(_forWidth) {
        return [0, 0];
    }

    // The size of a key's button in a cell of the grid
    _getButtonSize(key, cellWidth, cellHeight) {
        const box = key.get_theme_node().get_content_box(new Clutter.ActorBox({
            x1: 0,
            y1: 0,
            x2: Math.floor(cellWidth),
            y2: Math.floor(cellHeight),
        }));
        return {width: box.get_width(), height: box.get_height()};
    }
});

const KeyContainer = GObject.registerClass(
class KeyContainer extends KeyGrid {
    _init(keyContainerGesture) {
        super._init();
        this._gridLayout = this.layout_manager;
        this._nRows = 0;
        this._nCols = 0;
        this._maxNCols = 0;
        this._currentLayoutCol = 0;
        this._currentLayoutRow = 0;
        this._maxHeightInRow = 0;

        this._rows = [];
        this._rowSizes = [];

        this._keyContainerGesture = keyContainerGesture;

        // The levels of a layout have the same place, and one font size
        this._levels = [this];
        this._fit = {};
    }

    static joinLevels(levels) {
        const fit = {};
        for (const level of levels) {
            level._levels = levels;
            level._fit = fit;
        }
    }

    fitLabels(gridWidth, gridHeight) {
        // Every level comes here when it is first shown. The theme node is
        // the same one until the theme or the text scaling changes.
        const fit = {gridWidth, gridHeight, themeNode: this.get_theme_node()};
        if (Object.keys(fit).every(name => fit[name] === this._fit[name]))
            return;
        Object.assign(this._fit, fit);

        const groups = {letter: [], word: [], levelSwitch: [], space: []};
        for (const level of this._levels) {
            for (const {key, width, height} of level._getKeySizes(gridWidth, gridHeight)) {
                const button = key.keyButton;
                if (!button.label)
                    continue;

                let group = 'word';
                if (button.has_style_class_name('space-key'))
                    group = 'space';
                else if (button.has_style_class_name('action-levelSwitch'))
                    group = 'levelSwitch';
                else if ([...button.label].length === 1)
                    group = 'letter';
                groups[group].push({button, width, height});
            }
        }
        Object.values(groups).forEach(fitLabels);
    }

    _getKeySizes(gridWidth, gridHeight) {
        return this._rows.flatMap((row, i) => row.map(([key, , , width, height]) => ({
            key,
            ...this._getButtonSize(key,
                gridWidth * width / this._rowSizes[i],
                gridHeight * height / this._nRows),
        })));
    }

    appendRow() {
        this._rows.push([]);

        if (this._currentLayoutCol)
            this._rowSizes.push(this._currentLayoutCol);
        this._currentLayoutCol = 0;

        this._currentLayoutRow += this._maxHeightInRow;
        this._maxHeightInRow = 0;
    }

    appendKey(key, width = 1, height = 1, leftOffset = 0, rightOffset = 0) {
        const left = this._currentLayoutCol + leftOffset;
        const top = this._currentLayoutRow;

        this._rows[this._rows.length - 1].push([key, left, top, width, height]);

        this._currentLayoutCol += leftOffset + width + rightOffset;
        this._maxHeightInRow = Math.max(height, this._maxHeightInRow);
    }

    finishLayout() {
        // need to find a common multiple for all the row sizes, this multiple
        // then is the total width of the grid, and all rows can fit neatly
        // into the grid

        this._rowSizes.push(this._currentLayoutCol);
        this._nRows = this._currentLayoutRow + this._maxHeightInRow;
        this._maxNCols = Math.max(...this._rowSizes);

        let multiple = smallestCommons(this._rowSizes);
        if (multiple > 10000)
            multiple = 100;

        for (let i = 0; i < this._rows.length; i++) {
            const row = this._rows[i];
            const rowSize = this._rowSizes[i];
            const multi = multiple / rowSize;

            for (const col of row) {
                const [key, left, top, width, height] = col;
                this._gridLayout.attach(key,
                    left * KEY_SIZE * multi, top * KEY_SIZE,
                    width * KEY_SIZE * multi, height * KEY_SIZE);
                this._keyContainerGesture.add_key(key,
                    Math.round(left * KEY_SIZE * multi), Math.round(top * KEY_SIZE),
                    Math.round(width * KEY_SIZE * multi), Math.round(height * KEY_SIZE),
                    key.enabled);
            }
        }
    }

    getRatio() {
        return [this._maxNCols, this._nRows];
    }
});

const Suggestions = GObject.registerClass(
class Suggestions extends St.BoxLayout {
    _init() {
        super._init({
            style_class: 'word-suggestions',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });

        this.layout_manager.homogeneous = true;

        this._buttons = [];

        const firstButton = new St.Button({label: '', x_expand: true, reactive: false});
        this._buttons.push(firstButton);

        const secondButton = new St.Button({label: '', x_expand: true, reactive: false});
        this._buttons.push(secondButton);

        const thirdButton = new St.Button({label: '', x_expand: true, reactive: false});
        this._buttons.push(thirdButton);

        this._curButton = 0;

        this.add_child(secondButton);
        this.add_child(firstButton);
        this.add_child(thirdButton);
    }

    add(word, callback) {
        if (this._curButton === 3)
            throw new Error('Tried to add more than 3 buttons');

        const button = this._buttons[this._curButton];
        this._curButton++;

        button.label = word;
        button.add_style_class_name('has-suggestion');
        button.reactive = true;
        button._clickedId = button.connect('clicked', () => {
            callback();
        });
    }

    clear() {
        if (this._curButton === 0)
            return;

        for (const button of this) {
            button.label = '';
            button.remove_style_class_name('has-suggestion');
            button.reactive = false;
            if (button._clickedId) {
                button.disconnect(button._clickedId);
                delete button._clickedId;
            }
        }

        this._curButton = 0;
    }
});

class LanguageSelectionPopup extends NoGrabPopup {
    constructor(actor) {
        super(actor, St.Side.BOTTOM);

        const inputSourceManager = InputSourceManager.getInputSourceManager();
        const inputSources = inputSourceManager.inputSources;

        let item;
        for (const i in inputSources) {
            const is = inputSources[i];

            item = this.addAction(is.displayName, () => {
                inputSourceManager.activateInputSource(is, true);
            });
            item.can_focus = false;
            item.setOrnament(is === inputSourceManager.currentSource
                ? PopupMenu.Ornament.DOT
                : PopupMenu.Ornament.NO_DOT);
        }

        this.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        item = this.addSettingsAction(_('Keyboard Settings'), 'gnome-keyboard-panel.desktop');
        item.can_focus = false;

        actor.connectObject('notify::mapped', () => {
            if (!actor.is_mapped())
                this.close();
        }, this);
    }

    open(params) {
        if (!this._coverActor) {
            this._coverActor = new Clutter.Actor({reactive: true});
            this._coverActor.add_constraint(new Clutter.BindConstraint({
                source: Main.uiGroup,
                coordinate: Clutter.BindCoordinate.ALL,
            }));

            const closePopupGesture = new Clutter.LongPressGesture({
                name: 'OSK language popup close gesture',
                long_press_duration_ms: 0,
            });
            closePopupGesture.connect('notify::state', () => {
                if (closePopupGesture.state === Clutter.GestureState.RECOGNIZING)
                    this.close();
            });
            this._coverActor.add_action(closePopupGesture);

            Main.layoutManager.keyboardBox.add_child(this._coverActor);
        }

        return super.open(params);
    }

    close(params) {
        if (this._coverActor) {
            this._coverActor.destroy();
            delete this._coverActor;
        }
        return super.close(params);
    }

    destroy() {
        this.sourceActor.disconnectObject(this);

        if (this._coverActor)
            this._coverActor.destroy();
        super.destroy();
    }
}

/**
 * Creates the gesture that drives the keys of a KeyContainer
 *
 * @returns {Shell.OskGesture}
 */
function createKeyContainerGesture() {
    const gesture = new Shell.OskGesture({name: 'OSK key gesture'});

    gesture.connect('key-pressed', (_gesture, key) => key.press());
    gesture.connect('key-released', (_gesture, key) => key.release());
    gesture.connect('key-cancelled', (_gesture, key) => key.cancel());
    gesture.connect('long-press-begin',
        (_gesture, key) => key.longPressBegin());
    gesture.connect('long-press-moved',
        (_gesture, key, actor) => key.longPressMoved(actor));

    return gesture;
}

const Key = GObject.registerClass({
    Signals: {
        'long-press': {},
        'pressed': {},
        'released': {},
        'cancelled': {},
        'keyval': {param_types: [GObject.TYPE_UINT]},
        'commit': {param_types: [GObject.TYPE_STRING]},
    },
}, class Key extends St.BoxLayout {
    _init(params, extendedKeys = []) {
        const {label, iconName, commitString, keyval, hasAction, useInternalClickGesture} =
            {keyval: 0, useInternalClickGesture: true, ...params};

        super._init({style_class: 'key-container'});

        this.keyButton = this._makeKey(commitString, label, iconName);
        if (useInternalClickGesture)
            this.keyButton.connect('clicked', () => this.release());
        else
            this.keyButton.get_click_gesture().enabled = false;

        /* Add the key in a container, so keys can be padded without losing
         * logical proportions between those.
         */
        this.add_child(this.keyButton);
        this.connect('destroy', this._onDestroy.bind(this));

        this._extendedKeys = extendedKeys;
        this._extendedKeyboard = null;
        this._hasAction = hasAction;

        this._commitString = commitString;
        this._keyval = keyval;
        this._enabled = true;
    }

    press() {
        this.keyButton.add_style_pseudo_class('active');
        this.emit('pressed');
    }

    release() {
        this.keyButton.remove_style_pseudo_class('active');

        if (this.keyButton.checked) {
            if (this._currentExtendedKeyButton) {
                const extendedKey = this._currentExtendedKeyButton.extendedKey;

                this.emit('commit', extendedKey);

                this._currentExtendedKeyButton.remove_style_pseudo_class('active');
                delete this._currentExtendedKeyButton;
                this._hideSubkeys();
            }

            return;
        }

        if (this._keyval)
            this.emit('keyval', this._keyval);
        else if (this._commitString)
            this.emit('commit', this._commitString);
        else if (!this._hasAction)
            console.error('Need keyval, commitString or an action');

        this.emit('released');
    }

    cancel() {
        this.keyButton.remove_style_pseudo_class('active');
        this.emit('cancelled');
    }

    longPressBegin() {
        this.emit('long-press');

        if (this._extendedKeys.length > 0) {
            this._ensureExtendedKeysPopup();
            this._showSubkeys();
            return true;
        }

        return false;
    }

    longPressMoved(newActor) {
        this._currentExtendedKeyButton?.remove_style_pseudo_class('active');

        this._currentExtendedKeyButton =
            this._extendedKeyboard?.contains(newActor) ? newActor : null;

        this._currentExtendedKeyButton?.add_style_pseudo_class('active');
    }

    get iconName() {
        return this._icon.icon_name;
    }

    set iconName(value) {
        this._icon.icon_name = value;
    }

    get enabled() {
        return this._enabled;
    }

    set enabled(enabled) {
        if (this._enabled === enabled)
            return;

        this._enabled = enabled;

        if (enabled)
            this.keyButton.remove_style_class_name('disabled');
        else
            this.keyButton.add_style_class_name('disabled');
    }

    _onDestroy() {
        if (this._boxPointer) {
            this._boxPointer.destroy();
            this._boxPointer = null;
        }
    }

    _ensureExtendedKeysPopup() {
        if (this._extendedKeys.length === 0)
            return;

        if (this._boxPointer)
            return;

        this._boxPointer = new BoxPointer.BoxPointer(St.Side.BOTTOM);
        this._boxPointer.y_align = Clutter.ActorAlign.START;
        this._boxPointer.hide();
        Main.layoutManager.keyboardBox.add_child(this._boxPointer);
        this._boxPointer.setPosition(this.keyButton, 0.5);

        // Adds style to existing keyboard style to avoid repetition
        this._boxPointer.add_style_class_name('keyboard-subkeys-boxpointer');
        this._getExtendedKeys();
        this.keyButton._extendedKeys = this._extendedKeyboard;
    }

    _getKeyvalFromString(string) {
        const unicode = string?.length ? string.charCodeAt(0) : undefined;
        return Clutter.unicode_to_keysym(unicode);
    }

    _showSubkeys() {
        this._boxPointer.open(BoxPointer.PopupAnimation.FULL);
        this.keyButton.connectObject('notify::mapped', () => {
            if (!this.keyButton.is_mapped())
                this._hideSubkeys();
        }, this);

        this.keyButton.checked = true;

        this._coverActor = new Clutter.Actor({reactive: true});
        this._coverActor.add_constraint(new Clutter.BindConstraint({
            source: Main.uiGroup,
            coordinate: Clutter.BindCoordinate.ALL,
        }));

        const hideSubkeysGesture = new Clutter.LongPressGesture({
            name: 'OSK subkeys hide gesture',
            long_press_duration_ms: 0,
        });
        hideSubkeysGesture.connect('notify::state', () => {
            if (hideSubkeysGesture.state === Clutter.GestureState.RECOGNIZING)
                this._hideSubkeys();
        });
        this._coverActor.add_action(hideSubkeysGesture);

        Main.layoutManager.keyboardBox.insert_child_below(this._coverActor, this._boxPointer);
    }

    _hideSubkeys() {
        if (this._boxPointer)
            this._boxPointer.close(BoxPointer.PopupAnimation.FULL);
        this.keyButton.disconnectObject(this);

        this.keyButton.checked = false;

        this._coverActor.destroy();
    }

    _makeKey(commitString, label, icon) {
        const button = new St.Button({
            style_class: 'keyboard-key',
            x_expand: true,
        });

        if (icon) {
            const child = new St.Icon({icon_name: icon});
            button.set_child(child);
            this._icon = child;
        } else if (label) {
            button.set_label(label);
        } else if (commitString) {
            button.set_label(commitString);
        }

        return button;
    }

    _getExtendedKeys() {
        this._extendedKeyboard = new St.BoxLayout({
            style_class: 'key-container',
            orientation: Clutter.Orientation.HORIZONTAL,
        });
        for (let i = 0; i < this._extendedKeys.length; ++i) {
            const extendedKey = this._extendedKeys[i];
            const key = this._makeKey(extendedKey);

            key.connect('clicked', () => {
                this.emit('commit', extendedKey);
                this._hideSubkeys();
            });

            key.extendedKey = extendedKey;
            this._extendedKeyboard.add_child(key);
        }
        this._boxPointer.bin.add_child(this._extendedKeyboard);

        const sync = () => {
            const [width, height] = this.keyButton.allocation.get_size();
            const buttons = this._extendedKeyboard.get_children();
            buttons.forEach(button => button.set_size(width, height));
            fitLabels(buttons.map(button => ({button, width, height})));
        };
        this.keyButton.connect('notify::allocation', sync);
        this._extendedKeyboard.connect('style-changed', sync);
        sync();
    }

    get subkeys() {
        return this._boxPointer;
    }

    setLatched(latched) {
        if (latched)
            this.keyButton.add_style_pseudo_class('latched');
        else
            this.keyButton.remove_style_pseudo_class('latched');
    }
});

/**
 * Creates the gesture of a finger that slides sideways on the space bar
 *
 * @param {Key} spaceBar - the space bar
 * @param {Function} onStep - called for each step, with whether it is forward
 * @returns {Clutter.PanGesture}
 */
function createSpaceBarGesture(spaceBar, onStep) {
    const gesture = new Clutter.PanGesture({
        name: 'OSK space bar gesture',
        pan_axis: Clutter.PanAxis.X,
        max_n_points: 1,
        // Before the edge drag, and with the overview's swipe between
        // workspaces, which it then comes ahead of as the inner one
        begin_threshold: 16,
    });

    // The finger may leave the space bar, which cancels the key, but once
    // the key was released for another finger's, its press is over
    let pressed = false;
    spaceBar.connect('pressed', () => (pressed = true));
    spaceBar.connect('released', () => (pressed = false));

    let lastX = 0;
    gesture.connect('may-recognize', () => pressed);
    gesture.connect('recognize', () => {
        lastX = gesture.get_centroid_abs().x;
        onStep(lastX > gesture.get_begin_centroid_abs().x);
    });
    gesture.connect('pan-update', () => {
        const {x} = gesture.get_centroid_abs();
        while (Math.abs(x - lastX) >= CURSOR_STEP) {
            const forward = x > lastX;
            lastX += forward ? CURSOR_STEP : -CURSOR_STEP;
            onStep(forward);
        }
    });

    return gesture;
}

class KeyboardModel {
    constructor(groupName) {
        this._model = this._loadModel(groupName);
    }

    _loadModel(groupName) {
        const file = Gio.File.new_for_uri(
            `resource:///org/gnome/shell/osk-layouts/${groupName}.json`);
        const [success_, contents] = file.load_contents(null);

        const decoder = new TextDecoder();
        return JSON.parse(decoder.decode(contents));
    }

    getLevels() {
        return this._model.levels;
    }

    getKeysForLevel(levelName) {
        return this._model.levels.find(level => level === levelName);
    }
}

class FocusTracker extends Signals.EventEmitter {
    constructor() {
        super();

        global.display.connectObject(
            'notify::focus-window', () => {
                this._setCurrentWindow(global.display.focus_window);


                this.emit('window-changed', this._currentWindow);
            },
            'window-created', (display, window) => {
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    const windowActor = window.get_compositor_private();
                    if (!windowActor)
                        return GLib.SOURCE_REMOVE;

                    // We assume skip_taskbar windows are popovers
                    if (window.skip_taskbar) {
                        this.emit('focus-popover-added', window);

                        window.connect('unmanaging', () => {
                            this.emit('focus-popover-removed', window);
                        });
                    }

                    return GLib.SOURCE_REMOVE;
                });
            },
            'grab-op-begin', (display, window, op, _sprite) => {
                if (window === this._currentWindow &&
                    (op === Meta.GrabOp.MOVING || op === Meta.GrabOp.KEYBOARD_MOVING))
                    this.emit('window-grabbed');
            }, this);

        this._setCurrentWindow(global.display.focus_window);

        this._ibusManager = IBusManager.getIBusManager();
        this._ibusManager.connectObject(
            'focus-in', () => this.emit('focus-changed', true),
            'focus-out', () => this.emit('focus-changed', false),
            this);
    }

    destroy() {
        this._currentWindow?.disconnectObject(this);
        global.display.disconnectObject(this);
        this._ibusManager.disconnectObject(this);
    }

    get currentWindow() {
        return this._currentWindow;
    }

    _setCurrentWindow(window) {
        this._currentWindow?.disconnectObject(this);

        this._currentWindow = window;

        if (this._currentWindow) {
            this._currentWindow.connectObject(
                'notify::maximized-vertically', () => this.emit('window-maximize-changed'),
                'notify::fullscreen', () => this.emit('window-fullscreen-changed'), this);
        }
    }
}

const EmojiPage = GObject.registerClass(
class EmojiPage extends KeyGrid {
    _init(nCols, nRows) {
        super._init({style_class: 'emoji-page'});
        this._nCols = nCols;
        this._nRows = nRows;
        this._keys = [];

        /* Set an expander actor so all proportions are right despite the page
         * not having all rows/cols filled in.
         */
        this.layout_manager.attach(new Clutter.Actor(), 0, 0, nCols, nRows);
    }

    appendKey(key) {
        const n = this._keys.push(key) - 1;
        this.layout_manager.attach(key,
            n % this._nCols, Math.floor(n / this._nCols), 1, 1);
    }

    fitLabels(gridWidth, gridHeight) {
        fitLabels(this._keys.map(key => ({
            button: key.keyButton,
            ...this._getButtonSize(key,
                gridWidth / this._nCols, gridHeight / this._nRows),
        })));
    }
});

const EmojiPager = GObject.registerClass({
    Properties: {
        'delta': GObject.ParamSpec.int(
            'delta', null, null,
            GObject.ParamFlags.READWRITE,
            GLib.MININT32, GLib.MAXINT32, 0),
    },
    Signals: {
        'emoji': {param_types: [GObject.TYPE_STRING]},
        'page-changed': {
            param_types: [GObject.TYPE_STRING, GObject.TYPE_INT, GObject.TYPE_INT],
        },
    },
}, class EmojiPager extends St.Widget {
    _init(sections) {
        super._init({
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            clip_to_allocation: true,
            y_expand: true,
        });
        this._sections = sections;

        this._pages = [];
        this._panel = null;
        this._curPage = null;
        this._followingPage = null;
        this._followingPanel = null;
        this._delta = 0;
        this._width = null;

        const swipeTracker = new SwipeTracker.SwipeTracker(this,
            Clutter.Orientation.HORIZONTAL,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            {
                allowDrag: true,
                allowScroll: true,
                name: 'EmojiPager swipe tracker',
            });
        swipeTracker.connect('begin', this._onSwipeBegin.bind(this));
        swipeTracker.connect('update', this._onSwipeUpdate.bind(this));
        swipeTracker.connect('end', this._onSwipeEnd.bind(this));
        this._swipeTracker = swipeTracker;

        this.connect('destroy', () => this._onDestroy());
    }

    _onDestroy() {
        if (this._swipeTracker) {
            this._swipeTracker.destroy();
            delete this._swipeTracker;
        }
    }

    get delta() {
        return this._delta;
    }

    set delta(value) {
        if (this._delta === value)
            return;

        this._delta = value;
        this.notify('delta');

        const followingPage = this.getFollowingPage();

        if (this._followingPage !== followingPage) {
            if (this._followingPanel) {
                this._followingPanel.destroy();
                this._followingPanel = null;
            }

            if (followingPage != null) {
                this._followingPanel = this._generatePanel(followingPage);
                this.add_child(this._followingPanel);
            }

            this._followingPage = followingPage;
        }

        const multiplier = this.text_direction === Clutter.TextDirection.RTL
            ? -1 : 1;

        this._panel.translation_x = value * multiplier;
        if (this._followingPanel) {
            const translation = value < 0
                ? this._width + EMOJI_PAGE_SEPARATION
                : -this._width - EMOJI_PAGE_SEPARATION;

            this._followingPanel.translation_x =
                (value * multiplier) + (translation * multiplier);
        }
    }

    _prevPage(nPage) {
        return (nPage + this._pages.length - 1) % this._pages.length;
    }

    _nextPage(nPage) {
        return (nPage + 1) % this._pages.length;
    }

    getFollowingPage() {
        if (this.delta === 0)
            return null;

        if (this.delta < 0)
            return this._nextPage(this._curPage);
        else
            return this._prevPage(this._curPage);
    }

    _onSwipeUpdate(tracker, progress) {
        this.delta = -progress * this._width;
        return false;
    }

    _onSwipeBegin(tracker) {
        this.remove_transition('delta');

        this._width = this.width;
        const points = [-1, 0, 1];
        tracker.confirmSwipe(this._width, points, 0, 0);
    }

    _onSwipeEnd(tracker, duration, endProgress, endCb) {
        this.remove_all_transitions();
        if (endProgress === 0) {
            this.ease_property('delta', 0, {
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                duration,
                onStopped: () => endCb?.(),
            });
        } else {
            const value = endProgress < 0
                ? this._width + EMOJI_PAGE_SEPARATION
                : -this._width - EMOJI_PAGE_SEPARATION;
            this.ease_property('delta', value, {
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                duration,
                onStopped: () => {
                    this.setCurrentPage(this.getFollowingPage());
                    endCb?.();
                },
            });
        }
    }

    _initPagingInfo() {
        this._pages = [];

        for (let i = 0; i < this._sections.length; i++) {
            const section = this._sections[i];
            const itemsPerPage = this._nCols * this._nRows;
            const nPages = Math.ceil(section.keys.length / itemsPerPage);
            let page = -1;
            let pageKeys;

            for (let j = 0; j < section.keys.length; j++) {
                if (j % itemsPerPage === 0) {
                    page++;
                    pageKeys = [];
                    this._pages.push({pageKeys, nPages, page, section: this._sections[i]});
                }

                pageKeys.push(section.keys[j]);
            }
        }
    }

    _lookupSection(section, nPage) {
        for (let i = 0; i < this._pages.length; i++) {
            const page = this._pages[i];

            if (page.section === section && page.page === nPage)
                return i;
        }

        return -1;
    }

    _generatePanel(nPage) {
        const panel = new EmojiPage(this._nCols, this._nRows);
        for (const {label, variants} of this._pages[nPage].pageKeys) {
            const key = new Key({commitString: label}, variants);
            key.connect('commit', (actor, str) => {
                this.emit('emoji', str);
            });
            panel.appendKey(key);
        }

        return panel;
    }

    setCurrentPage(nPage) {
        if (this._curPage === nPage)
            return;

        this._curPage = nPage;

        if (this._panel) {
            this._panel.destroy();
            this._panel = null;
        }

        /* Reuse followingPage if possible */
        if (nPage === this._followingPage) {
            this._panel = this._followingPanel;
            this._followingPanel = null;
        }

        if (this._followingPanel)
            this._followingPanel.destroy();

        this._followingPanel = null;
        this._followingPage = null;
        this._delta = 0;

        if (!this._panel) {
            this._panel = this._generatePanel(nPage);
            this.add_child(this._panel);
        }

        const page = this._pages[nPage];
        this.emit('page-changed', page.section.first, page.page, page.nPages);
    }

    setCurrentSection(section, nPage) {
        for (let i = 0; i < this._pages.length; i++) {
            const page = this._pages[i];

            if (page.section === section && page.page === nPage) {
                this.setCurrentPage(i);
                break;
            }
        }
    }

    setRatio(nCols, nRows) {
        this._nCols = nCols;
        this._nRows = nRows;
        this._initPagingInfo();
    }
});

const EmojiSelection = GObject.registerClass({
    Signals: {
        'emoji-selected': {param_types: [GObject.TYPE_STRING]},
        'close-request': {},
        'toggle': {},
        'keyval-press': {param_types: [GObject.TYPE_UINT]},
        'keyval-release': {param_types: [GObject.TYPE_UINT]},
    },
}, class EmojiSelection extends St.Widget {
    _init() {
        const gridLayout = new Clutter.GridLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            column_homogeneous: true,
            row_homogeneous: true,
        });
        super._init({
            layout_manager: gridLayout,
            style_class: 'emoji-panel',
            x_expand: true,
            y_expand: true,
            text_direction: global.stage.text_direction,
        });

        this._sections = [
            {first: 'grinning face', iconName: 'emoji-people-symbolic'},
            {first: 'monkey face', iconName: 'emoji-nature-symbolic'},
            {first: 'grapes', iconName: 'emoji-food-symbolic'},
            {first: 'globe showing Europe-Africa', iconName: 'emoji-travel-symbolic'},
            {first: 'jack-o-lantern', iconName: 'emoji-activities-symbolic'},
            {first: 'muted speaker', iconName: 'emoji-objects-symbolic'},
            {first: 'ATM sign', iconName: 'emoji-symbols-symbolic'},
        ];

        this._gridLayout = gridLayout;
        this._populateSections();

        this._pagerBox = new Clutter.Actor({
            layout_manager: new Clutter.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
            }),
        });

        this._emojiPager = new EmojiPager(this._sections);
        this._emojiPager.connect('page-changed', (pager, sectionLabel, page, nPages) => {
            this._onPageChanged(sectionLabel, page, nPages);
        });
        this._emojiPager.connect('emoji', (pager, str) => {
            this.emit('emoji-selected', str);
        });
        this._pagerBox.add_child(this._emojiPager);

        this._pageIndicator = new PageIndicators.PageIndicators(
            Clutter.Orientation.HORIZONTAL);
        this._pageIndicator.y_expand = false;
        this._pageIndicator.y_align = Clutter.ActorAlign.START;
        this._pagerBox.add_child(this._pageIndicator);
        this._pageIndicator.setReactive(false);

        this._emojiPager.connect('notify::delta', () => {
            this._updateIndicatorPosition();
        });

        this._bottomRow = this._createBottomRow();

        this._curPage = 0;

        this._emojiPager.setRatio(10, 3);
        this._bottomRow.setRatio(10, 1);
        this._gridLayout.attach(this._pagerBox, 0, 0, KEY_SIZE, 3 * KEY_SIZE);
        this._gridLayout.attach(this._bottomRow, 0, 3 * KEY_SIZE, KEY_SIZE, KEY_SIZE);
    }

    vfunc_map() {
        this._emojiPager.setCurrentPage(0);
        super.vfunc_map();
    }

    _onPageChanged(sectionFirst, page, nPages) {
        this._curPage = page;
        this._pageIndicator.setNPages(nPages);
        this._updateIndicatorPosition();

        for (let i = 0; i < this._sections.length; i++) {
            const sect = this._sections[i];
            sect.button.setLatched(sectionFirst === sect.first);
        }
    }

    _updateIndicatorPosition() {
        // The pager has no width before it is shown
        const {delta, width} = this._emojiPager;
        this._pageIndicator.setCurrentPosition(
            this._curPage - (delta ? delta / width : 0));
    }

    _findSection(emoji) {
        for (let i = 0; i < this._sections.length; i++) {
            if (this._sections[i].first === emoji)
                return this._sections[i];
        }

        return null;
    }

    _populateSections() {
        const file = Gio.File.new_for_uri('resource:///org/gnome/shell/osk-layouts/emoji.json');
        const [success_, contents] = file.load_contents(null);

        const emoji = JSON.parse(new TextDecoder().decode(contents));

        let variants = [];
        let currentKey = 0;
        let currentSection = null;

        for (let i = 0; i < emoji.length; i++) {
            /* Group variants of a same emoji so they appear on the key popover */
            if (emoji[i].name.startsWith(emoji[currentKey].name)) {
                variants.push(emoji[i].char);
                if (i < emoji.length - 1)
                    continue;
            }

            const newSection = this._findSection(emoji[currentKey].name);
            if (newSection != null) {
                currentSection = newSection;
                currentSection.keys = [];
            }

            /* Create the key */
            const label = emoji[currentKey].char + String.fromCharCode(0xFE0F);
            currentSection.keys.push({label, variants});
            currentKey = i;
            variants = [];
        }
    }

    _createBottomRow() {
        this._keyContainerGesture = createKeyContainerGesture();
        this._keyContainerGesture.set_current_level('default');

        const row = new KeyContainer(this._keyContainerGesture);
        let key;

        row.appendRow();

        key = new Key({
            label: 'ABC',
            hasAction: true,
            useInternalClickGesture: false,
        }, []);
        key.keyButton.add_style_class_name('default-key');
        key.keyButton.add_style_class_name('bottom-row-key');
        key.connect('released', () => this.emit('toggle'));
        row.appendKey(key, 1.5);

        for (let i = 0; i < this._sections.length; i++) {
            const section = this._sections[i];

            key = new Key({
                iconName: section.iconName,
                useInternalClickGesture: false,
            }, []);
            key.keyButton.add_style_class_name('bottom-row-key');
            key.connect('released', () => this._emojiPager.setCurrentSection(section, 0));
            row.appendKey(key);

            section.button = key;
        }

        key = new Key({
            iconName: 'edit-clear-symbolic',
            hasAction: true,
            useInternalClickGesture: false,
        }, []);
        key.keyButton.add_style_class_name('default-key');
        key.keyButton.add_style_class_name('bottom-row-key');
        key.connect('long-press', () => {
            this.emit('keyval-press', Clutter.KEY_BackSpace);
            this._isLongPress = true;
        });
        key.connect('released', () => {
            if (this._isLongPress) {
                this.emit('keyval-release', Clutter.KEY_BackSpace);
                delete this._isLongPress;
                return;
            }

            this.emit('keyval-press', Clutter.KEY_BackSpace);
            this.emit('keyval-release', Clutter.KEY_BackSpace);
        });
        key.connect('cancelled', () => {
            if (this._isLongPress) {
                this.emit('keyval-release', Clutter.KEY_BackSpace);
                delete this._isLongPress;
            }
        });
        row.appendKey(key, 1.5);
        row.finishLayout();

        const actor = new AspectContainer({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            reactive: true,
        });
        actor.add_child(row);
        actor.add_action(this._keyContainerGesture);

        return actor;
    }
});

export class KeyboardManager extends Signals.EventEmitter {
    constructor() {
        super();

        this._keyboard = null;
        this._a11yApplicationsSettings = new Gio.Settings({schema_id: A11Y_APPLICATIONS_SCHEMA});
        this._a11yApplicationsSettings.connect('changed', this._syncEnabled.bind(this));

        this._suggestionsVisible = false;

        this._seat = global.stage.context.get_backend().get_default_seat();
        this._seat.connect('notify::touch-mode', this._syncEnabled.bind(this));

        this._lastDevice = null;
        global.backend.connect('last-device-changed', (backend, device) => {
            if (device.device_type === Clutter.InputDeviceType.KEYBOARD_DEVICE)
                return;

            this._lastDevice = device;
            this._syncEnabled();
        });

        const allowedModes = Shell.ActionMode.ALL & ~Shell.ActionMode.LOCK_SCREEN;
        const bottomDragGesture = new Shell.EdgeDragGesture({
            name: 'OSK show bottom drag',
            side: St.Side.BOTTOM,
            enabled: false,
        });
        bottomDragGesture.connect('may-recognize', () => {
            return allowedModes & Main.actionMode;
        });
        bottomDragGesture.connect('progress', (_action, progress) => {
            this._keyboard?.gestureProgress(progress);
        });
        bottomDragGesture.connect('end', () => {
            this._keyboard?.gestureActivate(Main.layoutManager.bottomIndex);
        });
        bottomDragGesture.connect('cancel', () => {
            this._keyboard?.gestureCancel();
        });
        global.stage.add_action(bottomDragGesture);
        this._bottomDragGesture = bottomDragGesture;

        const doubleClickGesture = new Clutter.ClickGesture({
            name: 'OSK double click gesture',
            n_clicks_required: 2,
        });
        doubleClickGesture.connect('may-recognize', () => {
            if (!(allowedModes & Main.actionMode))
                return false;

            const clickCoords = doubleClickGesture.get_coords_abs();
            const monitorY2 =
                Main.layoutManager.keyboardMonitor.y + Main.layoutManager.keyboardMonitor.height;

            return clickCoords.y > monitorY2 - 30;
        });
        doubleClickGesture.connect('recognize', () => this._keyboard?.open());
        global.stage.add_action(doubleClickGesture);

        this._syncEnabled();
    }

    _lastDeviceIsTouchscreen() {
        if (!this._lastDevice)
            return true;

        const deviceType = this._lastDevice.get_device_type();
        return deviceType === Clutter.InputDeviceType.TOUCHSCREEN_DEVICE;
    }

    _syncEnabled() {
        const enableKeyboard = this._a11yApplicationsSettings.get_boolean(SHOW_KEYBOARD);
        const autoEnabled = this._seat.get_touch_mode() && this._lastDeviceIsTouchscreen();
        const enabled = enableKeyboard || autoEnabled;

        if (!enabled && !this._keyboard)
            return;

        if (enabled && !this._keyboard) {
            this._keyboard = new Keyboard();
            this._keyboard.setSuggestionsVisible(this._suggestionsVisible);
            this._keyboard.connect('visibility-changed', () => {
                this.emit('visibility-changed');
            });
        } else if (!enabled && this._keyboard) {
            this._keyboard.destroy();
            this._keyboard = null;
        }
    }

    get keyboardActor() {
        return this._keyboard;
    }

    get visible() {
        return this._keyboard && this._keyboard.visible;
    }

    open(monitor) {
        Main.layoutManager.keyboardIndex = monitor;

        if (this._keyboard)
            this._keyboard.open();
    }

    close() {
        if (this._keyboard)
            this._keyboard.close();
    }

    addSuggestion(text, callback) {
        if (this._keyboard)
            this._keyboard.addSuggestion(text, callback);
    }

    resetSuggestions() {
        if (this._keyboard)
            this._keyboard.resetSuggestions();
    }

    setSuggestionsVisible(visible) {
        this._suggestionsVisible = visible;
        this._keyboard?.setSuggestionsVisible(visible);
    }
}

export const Keyboard = GObject.registerClass({
    Signals: {
        'visibility-changed': {},
    },
}, class Keyboard extends St.BoxLayout {
    _init() {
        super._init({
            name: 'keyboard',
            reactive: true,
            // Keyboard models are defined in LTR, we must override
            // the locale setting in order to avoid flipping the
            // keyboard on RTL locales.
            text_direction: Clutter.TextDirection.LTR,
            orientation: Clutter.Orientation.VERTICAL,
            y_expand: true,
            y_align: Clutter.ActorAlign.END,
            request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH,
        });

        this._focusInExtendedKeys = false;
        this._emojiActive = false;

        this._languagePopup = null;
        this._focusWindow = null;
        this._focusPopovers = new Set();

        this._latched = false; // current level is latched
        this._modifiers = new Set();
        this._modifierKeys = new Map();

        this._suggestions = null;
        this._suggestionsVisible = false;

        this._longPressedKeyvals = new Map();

        this._focusTracker = new FocusTracker();
        this._focusTracker.connectObject(
            'window-changed', this._onFocusChanged.bind(this),
            'focus-popover-added', this._onFocusPopoverAdded.bind(this),
            'focus-popover-removed', this._onFocusPopoverRemoved.bind(this),
            'focus-changed', (_tracker, hasFocus) => {
                if (!hasFocus)
                    this._stopDictation(true);
            },
            this);

        this._fitted = null;
        this._focusTracker.connectObject(
            'window-maximize-changed', () => this._fitFocusWindow(),
            'window-fullscreen-changed', () => {
                this._syncFullscreenShift();
                this._fitFocusWindow();
            }, this);
        Main.inputMethod.connectObject(
            'cursor-location-changed', (_method, rect) => this._onCursorLocationChanged(rect), this);
        this._floatingWindow = null;
        this._shiftedWindow = null;
        this._fullscreenShift = 0;
        this._shiftAdjustment = new St.Adjustment({actor: this, lower: 0, upper: 100000});
        this._shiftAdjustment.connect('notify::value', () => this._followKeyboard());
        this._popoverShift = 0;
        this._popupArea = null;
        this._cursor = null;

        this._showIdleId = 0;

        this._keyboardVisible = false;
        this._keyboardRequested = false;

        Main.layoutManager.connectObject(
            'monitors-changed', this._relayout.bind(this),
            'notify::size-class', () => {
                this._updateKeys();
                this._relayout();
            },
            this);

        this._setupKeyboard();

        this.translation_y = this.get_preferred_height(-1)[1];
        this.connect('notify::translation-y', () => this._followKeyboard());
        this._keyboardHeightNotifyId = this.connect('notify::allocation', () => {
            const monitor = Main.layoutManager.keyboardMonitor;
            const x = monitor.x;
            const y = (monitor.y + monitor.height) - this.allocation.get_height();

            Main.inputMethod.set_input_rect(x, Math.floor(y), Math.ceil(this.allocation.get_width()), Math.ceil(this.allocation.get_height()));
            this._syncFullscreenShift();
            this._followKeyboard();

            if (this.mapped)
                return;

            this.translation_y = this.height;
        });

        this._windowBeforeOverview = null;
        Main.overview.connectObject(
            'showing', () => this._leaveForOverview(),
            'shown', () => (this._windowBeforeOverview = null),
            'hiding', () => this._closeNow(),
            'hidden', () => this._returnFromOverview(), this);

        this._panGesture = new Clutter.PanGesture({
            pan_axis: Clutter.PanAxis.Y,
            max_n_points: 1,
            // increase the necessary amount of panning a bit so it doesn't
            // happen accidentally while typing
            begin_threshold: 24,
        });
        this._panGesture.connect('may-recognize', this._panMayRecognize.bind(this));
        this._panGesture.connect('recognize', this._panBegin.bind(this));
        this._panGesture.connect('pan-update', this._panUpdate.bind(this));
        this._panGesture.connect('end', this._panEnd.bind(this));
        this._panGesture.connect('cancel', this._panEnd.bind(this));
        this._panGesture.enabled = false;
        Main.uiGroup.add_action(this._panGesture); // don't add to stage so that Metagesture tracker doesn't complain

        this.connect('destroy', this._onDestroy.bind(this));
    }

    _panMayRecognize(gesture) {
        const beginCoords = gesture.get_begin_centroid_abs();
        if (!this.get_transformed_extents().contains_point(beginCoords))
            return true;

        const coords = gesture.get_centroid_abs();
        const delta = coords.y - beginCoords.y;

        return delta > 0;
    }

    _panBegin(gesture) {
        this.remove_transition('translation-y');

        this._keyboardBeginY = this.get_transformed_extents().origin.y;
        const y = gesture.get_begin_centroid_abs().y;

        this._panBeginY = y;
        this._panCurY = y;
        this._panPulled = this.translation_y;
        this._panBehind = 0;
    }

    _panUpdate(gesture) {
        const latestDeltaVec = gesture.get_delta();
        const deltaY = latestDeltaVec.get_y();

        if (this._panCurY < this._keyboardBeginY) {
            this._panCurY += deltaY;
            return;
        }
        this._panCurY += deltaY;
        this._panPulled = Math.max(0, this._panPulled + deltaY);

        // The window has to be there in full before the keyboard uncovers what
        // is behind it. The keyboard then catches up with the finger, no jump.
        if (this._panPulled > 0 && this._fitted?.fits) {
            this._unfitWindow(() => {
                this._panBehind = this._panPulled;
            });
        }
        if (this._fitted?.onReady)
            return;

        this._panBehind = Math.max(0, this._panBehind - Math.abs(deltaY));
        this.translation_y = Math.max(0, this._panPulled - this._panBehind);
    }

    _panEnd(gesture) {
        // Closing turns the gesture off, which cancels it: the keyboard is on its
        // way out then, and pulled back up it would stay without being open
        if (!this._keyboardVisible)
            return;

        const velocityY = gesture.get_velocity().get_y();
        const speed = Math.abs(velocityY) || 0.001;
        const panHeight = this.get_transformed_extents().size.height;

        // Where the finger left it counts, the keyboard may be behind
        const pulledDown = this._panPulled > panHeight / 2 && velocityY >= 0;

        if (this._panCurY >= this._keyboardBeginY && (velocityY > 0.9 || pulledDown)) {
            const slideOut = () => {
                this.ease({
                    translation_y: panHeight,
                    duration: Math.clamp((panHeight - this.translation_y) / speed, 160, 450),
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                    onStopped: () => this.close(),
                });
            };

            if (this._fitted?.onReady)
                this._fitted.onReady = slideOut;
            else
                slideOut();
        } else {
            this.ease({
                translation_y: 0,
                duration: Math.clamp(this.translation_y / speed, 100, 250),
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                onComplete: () => this._animateShowComplete(),
            });
        }
    }

    get visible() {
        return this._keyboardVisible && super.visible;
    }

    set visible(visible) {
        super.visible = visible;
    }

    _onFocusChanged(focusTracker) {
        this._stopDictation(true);
        this._setFocusWindow(focusTracker.currentWindow);
        this._updateLevelFromHints(true);
    }

    _onFocusPopoverAdded(focusTracker, newPopover) {
        this._focusPopovers.add(newPopover);

        // Only a popup with a grab can have the keyboard's focus, and it has the
        // grab before it is shown. The actor of such a grab is mutter's own, that
        // of the shell's grabs is in the uiGroup. Popups without one belong to a
        // place in their window, as the handle of a text cursor does, and have to
        // stay there.
        const grabActor = global.stage.get_grab_actor();
        newPopover.__staysWithWindow = !grabActor || Main.uiGroup.contains(grabActor);

        if (this._keyboardVisible && !Main.overview.visible)
            this._animatePopovers(true);
    }

    _onFocusPopoverRemoved(focusTracker, popover) {
        this._focusPopovers.delete(popover);

        this._releasePopover(popover);

        if (this._keyboardVisible && !Main.overview.visible)
            this._animatePopovers(true);
    }

    _onDestroy() {
        this._popupArea?.window.set_popup_area?.(null);
        this._releaseWindow();
        this._setFullscreenShift(null, 0);
        Main.inputMethod.disconnectObject(this);
        Main.overview.disconnectObject(this);

        if (this._focusTracker) {
            this._focusTracker.disconnectObject(this);
            this._focusTracker.destroy();
            delete this._focusTracker;
        }

        this._clearShowIdle();

        this._stopDictation(true);
        this._speechClient.destroy();
        this._speechClient = null;

        this._keyboardController.setOskCompletion(false);
        this._keyboardController.destroy();

        Main.layoutManager.untrackChrome(this);
        Main.layoutManager.keyboardBox.remove_child(this);
        Main.layoutManager.keyboardBox.hide();

        if (this._languagePopup) {
            this._languagePopup.destroy();
            this._languagePopup = null;
        }

        if (this._keyboardHeightNotifyId) {
            this.disconnect(this._keyboardHeightNotifyId);
            this._keyboardHeightNotifyId = 0;
        }
    }

    _setupKeyboard() {
        Main.layoutManager.keyboardBox.add_child(this);
        Main.layoutManager.trackChrome(this);

        this._keyboardController = new KeyboardController();

        this._dictation = null;
        this._dictationFocus = null;
        this._dictationKeys = [];
        this._dictationTargetId = '';
        this._speechClient = new SpeechRecognizer.SpeechRecognizerClient();
        this._speechClient.connectObject(
            'providers-changed', () => this._syncDictationTarget(), this);

        this._currentPage = null;

        this._suggestions = new Suggestions();

        // On a phone, dictation is here instead of in the narrow bottom row
        this._dictationButton = new St.Button({
            style_class: 'dictation-button',
            icon_name: 'audio-input-microphone-symbolic',
            accessible_name: _('Dictate'),
            visible: false,
        });
        this._dictationButton.connect('clicked', () => this._toggleDictation());

        this._strip = new St.BoxLayout({style_class: 'suggestion-strip'});
        this._strip.add_child(this._suggestions);
        this._strip.add_child(this._dictationButton);
        this.add_child(this._strip);

        this._aspectContainer = new AspectContainer({
            layout_manager: new Clutter.BinLayout(),
            y_expand: true,
        });
        this.add_child(this._aspectContainer);

        this._emojiSelection = new EmojiSelection();
        this._emojiSelection.connect('toggle', this._toggleEmoji.bind(this));
        this._emojiSelection.connect('close-request', () => this.close(true));
        this._emojiSelection.connect('emoji-selected', (selection, emoji) => {
            this._keyboardController.commit(emoji).catch(console.error);
        });
        this._emojiSelection.connectObject(
            'keyval-press', (_emojiSelection, keyval) => {
                this._keyboardController.keyvalPress(keyval);
            },
            'keyval-release', (_emojiSelection, keyval) => {
                this._keyboardController.keyvalRelease(keyval);
            }, this);


        this._emojiSelection.hide();
        this._aspectContainer.add_child(this._emojiSelection);

        this._updateKeys();

        this._keyboardController.connectObject(
            'group-changed', this._onGroupChanged.bind(this),
            'panel-state', this._onKeyboardStateChanged.bind(this),
            'purpose-changed', () => this._updateKeys(),
            'content-hints-changed', this._onContentHintsChanged.bind(this),
            this);
        global.stage.connectObject('notify::key-focus',
            this._onKeyFocusChanged.bind(this), this);

        this._bottomPanelBox = new St.Bin({
            name: 'bottomPanelBox',
            reactive: true,
            pivot_point: new Graphene.Point({x: 0, y: 1}),
        });

        this._bottomPanelBox.add_style_class_name('dark-mode-enabled');

        this._bottomPanelBox.child = new St.Widget({
            name: 'bottomPanelLine',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
        });

        this.add_child(this._bottomPanelBox);
    }

    _shouldShowEmoji() {
        if ((this._contentHints & Clutter.InputContentHintFlags.NO_EMOJI) !== 0)
            return false;

        return this._purpose === Clutter.InputContentPurpose.NORMAL ||
            this._purpose === Clutter.InputContentPurpose.ALPHA ||
            this._purpose === Clutter.InputContentPurpose.PASSWORD ||
            this._purpose === Clutter.InputContentPurpose.TERMINAL;
    }

    _onContentHintsChanged(controller, contentHints) {
        this._contentHints = contentHints;
        this._syncDictationTarget();

        if (this.visible &&
            (contentHints & Clutter.InputContentHintFlags.INHIBIT_OSK) !== 0) {
            this.close();
        } else {
            const emojiVisible = this._shouldShowEmoji();
            if (emojiVisible !== this._emojiVisible)
                this._updateKeys();
            else
                this._updateLevelFromHints(false);
        }
    }

    _updateLevelFromHints(userInputHappened) {
        // If the latch is enabled, avoid level changes
        if (this._latched)
            return;

        if ((this._contentHints & Clutter.InputContentHintFlags.LOWERCASE) !== 0) {
            this._setActiveLevel('default');
            return;
        }

        if (!this._layers['shift'])
            return;

        if ((this._contentHints & Clutter.InputContentHintFlags.UPPERCASE) !== 0) {
            this._setActiveLevel('shift');
            return;
        }

        if ((this._contentHints &
             (Clutter.InputContentHintFlags.AUTO_CAPITALIZATION |
              Clutter.InputContentHintFlags.TITLECASE)) !== 0) {
            if (this._surroundingTextId)
                return;

            this._surroundingTextId =
                Main.inputMethod.connect('surrounding-text-set', () => {
                    const [text, cursor] = Main.inputMethod.getSurroundingText();
                    if (!text || cursor === 0) {
                        // First character in the buffer
                        this._setActiveLevel('shift');
                        return;
                    }

                    const beforeCursor = GLib.utf8_substring(text, 0, cursor);

                    if ((this._contentHints & Clutter.InputContentHintFlags.TITLECASE) !== 0) {
                        if (beforeCursor.charAt(beforeCursor.length - 1) === ' ')
                            this._setActiveLevel('shift');
                        else
                            this._setActiveLevel('default');
                    } else if ((this._contentHints & Clutter.InputContentHintFlags.AUTO_CAPITALIZATION) !== 0) {
                        if (beforeCursor.charAt(beforeCursor.trimEnd().length - 1) === '.')
                            this._setActiveLevel('shift');
                        else
                            this._setActiveLevel('default');
                    }

                    Main.inputMethod.disconnect(this._surroundingTextId);
                    this._surroundingTextId = 0;
                });
            Main.inputMethod.request_surrounding();
            return;
        }

        if (userInputHappened && this._currentPage === this._layers['shift'])
            this._setActiveLevel('default');
    }

    _onKeyFocusChanged() {
        const focus = global.stage.key_focus;

        // Showing an extended key popup and clicking a key from the extended keys
        // will grab focus, but ignore that
        const extendedKeysWereFocused = this._focusInExtendedKeys;
        this._focusInExtendedKeys = focus && (focus._extendedKeys || focus.extendedKey);
        if (this._focusInExtendedKeys || extendedKeysWereFocused)
            return;

        if (focus !== this._dictationFocus)
            this._stopDictation(true);

        if (!(focus instanceof Clutter.Text)) {
            this.close();
            return;
        }

        if (!this._showIdleId) {
            this._showIdleId = GLib.idle_add_once(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this.open();
                this._showIdleId = 0;
            });
            GLib.Source.set_name_by_id(this._showIdleId, '[gnome-shell] this.open');
        }
    }

    _updateLayout(groupName, purpose) {
        let keyboardModel = null;
        const layers = {};
        const layout = new Clutter.Actor({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            reactive: true,
        });

        // Default to en-us keyboard if nothing is available
        let groups = ['us'];

        // Prefer the users chosen layout
        groups.push(groupName);

        // Prefer any layout specific to the input purpose
        switch (purpose) {
        case Clutter.InputContentPurpose.DIGITS:
            groups.push('digits');
            break;
        case Clutter.InputContentPurpose.NUMBER:
            groups.push('number');
            break;
        case Clutter.InputContentPurpose.PHONE:
            groups.push('phone');
            break;
        case Clutter.InputContentPurpose.EMAIL:
            if (Main.layoutManager.size_class !== SizeClass.XSMALL)
                groups.push('email');
            break;
        case Clutter.InputContentPurpose.URL:
            if (Main.layoutManager.size_class !== SizeClass.XSMALL)
                groups.push('url');
            break;
        case Clutter.InputContentPurpose.TERMINAL:
            this._suggestionsVisible = false;
            // For terminals, we replace the whole list with their extended counterparts
            groups = groups.map(g => `${g}-extended`);
            break;
        default:
            break;
        }

        // If we're on a phone, replace the whole list with their mobile counterparts
        if (Main.layoutManager.size_class === SizeClass.XSMALL)
            groups = groups.map(g => `${g}-mobile`);

        for (const group of groups.reverse()) {
            try {
                keyboardModel = new KeyboardModel(group);
                break;
            } catch {
                // Ignore this error and fall back to next model
            }
        }

        if (!keyboardModel)
            return;

        this._emojiVisible = this._shouldShowEmoji();
        this._dictationTarget = this._findDictationTarget();
        this._dictationTargetId = this._dictationTarget
            ? `${this._dictationTarget.busName} ${this._dictationTarget.language}` : '';
        this._dictationKeys = [];
        this._syncStrip();
        this._modifiers.clear();
        this._modifierKeys.clear();

        this._keyContainerGesture = createKeyContainerGesture();
        layout.add_action(this._keyContainerGesture);

        keyboardModel.getLevels().forEach(currentLevel => {
            const levelLayout = new KeyContainer(this._keyContainerGesture);
            levelLayout.shiftKeys = [];
            levelLayout.mode = currentLevel.mode;

            this._keyContainerGesture.set_current_level(currentLevel.level);

            const rows = currentLevel.rows;
            rows.forEach(row => {
                levelLayout.appendRow();
                this._addRowKeys(row, levelLayout, true);
            });
            levelLayout.finishLayout();

            layers[currentLevel.level] = levelLayout;
            layout.add_child(levelLayout);
            levelLayout.hide();
        });
        const levels = Object.values(layers);
        KeyContainer.joinLevels(levels);

        this._aspectContainer.add_child(layout);
        // Right from the start if the keys take the place of others
        if (this._currentPage?.has_allocation())
            levels[0].fitLabels(...this._currentPage.allocation.get_size());
        this._currentLayout?.destroy();
        this._currentLayout = layout;
        this._layers = layers;
    }

    _findDictationTarget() {
        if (!this._speechClient)
            return null;

        const {purpose} = this._keyboardController;
        if (purpose === Clutter.InputContentPurpose.PASSWORD ||
            (this._contentHints &
             (Clutter.InputContentHintFlags.HIDDEN_TEXT |
              Clutter.InputContentHintFlags.SENSITIVE_DATA)) !== 0)
            return null;

        const source = InputSourceManager.getInputSourceManager().currentSource;
        if (!source)
            return null;

        const languages = SpeechRecognizer.layoutLanguages(getXkbInfo(), source.xkbId);
        return this._speechClient.findRecognizer(languages);
    }

    _syncDictationTarget() {
        const target = this._findDictationTarget();
        const id = target ? `${target.busName} ${target.language}` : '';
        if (id !== this._dictationTargetId)
            this._updateKeys();
    }

    // The suggestions and, on a phone, the button for dictation
    _syncStrip() {
        // Not for text that is no language and gets no suggestions either
        const {purpose} = this._keyboardController;
        const hasButton = !!this._dictationTarget &&
            Main.layoutManager.size_class === SizeClass.XSMALL &&
            (purpose === Clutter.InputContentPurpose.NORMAL ||
             purpose === Clutter.InputContentPurpose.ALPHA ||
             purpose === Clutter.InputContentPurpose.NAME);

        this._dictationButton.visible = hasButton;
        // Without suggestions they still take their place next to the button
        this._suggestions.visible = this._suggestionsVisible || hasButton;
        this._strip.visible = this._suggestions.visible;
    }

    // Puts the dictation key next to the emoji key, taking its width from
    // the space bar, so that no layout file has to change
    _withDictationKey(keys) {
        // See _syncStrip()
        if (Main.layoutManager.size_class === SizeClass.XSMALL)
            return keys;

        const emojiIndex = keys.findIndex(k => k.action === 'emoji');
        const spaceIndex = keys.findIndex(k => k.strings?.[0] === ' ');
        if (!this._dictationTarget || emojiIndex < 0 || spaceIndex < 0)
            return keys;

        const width = 1;
        const space = keys[spaceIndex];
        if ((space.width ?? 1) <= width)
            return keys;

        const result = [...keys];
        result[spaceIndex] = {...space, width: (space.width ?? 1) - width};
        result.splice(emojiIndex + 1, 0, {
            action: 'dictation',
            iconName: 'audio-input-microphone-symbolic',
            width,
        });
        return result;
    }

    _addRowKeys(keys, layout, emojiVisible) {
        keys = this._withDictationKey(keys);

        // Without a key of its own, the space bar takes the language menu
        const spaceHasMenu = keys.some(k => k.action === 'emoji') &&
            !keys.some(k => k.action === 'languageMenu');

        let accumulatedWidth = 0;
        for (let i = 0; i < keys.length; ++i) {
            const key = keys[i];
            const {strings} = key;
            const commitString = strings?.shift();

            if (key.action === 'emoji' && !emojiVisible) {
                accumulatedWidth = key.width ?? 1;
                continue;
            }

            if (key.action === 'languageMenu') {
                const nInputSources = Object.keys(InputSourceManager.getInputSourceManager().inputSources).length;
                if (nInputSources === 1) {
                    accumulatedWidth = key.width ?? 1;
                    continue;
                }
            }

            if (accumulatedWidth > 0) {
                // Pass accumulated width onto the next key
                key.width = (key.width ?? 1) + accumulatedWidth;
                accumulatedWidth = 0;
            }

            const isSpace = commitString === ' ';
            const isMenuSpace = spaceHasMenu && isSpace;

            const button = new Key({
                commitString,
                label: isMenuSpace ? this._getLanguageLabel() : key.label,
                iconName: key.iconName,
                keyval: key.keyval,
                hasAction: !!key.action,
                useInternalClickGesture: false,
            }, strings);

            if (commitString && commitString !== ' ') {
                button.set_pivot_point(1, 1);

                button.connect('pressed', () => {
                    button.translation_y = -34;
                });
                button.connect('released', () => {
                    button.translation_y = 0;
                });
                button.connect('cancelled', () => {
                    button.translation_y = 0;
                });
                button.connect('long-press', () => {
                    button.translation_y = 0;
                });
            }

            const cursorGesture = isSpace ? this._addCursorGesture(button) : null;

            if (isMenuSpace) {
                button.keyButton.accessible_name = commitString;
                button.keyButton.add_style_class_name('space-key');
                button.connect('long-press', () => {
                    // Not while the finger is on its way to move the cursor.
                    // Once cancelled, the gesture has no point to ask it for.
                    if (cursorGesture.state === Clutter.GestureState.POSSIBLE) {
                        const way = cursorGesture.get_centroid_abs().x -
                            cursorGesture.get_begin_centroid_abs().x;
                        if (Math.abs(way) >= CURSOR_STEP)
                            return;

                        cursorGesture.cancel();
                    }

                    this._popupLanguageMenu(button);
                    this._keyContainerGesture.cancel();
                });
            }

            if (key.action === 'dictation') {
                button.keyButton.accessible_name = _('Dictate');
                button.setLatched(!!this._dictation);
                this._dictationKeys.push(button);
            }

            if (key.action) {
                button.connect('pressed', () => {
                    if (key.action === 'levelSwitch') {
                        if (key.level === 'shift') {
                            this._levelSwitchPressTime = GLib.get_monotonic_time();
                        } else if (key.level === 'default') {
                            const timeNow = GLib.get_monotonic_time();
                            if ((timeNow - this._levelSwitchPressTime) / 1000 < 400) {
                                this._setLatched(true);
                                return;
                            }
                        }

                        this._setActiveLevel(key.level);
                    }
                });

                button.connect('released', () => {
                    if (key.action === 'hide') {
                        this.close(true);
                        this._updateLevelFromHints(true);
                    } else if (key.action === 'languageMenu') {
                        this._popupLanguageMenu(button);
                    } else if (key.action === 'emoji') {
                        this._toggleEmoji();
                    } else if (key.action === 'dictation') {
                        this._toggleDictation();
                    } else if (key.action === 'modifier') {
                        this._toggleModifier(key.keyval);
                    } else if (key.action === 'delete') {
                        const alien = this._focusWindow?.is_alien();

                        if (this._modifiers.size > 0) {
                            this._keyboardController.keyvalPress(Clutter.KEY_BackSpace, this._modifiers);
                            this._keyboardController.keyvalRelease(Clutter.KEY_BackSpace, this._modifiers);
                            this._disableAllModifiers();
                        } else {
                            this._keyboardController.toggleDelete(true, alien);
                            this._keyboardController.toggleDelete(false, alien);
                        }
                        this._updateLevelFromHints(true);
                    }
                });

                button.connect('cancelled', () => {
                    if (key.action === 'delete')
                        this._keyboardController.toggleDelete(false, this._focusWindow?.is_alien());
                });

                if (key.action === 'emoji') {
                    button.connect('long-press', () => {
                        this._popupLanguageMenu(button);
                        this._keyContainerGesture.cancel();
                    });
                }
            } else if (key.keyval) {
                button.connect('long-press', _actor => {
                    this._longPressedKeyvals.set(key.keyval, new Set(this._modifiers));
                    this._keyboardController.keyvalPress(key.keyval, this._modifiers);
                });
                button.connect('released', _actor => {
                    if (this._releaseLongPressedKeyval(key.keyval))
                        return;

                    this._keyboardController.keyvalPress(key.keyval, this._modifiers);
                    this._keyboardController.keyvalRelease(key.keyval, this._modifiers);
                    this._disableAllModifiers();
                    this._updateLevelFromHints(true);
                });
                button.connect('cancelled', _actor => {
                    this._releaseLongPressedKeyval(key.keyval);
                });
            } else {
                button.connect('commit', (_actor, str) => {
                    this._keyboardController.commit(str, this._modifiers).then(() => {
                        this._disableAllModifiers();
                        this._updateLevelFromHints(true);
                    }).catch(console.error);
                });
            }

            if (key.action === 'levelSwitch' &&
                key.iconName === 'osk-shift-symbolic')
                layout.shiftKeys.push(button);

            if (key.action === 'delete') {
                button.connect('long-press',
                    () => this._keyboardController.toggleDelete(true, this._focusWindow?.is_alien()));
            }

            if (key.action === 'modifier') {
                const modifierKeys = this._modifierKeys.get(key.keyval) ?? [];
                modifierKeys.push(button);
                this._modifierKeys.set(key.keyval, modifierKeys);
            }

            // znwj key uses keyval but should appear like a normal key
            if (key.action || (key.keyval && key.keyval !== '0x100200c'))
                button.keyButton.add_style_class_name('default-key');

            if (key.action)
                button.keyButton.add_style_class_name(`action-${key.action}`);

            if (key.smallerFontSize)
                button.keyButton.add_style_class_name('smaller-font-size');

            if (key.disabled)
                button.enabled = false;

            layout.appendKey(button, key.width, key.height, key.leftOffset, key.rightOffset);
        }
    }

    // Lets a finger that slides sideways on the space bar move the text cursor
    _addCursorGesture(spaceBar) {
        const gesture = createSpaceBarGesture(spaceBar,
            forward => this._moveCursor(forward));
        gesture.connect('end', () => {
            this._disableAllModifiers();
            this._updateLevelFromHints(true);
        });
        spaceBar.reactive = true;
        spaceBar.add_action(gesture);
        return gesture;
    }

    _moveCursor(forward) {
        const keyval = forward ? Clutter.KEY_Right : Clutter.KEY_Left;
        this._keyboardController.keyvalPress(keyval, this._modifiers);
        this._keyboardController.keyvalRelease(keyval, this._modifiers);
    }

    // Which language the keys are in, if there is more than one
    _getLanguageLabel() {
        const {inputSources, currentSource} = InputSourceManager.getInputSourceManager();
        return Object.keys(inputSources).length > 1 ? currentSource?.displayName : null;
    }

    _setLatched(latched) {
        this._latched = latched;
        this._setCurrentLevelLatched(this._currentPage, this._latched);
    }

    _setModifierEnabled(keyval, enabled) {
        if (enabled)
            this._modifiers.add(keyval);
        else
            this._modifiers.delete(keyval);

        for (const key of this._modifierKeys.get(keyval))
            key.setLatched(enabled);
    }

    _toggleModifier(keyval) {
        const isActive = this._modifiers.has(keyval);
        this._setModifierEnabled(keyval, !isActive);
    }

    _releaseLongPressedKeyval(keyval) {
        const modifiers = this._longPressedKeyvals.get(keyval);
        if (!modifiers)
            return false;

        this._keyboardController.keyvalRelease(keyval, modifiers);
        this._longPressedKeyvals.delete(keyval);
        this._disableAllModifiers();
        return true;
    }

    _disableAllModifiers() {
        for (const keyval of this._modifiers)
            this._setModifierEnabled(keyval, false);
    }

    _popupLanguageMenu(keyActor) {
        if (this._languagePopup)
            this._languagePopup.destroy();

        this._languagePopup = new LanguageSelectionPopup(keyActor);
        Main.layoutManager.keyboardBox.add_child(this._languagePopup.actor);
        this._languagePopup.open(BoxPointer.PopupAnimation.FULL);
    }

    _setDictationActive(active) {
        for (const key of this._dictationKeys)
            key.setLatched(active);

        if (active)
            this._dictationButton.add_style_pseudo_class('latched');
        else
            this._dictationButton.remove_style_pseudo_class('latched');
    }

    _setPreedit(text) {
        if (text === null) {
            Main.inputMethod.set_preedit_text(null, 0, 0, Clutter.PreeditResetMode.CLEAR);
            return;
        }

        const length = [...text].length;
        Main.inputMethod.set_preedit_text(text, length, length, Clutter.PreeditResetMode.CLEAR);
    }

    _toggleDictation() {
        if (this._dictation) {
            this._stopDictation();
            return;
        }

        const target = this._dictationTarget;
        if (!target)
            return;

        const session = new SpeechRecognizer.DictationSession({
            connection: this._speechClient.connection,
            busName: target.busName,
            language: target.language,
            setPreedit: text => this._setPreedit(text),
            commit: text => this._keyboardController.commit(text),
        });
        session.connect('ended', () => {
            if (this._dictation !== session)
                return;
            this._dictation = null;
            this._dictationFocus = null;
            this._setDictationActive(false);
        });

        this._dictation = session;
        this._dictationFocus = global.stage.key_focus;
        this._setDictationActive(true);
        session.start().catch(console.error);
    }

    // With `discard`, what the provider still has to say is dropped, as it
    // would land in a field the user is no longer in
    _stopDictation(discard = false) {
        this._dictation?.stop(discard);
    }

    _setEmojiActive(active) {
        this._emojiActive = active;
        this._emojiSelection.visible = this._emojiActive;
        this._currentLayout.visible = !this._emojiActive;
    }

    _toggleEmoji() {
        this._setEmojiActive(!this._emojiActive);
    }

    _setCurrentLevelLatched(layout, latched) {
        for (let i = 0; i < layout.shiftKeys.length; i++) {
            const key = layout.shiftKeys[i];
            key.setLatched(latched);
            key.iconName = latched
                ? 'osk-caps-lock-symbolic' : 'osk-shift-symbolic';
        }
    }

    _getGridSlots() {
        let numOfHorizSlots = 0;
        const rows = this._currentPage.get_children();
        const numOfVertSlots = rows.length;

        for (let i = 0; i < rows.length; ++i) {
            const keyboardRow = rows[i];
            const keys = keyboardRow.get_children();

            numOfHorizSlots = Math.max(numOfHorizSlots, keys.length);
        }

        return [numOfHorizSlots, numOfVertSlots];
    }

    vfunc_get_preferred_height(forWidth) {
        const [minH, natH] = super.vfunc_get_preferred_height(forWidth);

        const monitor = Main.layoutManager.keyboardMonitor;
        const maxHeight = Main.layoutManager.size_class === SizeClass.XSMALL
            ? monitor.height * 0.55 : monitor.height * 0.33;

        return [minH, natH > maxHeight ? maxHeight : natH];
    }

    _relayout() {
        let [nCols, nRows] = this._currentPage.getRatio();

        const monitor = Main.layoutManager.keyboardMonitor;
        if (monitor && Main.layoutManager.size_class === SizeClass.XSMALL) {
            // on phones, we use a fixed aspect ratio and we only look at the default
            // page for that ratio
            [nCols, nRows] = this._layers['default'].getRatio();

            if (nRows <= 4) { // most layouts
                if (monitor.width > monitor.height) {
                    nCols = 3;
                    nRows = 1;
                } else {
                    nCols = 16;
                    nRows = 9;
                }
            } else if (nRows <= 4.75) { // most layouts with terminal row
                if (monitor.width > monitor.height) {
                    nCols = 3;
                    nRows = 1;
                } else {
                    nCols = 18;
                    nRows = 12;
                }
            } else if (nRows <= 5) { // layouts with one extra row (eg. Thai)
                if (monitor.width > monitor.height) {
                    nCols = 3;
                    nRows = 1;
                } else {
                    nCols = 18;
                    nRows = 13;
                }
            } else if (monitor.width > monitor.height) { // layouts with one extra row and terminal row
                nCols = 3;
                nRows = 1;
            } else {
                nCols = 18;
                nRows = 15;
            }
        }

        // the container will try to request a size in the format we give it, but will
        // grow larger in case the min sizes don't allow for the format to fit
        this._aspectContainer.setRatio(nCols, nRows);
    }

    _updateKeys() {
        const group = this._keyboardController.getCurrentGroup();
        const {purpose} = this._keyboardController;
        this._updateLayout(group, purpose);
        this._setActiveLevel('default');
    }

    _onGroupChanged() {
        this._updateKeys();
    }

    _onKeyboardStateChanged(controller, state) {
        let enabled;
        if (state === Clutter.InputPanelState.OFF)
            enabled = false;
        else if (state === Clutter.InputPanelState.ON)
            enabled = true;
        else if (state === Clutter.InputPanelState.TOGGLE)
            enabled = this._keyboardVisible === false;
        else
            return;

        if ((this._contentHints & Clutter.InputContentHintFlags.INHIBIT_OSK) !== 0)
            enabled = false;

        if (enabled)
            this.open();
        else
            this.close();
    }

    _setActiveLevel(activeLevel) {
        const layers = this._layers;
        const currentPage = layers[activeLevel];

        if (this._currentPage === currentPage)
            return;

        if (this._currentPage != null) {
            this._setLatched(false);
            this._currentPage.disconnect(this._currentPage._destroyID);
            this._currentPage.hide();
            delete this._currentPage._destroyID;
        }

        this._currentPage = currentPage;
        this._currentPage._destroyID = this._currentPage.connect('destroy', () => {
            this._currentPage = null;
        });
        this._currentPage.show();

        this._keyContainerGesture.set_current_level(activeLevel);

        this._relayout();
    }

    open() {
        this._clearShowIdle();
        this._keyboardRequested = true;

        if (this._keyboardVisible)
            return;

        this._keyboardController.setOskCompletion(true);

        this._open();
    }

    _open() {
        if (!this._keyboardRequested)
            return;

        if (this._bottomPanelBox) {
            this._bottomPanelBox.child.visible =
                !Main.overview.visible && Main.sessionMode.hasBottomPanel;
        }

        this._animateShow();

        this._setEmojiActive(false);
        this._setActiveLevel('default');

        this._panGesture.enabled = true;
    }

    close() {
        this._closeNow();
    }

    _closeNow() {
        this._clearShowIdle();
        this._keyboardRequested = false;

        if (!this._keyboardVisible)
            return;

        this._keyboardController.setOskCompletion(false);

        this._close();
    }

    _close() {
        if (this._keyboardRequested)
            return;

        this._stopDictation();
        this._animateHide();
        this._disableAllModifiers();

        this._panGesture.enabled = false;
    }

    _animateShow() {
        global.compositor.disable_unredirect();

        // Never laid out yet: start from under the screen's edge nonetheless
        if (!this.has_allocation()) {
            this.translation_y =
                this.get_preferred_height(Main.layoutManager.keyboardMonitor.width)[1];
        }

        Main.layoutManager.keyboardBox.show();
        this._keyboardVisible = true;

        // A close that still waits for the window is off
        if (this._fitted)
            this._fitted.onReady = null;

        this._followStart();

        const duration = this._getAnimationTime();
        if (duration === 0)
            this._fitWindow(true);

        this.ease({
            translation_y: 0,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._animateShowComplete();
            },
        });

        this.emit('visibility-changed');
    }

    _animateShowComplete() {
        this._fitWindow();
        this._fitFocusWindow();
    }

    // Who opens the overview leaves the text field. The window gets its full size
    // back at once, so that its card is whole, and the keyboard goes while the card
    // gets smaller. Not with close(): the shell's extensions wrap that to wait for
    // the finger to lift, and here the finger is the one that swipes.
    _leaveForOverview() {
        // Kept when the swipe begins again before it is over
        if (this._keyboardVisible)
            this._windowBeforeOverview = this._focusWindow;
        this._closeNow();
        this._releaseWindow();
    }

    // The overview was not reached, as with a swipe that was given up: the
    // keyboard is there again if the same window is
    _returnFromOverview() {
        const window = this._windowBeforeOverview;
        this._windowBeforeOverview = null;

        if (window && window === global.display.focus_window)
            this.open();
    }

    _getAnimationTime() {
        const {enableAnimations, reducedMotion} = St.Settings.get();
        return enableAnimations && reducedMotion !== St.ReducedMotion.REDUCE
            ? KEYBOARD_ANIMATION_TIME : 0;
    }

    _animateHide() {
        this._keyboardVisible = false;

        // Hold the keyboard until the window can be seen in full behind it
        this._unfitWindow(() => {
            this.ease({
                translation_y: this.height,
                duration: this._getAnimationTime(),
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onComplete: () => {
                    this._animateHideComplete();
                },
            });
        });

        this.emit('visibility-changed');
    }

    _animateHideComplete() {
        this._releaseWindow();
        this._setFullscreenShift(null, 0);
        this._animatePopovers(false);

        Main.layoutManager.keyboardBox.hide();
        global.compositor.enable_unredirect();
    }

    gestureProgress(delta) {
        if (!this._gestureInProgress) {
            this._gestureInProgress = true;
            Main.layoutManager.keyboardBox.show();
            this._followStart();
        }
        const progress = Math.min(delta, this.height) / this.height;
        this.translation_y = this.height * (1 - progress);
    }

    gestureActivate() {
        this.open();
        this._gestureInProgress = false;
    }

    gestureCancel() {
        if (this._gestureInProgress)
            this._animateHide();
        this._gestureInProgress = false;
    }

    resetSuggestions() {
        if (this._suggestions)
            this._suggestions.clear();
    }

    setSuggestionsVisible(visible) {
        this._suggestionsVisible = visible;
        this._syncStrip();
    }

    addSuggestion(text, callback) {
        if (!this._suggestions)
            return;
        this._suggestions.add(text, callback);
        this._suggestionsVisible = true;
        this._syncStrip();
    }

    _clearShowIdle() {
        if (!this._showIdleId)
            return;
        GLib.source_remove(this._showIdleId);
        this._showIdleId = 0;
    }

    // The window, its popovers and the keyboard move as one: everything here
    // follows the keyboard's own translation, whether that is animated or under
    // a finger. A maximized window is only moved then, never resized, so that its
    // client does not have to keep up. Once the keyboard is at rest the window is
    // fitted above it, and in the frame that shows the new size the translation
    // goes: the bottom edge stays where it is and the header comes back.
    _followStart() {
        if (Main.overview.visible)
            return;

        this._animateWindow(this._focusWindow, true);
        this._syncFullscreenShift();
        this._animatePopovers(true);
        this._followKeyboard();
    }

    _followKeyboard() {
        this._syncPopupArea();

        const height = this.allocation.get_height();
        if (!(height > 0))
            return;

        const shown = Math.clamp(1 - this.translation_y / height, 0, 1);

        const fitted = this._fitted;
        if (fitted && fitted.window !== this._shiftedWindow && !fitted.window.is_fullscreen()) {
            const monitor = Main.layoutManager.keyboardMonitor;
            const top = monitor.y + monitor.height - height * shown;
            const bottom = Math.min(fitted.bottom, monitor.y + monitor.height);
            fitted.actor.translation_y = fitted.still ? 0 : Math.min(0, top - bottom);
        }

        const shift = this._shiftAdjustment.value;
        const shiftedActor = this._shiftedWindow?.get_compositor_private();
        if (shiftedActor)
            shiftedActor.translation_y = -shift * shown;

        for (const popover of this._focusPopovers) {
            const actor = popover.get_compositor_private();
            // A dialog with the focus is taken for a popover too, and moves by itself
            if (!popover.__trackedByOSK || !actor || popover === this._shiftedWindow)
                continue;

            const moved = this._getMovedParentActor(popover)?.translation_y ?? 0;
            actor.translation_y = popover.__staysWithWindow
                ? moved
                : Math.min(moved, -this._popoverShift * shown);
        }
    }

    // Have mutter place the window's popups above the keys: what their client
    // lets it flip or slide does so, as a menu, and the handle of a text cursor
    // stays at its cursor. This is about where things are once the keyboard is
    // up. A window that is moved up until then takes its popups along, so its
    // popups may reach as much further down.
    _syncPopupArea() {
        const window = this._focusWindow;
        const monitor = Main.layoutManager.keyboardMonitor;
        const height = this.allocation.get_height();

        let area = null;
        if (window && monitor && height > 0 && this.translation_y < height &&
            !Main.overview.visible && window.get_monitor() === monitor.index) {
            const keys = monitor.y + monitor.height - height;
            const workArea = window.get_work_area_current_monitor();
            const top = window.is_fullscreen() ? monitor.y : workArea.y;

            let moved = 0;
            if (window === this._shiftedWindow)
                moved = this._fullscreenShift;
            else if (window === this._fitted?.window && !this._fitted.still)
                moved = Math.max(0, Math.min(this._fitted.bottom, monitor.y + monitor.height) - keys);

            if (keys > top) {
                area = new Mtk.Rectangle({
                    x: workArea.x,
                    y: Math.ceil(top + moved),
                    width: workArea.width,
                    height: Math.floor(keys - top),
                });
            }
        }

        const old = this._popupArea;
        if (old?.window === window && (area ? old?.area?.equal(area) : !old?.area))
            return;

        // Before the call, which moves windows and so can lead here again
        this._popupArea = area ? {window, area} : null;
        if (old && old.window !== window)
            old.window.set_popup_area?.(null);
        window?.set_popup_area?.(area);
    }

    // The actor of the window a popover belongs to, if that moves with the keyboard
    _getMovedParentActor(popover) {
        let parent = popover.get_transient_for();
        while (parent && parent !== this._fitted?.window && parent !== this._shiftedWindow)
            parent = parent.get_transient_for();

        return parent?.get_compositor_private() ?? null;
    }

    // Take a window along with the keyboard, or put it back where it was. The
    // shell's extensions wrap this to leave a window out.
    _animateWindow(window, show) {
        if (!show) {
            if (this._fitted?.window === window)
                this._releaseWindow();
            if (this._floatingWindow === window) {
                this._floatingWindow = null;
                this._syncFullscreenShift();
            }
            return;
        }

        this._trackWindow(window);
        if (this._keyboardVisible && this.translation_y === 0)
            this._fitWindow(true);
    }

    _trackWindow(window) {
        if (this._fitted?.window === window)
            return;

        this._releaseWindow();

        const actor = window?.get_compositor_private();
        if (!actor || window.is_fullscreen() || window.is_alien())
            return;

        // Its size is its own, as that of a dialog: it is only moved
        if (!window.maximized_vertically) {
            this._floatingWindow = window;
            return;
        }

        const rect = window.get_frame_rect();
        window.__keyboardMoved = true;
        this._fitted = {
            window,
            actor,
            // whether the window is to be fitted, or full
            fits: false,
            // the bottom edge of what is on the screen
            bottom: rect.y + rect.height,
            // the heights asked for that the client did not draw yet
            pending: [],
            // the height it was asked for in vain
            refused: null,
            still: false,
            onReady: null,
            timeoutId: 0,
            laterId: 0,
        };

        window.connectObject(
            'position-changed', () => this._onFittedChanged(),
            'size-changed', () => this._onFittedChanged(),
            'unmanaging', () => this._releaseWindow(true),
            this);
        this.connectObject('notify::allocation', () => this._fitLater(), actor);
    }

    // Let go of the window, in full size and in its place, or as it is if it
    // goes away
    _releaseWindow(unmanaging = false) {
        this._floatingWindow = null;

        const fitted = this._fitted;
        if (!fitted)
            return;

        const {window, actor} = fitted;

        this._setPending(null);
        if (fitted.laterId)
            global.compositor.get_laters().remove(fitted.laterId);
        window.disconnectObject(this);
        this.disconnectObject(actor);
        this._fitted = null;
        delete window.__keyboardMoved;

        if (this._shiftedWindow === window && fitted.refused !== null)
            this._setFullscreenShift(null, 0);

        if (!unmanaging) {
            actor.translation_y = 0;
            if (fitted.fits)
                this._setMaximizedVertically(window, actor, true);
        }
        fitted.onReady?.();
    }

    // For a window that comes when the keyboard is there already
    _fitFocusWindow() {
        if (!this._keyboardVisible || Main.overview.visible || this._fitted ||
            this.translation_y !== 0)
            return;

        this._animateWindow(this._focusWindow, true);
        this._syncFullscreenShift();
    }

    _setMaximizedVertically(window, actor, maximized) {
        if (window.maximized_vertically === maximized)
            return;

        // Only the vertical maximize goes: the window stays maximized
        // horizontally and so tiled at both sides, and its client draws no
        // rounded corners and no shadow over the keys. And back to the flags it
        // had: maximize() would also maximize a window horizontally that was not
        if (!Main.wm.workspaceTracker.singleWindowWorkspaces)
            Main.wm.skipNextEffect(actor);
        if (maximized)
            window.set_maximize_flags(Meta.MaximizeFlags.VERTICAL);
        else
            window.set_unmaximize_flags(Meta.MaximizeFlags.VERTICAL);
    }

    // Fit the window, full width, from the top of the work area down to the keyboard's own top: not to the
    // work area less the bottom panel, which on vibeos reserves no strut and sits under the keys.
    // Mutter unmaximizes only once the client acks it, and the ack restores the window's floating rect,
    // centred in the work area, after any move: so this comes again whenever the window moves or resizes, or the
    // keyboard does (a layout with another row), while the keyboard is up.
    _fitWindow(still = false) {
        const fitted = this._fitted;
        if (!fitted || fitted.window.is_fullscreen())
            return;

        const {window, actor} = fitted;
        const area = window.get_work_area_current_monitor();
        const monitor = Main.layoutManager.keyboardMonitor;
        const top = monitor.y + monitor.height - this.allocation.get_height();
        const height = Math.floor(Math.min(area.y + area.height, top) - area.y);
        const rect = window.get_frame_rect();

        // Asked for in vain before: do not hold its picture back again. Mutter is
        // still asked below, should the window have changed.
        if (fitted.refused !== null && fitted.refused !== height) {
            fitted.refused = null;
            this._syncFullscreenShift();
        }
        const waits = fitted.refused === null;

        if (!fitted.fits) {
            fitted.fits = true;
            fitted.onReady = null;
            fitted.still = still;
            if ((waits && rect.height !== height) || fitted.pending.length > 0)
                this._setPending(height);
            this._setMaximizedVertically(window, actor, false);
        } else if (waits && rect.height !== height) {
            this._setPending(height);
        }

        if (rect.x !== area.x || rect.y !== area.y || rect.width !== area.width || rect.height !== height)
            window.move_resize_frame(false, area.x, area.y, area.width, height);
    }

    // Give the window its full size back, and call onReady once that can be seen
    _unfitWindow(onReady) {
        const fitted = this._fitted;
        if (!fitted) {
            onReady();
            return;
        }

        const {window, actor} = fitted;
        const area = window.get_work_area_current_monitor();
        const isFull = fitted.bottom >= area.y + area.height;

        if (fitted.fits) {
            fitted.fits = false;
            if (window.get_frame_rect().height !== area.height || fitted.pending.length > 0)
                this._setPending(area.height);
            this._setMaximizedVertically(window, actor, true);
        }

        if (isFull || Main.overview.visible || fitted.pending.length === 0) {
            fitted.onReady = null;
            onReady();
        } else {
            fitted.onReady = onReady;
        }
    }

    // As long as the client did not draw the size it was asked for, its last
    // picture stays on the screen: mutter may give it a floating size in between.
    _setPending(height) {
        const fitted = this._fitted;

        if (height === null) {
            if (fitted.timeoutId)
                GLib.source_remove(fitted.timeoutId);
            fitted.timeoutId = 0;
            if (fitted.pending.length > 0)
                fitted.actor.thaw();
            fitted.pending = [];
            return;
        }

        if (fitted.pending.at(-1) === height)
            return;

        if (fitted.pending.length === 0)
            fitted.actor.freeze();
        fitted.pending.push(height);

        if (fitted.timeoutId)
            GLib.source_remove(fitted.timeoutId);
        const timeout = fitted.window.get_frame_rect().height === height
            ? WINDOW_SAME_SIZE_TIMEOUT : WINDOW_RESIZE_TIMEOUT;
        fitted.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeout, () => {
            fitted.timeoutId = 0;
            this._setPending(null);
            if (fitted.fits && fitted.window.get_frame_rect().height !== height)
                fitted.refused = height;
            this._onFittedChanged();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onFittedChanged() {
        const fitted = this._fitted;
        const rect = fitted.window.get_frame_rect();

        const drawn = fitted.pending.indexOf(rect.height);
        if (drawn >= 0 && drawn === fitted.pending.length - 1)
            this._setPending(null);
        else if (drawn >= 0)
            fitted.pending.splice(0, drawn + 1);

        if (fitted.pending.length === 0) {
            fitted.bottom = rect.y + rect.height;
            fitted.still = false;

            // It is that small after all, only late
            if (fitted.fits && rect.height === fitted.refused)
                fitted.refused = null;
            // A shift begins where the window is, so take it there first
            this._followKeyboard();
            this._syncFullscreenShift();

            const {onReady} = fitted;
            fitted.onReady = null;
            onReady?.();
        }

        this._followKeyboard();
        this._fitLater();
    }

    // Not from inside the window's signals: mutter is still applying the client's
    // state there and loses a move made from them, so this waits for the frame
    _fitLater() {
        const fitted = this._fitted;
        if (!fitted?.fits)
            return;

        fitted.laterId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            fitted.laterId = 0;
            if (fitted.fits)
                this._fitWindow();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Mutter gives a fullscreen window the whole monitor, so unlike a maximized
    // one it cannot be fitted above the keyboard, and leaving fullscreen for it
    // would show in the client. Move the actor up instead, only as far as the
    // text cursor needs, and not at all if there is none: a video or a game stays
    // where it is.
    _syncFullscreenShift() {
        const window = this._focusWindow;

        // On its way out the keyboard takes the shift along
        if (this._shiftedWindow && this._shiftedWindow === window &&
            !this._keyboardVisible && !this._gestureInProgress)
            return;

        // Neither does a window fit that cannot be as small as the keyboard wants,
        // and one that is not maximized keeps its size
        const isFloating = !!window && !window.is_fullscreen() && this._floatingWindow === window;
        const tooHigh = !window?.is_fullscreen() &&
            this._fitted?.window === window && this._fitted.refused !== null;

        if ((!this._keyboardVisible && !this._gestureInProgress) || Main.overview.visible || Main.modalCount > 0 ||
            !(window?.is_fullscreen() || tooHigh || isFloating) ||
            window.get_monitor() !== Main.layoutManager.keyboardMonitor.index) {
            this._setFullscreenShift(null, 0);
            return;
        }

        if (!this._cursor || this._cursor.focus !== Main.inputMethod.currentFocus) {
            this._setFullscreenShift(window, 0);
            return;
        }

        const height = this.allocation.get_height();
        if (!(height > 0))
            return;

        const monitor = Main.layoutManager.keyboardMonitor;
        const top = monitor.y + monitor.height - height;
        const highest = tooHigh || isFloating
            ? window.get_work_area_current_monitor().y : monitor.y;
        const {y1, y2} = this._cursor;

        // Stay while the cursor can be seen, so that a cursor going up and down
        // the lines does not take the window along
        let shift = this._fullscreenShift;
        if (y2 + FULLSCREEN_CURSOR_MARGIN - shift > top)
            shift = y2 + FULLSCREEN_CURSOR_MARGIN - top;
        else if (y1 - FULLSCREEN_CURSOR_MARGIN - shift < highest)
            shift = y1 - FULLSCREEN_CURSOR_MARGIN - highest;

        // What the client reports can be a whole field: rather its end is under the
        // keys than its beginning off the screen
        shift = Math.min(shift, Math.max(0, y1 - highest));

        // No further than to the window's own bottom edge
        let furthest = height;
        if (tooHigh) {
            furthest = Math.max(0, this._fitted.bottom - top);
        } else if (isFloating) {
            const rect = window.get_frame_rect();
            furthest = Math.max(0, rect.y + rect.height - top);
        }
        this._setFullscreenShift(window, Math.clamp(Math.ceil(shift), 0, Math.ceil(furthest)));
    }

    _setFullscreenShift(window, shift) {
        if (this._shiftedWindow !== window) {
            const oldActor = this._shiftedWindow?.get_compositor_private();
            this._shiftedWindow?.disconnectObject(this._shiftAdjustment);

            this._shiftedWindow = window;
            this._shiftAdjustment.remove_transition('value');
            if (oldActor)
                oldActor.translation_y = 0;
            window?.connectObject('unmanaging',
                () => this._setFullscreenShift(null, 0), this._shiftAdjustment);

            // Go on from where the window is
            const shown = 1 - this.translation_y / this.allocation.get_height();
            const actor = window?.get_compositor_private();
            this._fullscreenShift = actor && shown > 0 ? -actor.translation_y / shown : shift;
            this._shiftAdjustment.value = this._fullscreenShift;
        }

        if (this._fullscreenShift !== shift) {
            this._shiftAdjustment.ease(shift, {
                duration: this._getAnimationTime(),
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        this._fullscreenShift = shift;
        this._followKeyboard();
    }

    _onCursorLocationChanged(rect) {
        // Mutter takes the place of the window for this, not that of its actor,
        // so it does not change with the shift
        this._cursor = {
            focus: Main.inputMethod.currentFocus,
            y1: rect.get_y(),
            y2: rect.get_y() + rect.get_height(),
        };

        this._syncFullscreenShift();
    }

    _setFocusWindow(window) {
        if (this._focusWindow === window)
            return;

        this._releaseWindow();
        this._focusWindow = window;
        this._syncPopupArea();
        this._syncFullscreenShift();
        this._fitFocusWindow();
    }

    // How far the popovers have to go up for the keyboard not to cover them
    _animatePopovers(show) {
        if (!show) {
            for (const popover of this._focusPopovers)
                this._releasePopover(popover);
            this._popoverShift = 0;
            return;
        }

        const monitor = Main.layoutManager.keyboardMonitor;
        const keyboardY1 = monitor.y + monitor.height - this.allocation.get_height();

        this._popoverShift = 0;
        for (const popover of this._focusPopovers) {
            const windowActor = popover.get_compositor_private();
            if (!popover.__trackedByOSK) {
                popover.__trackedByOSK = true;
                popover.__origTranslationY = windowActor.translation_y;
                popover.__notifyAllocationId = windowActor.connect('notify::allocation',
                    () => this._animatePopovers(true));
            }

            if (popover.__staysWithWindow || !windowActor.has_allocation())
                continue;

            const popoverOverlap = (windowActor.y + windowActor.height) - keyboardY1;
            this._popoverShift = Math.max(this._popoverShift, popoverOverlap);
        }

        this._notifyAllocationPopoverId ||= this.connect('notify::allocation',
            () => this._animatePopovers(true));

        this._followKeyboard();
    }

    _releasePopover(popover) {
        if (!popover.__trackedByOSK)
            return;

        const windowActor = popover.get_compositor_private();
        windowActor.translation_y = popover.__origTranslationY;
        windowActor.disconnect(popover.__notifyAllocationId);
        delete popover.__origTranslationY;
        delete popover.__notifyAllocationId;
        delete popover.__trackedByOSK;
    }
});

class KeyboardController extends Signals.EventEmitter {
    constructor() {
        super();

        const seat = global.stage.context.get_backend().get_default_seat();
        this._virtualDevice = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

        this._inputSourceManager = InputSourceManager.getInputSourceManager();
        this._inputSourceManager.connectObject(
            'current-source-changed', this._onSourceChanged.bind(this),
            'sources-changed', this._onSourcesModified.bind(this), this);
        this._currentSource = this._inputSourceManager.currentSource;
        this._purpose = Main.inputMethod.contentPurpose;

        Main.inputMethod.connectObject(
            'notify::content-purpose', this._onPurposeHintsChanged.bind(this),
            'notify::content-hints', this._onContentHintsChanged.bind(this),
            'input-panel-state', (o, state) => this.emit('panel-state', state), this);
    }

    get purpose() {
        return this._purpose;
    }

    destroy() {
        this._inputSourceManager.disconnectObject(this);
        Main.inputMethod.disconnectObject(this);

        // Make sure any buttons pressed by the virtual device are released
        // immediately instead of waiting for the next GC cycle
        this._virtualDevice.run_dispose();
    }

    _onSourcesModified() {
        this.emit('group-changed');
    }

    _onSourceChanged(inputSourceManager, _oldSource) {
        const source = inputSourceManager.currentSource;
        this._currentSource = source;
        this.emit('group-changed');
    }

    _onPurposeHintsChanged(method) {
        const purpose = method.content_purpose;
        this._purpose = purpose;
        this.emit('purpose-changed', purpose);
    }

    _onContentHintsChanged(method) {
        const contentHints = method.content_hints;
        this._contentHints = contentHints;
        this.emit('content-hints-changed', contentHints);
    }

    getCurrentGroup() {
        // Special case for Korean, if Hangul mode is disabled, use the 'us' keymap
        if (this._currentSource.id === 'hangul') {
            const inputSourceManager = InputSourceManager.getInputSourceManager();
            const currentSource = inputSourceManager.currentSource;
            let prop;
            for (let i = 0; (prop = currentSource.properties.get(i)) !== null; ++i) {
                if (prop.get_key() === 'InputMode' &&
                    prop.get_prop_type() === IBus.PropType.TOGGLE &&
                    prop.get_state() !== IBus.PropState.CHECKED)
                    return 'us';
            }
        }

        return this._currentSource.xkbId;
    }

    _forwardModifiers(modifiers, type) {
        for (const keyval of modifiers) {
            if (type === Clutter.EventType.KEY_PRESS)
                this.keyvalPress(keyval);
            else if (type === Clutter.EventType.KEY_RELEASE)
                this.keyvalRelease(keyval);
        }
    }

    _getKeyvalsFromString(string) {
        const keyvals = [];
        for (const unicode of string) {
            const keyval = Clutter.unicode_to_keysym(unicode.codePointAt(0));
            // If the unicode character is unknown, try to avoid keyvals at all
            if (keyval === (unicode || 0x01000000))
                return [];

            keyvals.push(keyval);
        }

        return keyvals;
    }

    async commit(str, modifiers) {
        const keyvals = this._getKeyvalsFromString(str);

        // If there is no IM focus (e.g. with X11 clients), or modifiers
        // are in use, send raw key events.
        if (!Main.inputMethod.currentFocus || modifiers?.size > 0) {
            if (modifiers)
                this._forwardModifiers(modifiers, Clutter.EventType.KEY_PRESS);

            for (const keyval of keyvals) {
                this.keyvalPress(keyval);
                this.keyvalRelease(keyval);
            }

            if (modifiers)
                this._forwardModifiers(modifiers, Clutter.EventType.KEY_RELEASE);

            return;
        }

        // If OSK completion is enabled, or there is an active source requiring
        // IBus to receive input, prefer to feed the events directly to the IM
        if (this._oskCompletionEnabled ||
            this._currentSource.type === InputSourceManager.INPUT_SOURCE_TYPE_IBUS) {
            for (const keyval of keyvals) {
                // eslint-disable-next-line no-await-in-loop
                if (!await Main.inputMethod.handleVirtualKey(keyval)) {
                    this.keyvalPress(keyval);
                    this.keyvalRelease(keyval);
                }
            }
            return;
        }

        Main.inputMethod.commit(str);
    }

    async setOskCompletion(enabled) {
        if (this._oskCompletionEnabled === enabled)
            return;

        this._oskCompletionEnabled =
            await IBusManager.getIBusManager().setCompletionEnabled(enabled);

        Main.inputMethod.update();
    }

    keyvalPress(keyval, modifiers = null) {
        if (modifiers)
            this._forwardModifiers(modifiers, Clutter.EventType.KEY_PRESS);

        this._virtualDevice.notify_keyval(Clutter.get_current_event_time() * 1000,
            keyval, Clutter.KeyState.PRESSED);
    }

    keyvalRelease(keyval, modifiers = null) {
        this._virtualDevice.notify_keyval(Clutter.get_current_event_time() * 1000,
            keyval, Clutter.KeyState.RELEASED);

        if (modifiers)
            this._forwardModifiers(modifiers, Clutter.EventType.KEY_RELEASE);
    }

    _previousWordPosition(text, cursor) {
        const upToCursor = [...text].slice(0, cursor).join('');
        const jsStringPos = Math.max(0, upToCursor.search(/\s+\S+\s*$/));
        const charPos = GLib.utf8_strlen(text.slice(0, jsStringPos), -1);
        return charPos;
    }

    toggleDelete(enabled, useTextInput) {
        if (this._deleteEnabled === enabled)
            return;

        this._deleteEnabled = enabled;
        this._timesDeleted = 0;

        /* If there is no IM focus or are in the middle of preedit, fallback to
         * keypresses */
        if (enabled && !useTextInput) {
            this.keyvalPress(Clutter.KEY_BackSpace);
            this._backspacePressed = true;
            return;
        }

        if (!enabled && this._backspacePressed) {
            this.keyvalRelease(Clutter.KEY_BackSpace);
            delete this._backspacePressed;
            return;
        }

        if (enabled) {
            const func = (text, cursor, anchor) => {
                if (cursor === 0 && anchor === 0)
                    return;

                let offset, len;
                if (cursor > anchor) {
                    offset = anchor - cursor;
                    len = -offset;
                } else if (cursor < anchor) {
                    offset = 0;
                    len = anchor - cursor;
                } else if (this._timesDeleted < BACKSPACE_WORD_DELETE_THRESHOLD) {
                    offset = -1;
                    len = 1;
                } else {
                    const wordLength = cursor - this._previousWordPosition(text, cursor);
                    offset = -wordLength;
                    len = wordLength;
                }

                this._timesDeleted++;
                Main.inputMethod.delete_surrounding(offset, len);
            };

            this._surroundingUpdateId = Main.inputMethod.connect(
                'surrounding-text-set', () => {
                    const [text, cursor, anchor] = Main.inputMethod.getSurroundingText();
                    if (this._timesDeleted === 0) {
                        func(text, cursor, anchor);
                    } else {
                        if (this._surroundingUpdateTimeoutId > 0) {
                            GLib.source_remove(this._surroundingUpdateTimeoutId);
                            this._surroundingUpdateTimeoutId = 0;
                        }
                        this._surroundingUpdateTimeoutId =
                            GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, KEY_RELEASE_TIMEOUT, () => {
                                func(text, cursor, cursor);
                                this._surroundingUpdateTimeoutId = 0;
                            });
                    }
                });

            const [text, cursor, anchor] = Main.inputMethod.getSurroundingText();
            if (text)
                func(text, cursor, anchor);
            else
                Main.inputMethod.request_surrounding();
        } else {
            if (this._surroundingUpdateId > 0) {
                Main.inputMethod.disconnect(this._surroundingUpdateId);
                this._surroundingUpdateId = 0;
            }
            if (this._surroundingUpdateTimeoutId > 0) {
                GLib.source_remove(this._surroundingUpdateTimeoutId);
                this._surroundingUpdateTimeoutId = 0;
            }
        }
    }
}
