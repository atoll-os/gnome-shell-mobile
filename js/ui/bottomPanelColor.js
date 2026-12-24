import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from './main.js';

import {getEdgeColor, needsLightForeground} from '../misc/edgeColor.js';
import {logErrorUnlessCancelled} from '../misc/errorUtils.js';

Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

const FIRST_SAMPLE_DELAY = 100; // milliseconds
const SAMPLE_INTERVAL = 500; // milliseconds
const TRANSITION_TIME = 150; // milliseconds

/**
 * Colors a strip and the line in it.
 *
 * @param {St.Widget} box - the strip
 * @param {?{red: number, green: number, blue: number}} color - null for that of the system's style
 * @param {Gio.Settings} settings - org.gnome.desktop.interface
 */
export function setBottomPanelColor(box, color, settings) {
    const light = color
        ? needsLightForeground(color)
        : settings.get_string('color-scheme') === 'prefer-dark';

    if (light)
        box.add_style_class_name('dark-mode-enabled');
    else
        box.remove_style_class_name('dark-mode-enabled');

    box.style = color
        ? `background-color: rgb(${color.red}, ${color.green}, ${color.blue}); transition-duration: ${TRANSITION_TIME}ms;`
        : null;
}

/**
 * Gives the strip with the home bar the color of the app above it. A dark app
 * in the light style would otherwise end in a white strip, and the other way
 * round.
 *
 * The color is that of the lowest pixels of the focused window. They are read
 * when the window changed, at most every SAMPLE_INTERVAL, so a window that
 * stands still costs nothing. An edge with more than one color, as that of a
 * picture or a map, leaves the strip in the color of the system's style.
 */
export class BottomPanelColor {
    constructor(bottomPanelBox, settings) {
        this._box = bottomPanelBox;
        this._settings = settings;
        this._screenshot = new Shell.Screenshot();
        this._colors = new WeakMap();
        this._window = null;
        this._actor = null;
        this._timeoutId = 0;

        this._settings.connect('changed::color-scheme', () => this._apply());
        this._apply();

        global.display.connect('notify::focus-window', () => this._followFocus());
        this._box.connect('notify::allocation', () => this._queueSample(FIRST_SAMPLE_DELAY));
    }

    // Main.overview does not exist yet when the layout manager is created
    init() {
        Main.overview.connect('hidden', () => this._queueSample(FIRST_SAMPLE_DELAY));
        this._followFocus();
    }

    _followFocus() {
        const window = global.display.focus_window;

        this._actor?.disconnectObject(this);
        this._actor = null;

        // The shell itself has the focus, the app below did not change
        if (!window)
            return;

        this._window = window;
        this._actor = window.get_compositor_private();
        this._actor?.connectObject(
            'damaged', () => this._queueSample(SAMPLE_INTERVAL),
            'destroy', () => (this._actor = null), this);
        this._apply();
        this._queueSample(FIRST_SAMPLE_DELAY);
    }

    _queueSample(delay) {
        if (this._timeoutId)
            return;

        this._timeoutId = GLib.timeout_add_once(GLib.PRIORITY_LOW, delay, () => {
            this._timeoutId = 0;
            this._sample().catch(logErrorUnlessCancelled);
        });
        GLib.Source.set_name_by_id(this._timeoutId, '[gnome-shell] BottomPanelColor._sample');
    }

    // Whether the pixels above the strip are those of the focused window
    _canSample() {
        if (!this._actor?.mapped || !this._box.mapped || this._box.opacity === 0 || this._box.height === 0)
            return false;

        if (Main.overview.visible || Main.modalCount > 0 || Main.keyboard.visible)
            return false;

        const frame = this._window.get_frame_rect();
        return Math.abs(frame.y + frame.height - this._box.y) <= 1 &&
            frame.x <= this._box.x && frame.x + frame.width >= this._box.x + this._box.width;
    }

    async _sample() {
        if (!this._canSample())
            return;

        const window = this._window;
        const y = this._box.y - 1;
        const {x, width} = this._box;
        const pixels = await Promise.all([0.02, 0.25, 0.5, 0.75, 0.98].map(async factor => {
            const [color] = await this._screenshot.pick_color(Math.round(x + width * factor), y);
            return color;
        }));

        this._colors.set(window, getEdgeColor(pixels));
        this._apply();
    }

    _apply() {
        setBottomPanelColor(this._box, this.getWindowColor(this._window), this._settings);
    }

    /**
     * @param {?Meta.Window} window - a window
     * @returns {?{red: number, green: number, blue: number}} the color of its
     *   lower edge when it last had the focus, null if there is none
     */
    getWindowColor(window) {
        return this._colors.get(window) ?? null;
    }
}
