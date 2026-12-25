import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';

import * as Main from './main.js';

import {getEdgeColor, needsLightForeground} from '../misc/edgeColor.js';
import {logErrorUnlessCancelled} from '../misc/errorUtils.js';

Gio._promisify(Shell.Screenshot, 'composite_to_stream');

const FIRST_SAMPLE_DELAY = 100; // milliseconds
const MIN_SAMPLE_INTERVAL = 500; // milliseconds
const MAX_SAMPLE_INTERVAL = 4000; // milliseconds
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
 * The color is that of the lowest row of the focused window. It is read from
 * the window and not from the screen, where an animation, a splash screen that
 * fades out or a dialog of the shell can be above it.
 *
 * It is read when the window was drawn again, so a window that stands still
 * costs nothing. While a window keeps drawing, as a video does, and the color
 * stays, the time between two reads doubles up to MAX_SAMPLE_INTERVAL. An edge
 * with more than one color, as that of a picture or a map, leaves the strip in
 * the color of the system's style.
 */
export class BottomPanelColor {
    constructor(bottomPanelBox, settings) {
        this._box = bottomPanelBox;
        this._settings = settings;
        this._colors = new WeakMap();
        this._window = null;
        this._actor = null;
        this._timeoutId = 0;
        this._interval = MIN_SAMPLE_INTERVAL;
        this._lastSample = 0;
        this._nSamples = 0;

        this._settings.connect('changed::color-scheme', () => this._apply());
        this._apply();

        global.display.connect('notify::focus-window', () => this._followFocus());
        this._box.connect('notify::allocation', () => this._sampleSoon());
    }

    // Main.overview does not exist yet when the layout manager is created
    init() {
        Main.overview.connect('hidden', () => this._sampleSoon());
        this._followFocus();
    }

    _followFocus() {
        const window = global.display.focus_window;

        this._actor?.disconnectObject(this);
        this._actor = null;

        // The shell itself has the focus, the app below did not change
        if (!window)
            return;

        this._window?.disconnectObject(this);
        this._window = window;
        this._window.connectObject('unmanaged', () => (this._window = null), this);
        this._actor = window.get_compositor_private();
        this._actor?.connectObject(
            'damaged', () => this._queueSample(),
            'destroy', () => (this._actor = null), this);
        this._apply();
        this._sampleSoon();
    }

    _sampleSoon() {
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;

        this._interval = MIN_SAMPLE_INTERVAL;
        this._lastSample = 0;
        this._queueSample();
    }

    _queueSample() {
        if (this._timeoutId)
            return;

        const next = this._lastSample + this._interval - GLib.get_monotonic_time() / 1000;
        const delay = Math.max(FIRST_SAMPLE_DELAY, Math.ceil(next));
        this._timeoutId = GLib.timeout_add_once(GLib.PRIORITY_LOW, delay, () => {
            this._timeoutId = 0;
            this._sample().catch(logErrorUnlessCancelled);
        });
        GLib.Source.set_name_by_id(this._timeoutId, '[gnome-shell] BottomPanelColor._sample');
    }

    // Whether the window is on the screen and ends where the strip begins
    _canSample() {
        if (!this._window || !this._actor?.mapped || !this._box.mapped || this._box.height === 0 || Main.keyboard.visible)
            return false;

        const frame = this._window.get_frame_rect();
        return Math.abs(frame.y + frame.height - this._box.y) <= 1 &&
            frame.x <= this._box.x && frame.x + frame.width >= this._box.x + this._box.width;
    }

    async _sample() {
        if (!this._canSample())
            return;

        const window = this._window;
        const start = GLib.get_monotonic_time();
        this._lastSample = start / 1000;
        this._nSamples++;

        const color = getEdgeColor(await this._readLowestRow());
        const old = this._colors.get(window);
        const same = old && color ? getEdgeColor([old, color]) !== null : old === color;

        this._colors.set(window, color);
        if (window === this._window) {
            this._interval = same
                ? Math.min(this._interval * 2, MAX_SAMPLE_INTERVAL)
                : MIN_SAMPLE_INTERVAL;
            this._apply();
        }

        const time = GLib.get_monotonic_time() - start;
        console.debug(`BottomPanelColor: read ${this._nSamples} took ${time} µs, next after ${this._interval} ms`);
    }

    // A few pixels of the lowest row of the window, with one read from the GPU
    async _readLowestRow() {
        const {x, y, width, height} = this._window.get_frame_rect();
        const content = this._actor.paint_to_content(
            new Mtk.Rectangle({x, y: y + height - 1, width, height: 1}));
        if (!content)
            return [];

        const stream = Gio.MemoryOutputStream.new_resizable();
        const pixbuf = await Shell.Screenshot.composite_to_stream(content.get_texture(),
            0, 0, -1, 1, 1, null, 0, 0, 1, stream);
        stream.close(null);

        const pixels = pixbuf.get_pixels();
        const last = pixbuf.get_width() - 1;
        return [0.02, 0.25, 0.5, 0.75, 0.98].map(factor => {
            const i = Math.round(last * factor) * pixbuf.get_n_channels();
            return {red: pixels[i], green: pixels[i + 1], blue: pixels[i + 2]};
        });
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
