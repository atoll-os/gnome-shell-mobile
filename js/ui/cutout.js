import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import {loadInterfaceXML} from '../misc/fileUtils.js';
import {logErrorUnlessCancelled} from '../misc/errorUtils.js';

const DisplayConfigIface = loadInterfaceXML('org.gnome.Mutter.DisplayConfig');
const DisplayConfigProxy = Gio.DBusProxy.makeProxyWrapper(DisplayConfigIface);

// Where the top of the upright panel is, by the rotation of the monitor (MtkMonitorTransform without the flipped ones)
const SIDES = [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT];

const NO_INSETS = Object.freeze({top: 0, right: 0, bottom: 0, left: 0});

/**
 * Reads what a device package says about its panel, for one that gmobile has not
 * built in: display-panels/<compatible>.json in gmobile's own format, under
 * /etc/gmobile or gmobile/ in the data directories.
 *
 * @param {object} Gm - gmobile
 * @param {string[]} compatibles - of the device tree, the most exact first
 */
function readPanelFile(Gm, compatibles) {
    const dirs = ['/etc/gmobile', ...GLib.get_system_data_dirs().map(
        dir => GLib.build_filenamev([dir, 'gmobile']))];

    for (const compatible of compatibles) {
        for (const dir of dirs) {
            const path = GLib.build_filenamev(
                [dir, 'display-panels', `${compatible}.json`]);
            if (!GLib.file_test(path, GLib.FileTest.EXISTS))
                continue;

            try {
                const [, bytes] = GLib.file_get_contents(path);
                return Gm.DisplayPanel.new_from_data(new TextDecoder().decode(bytes));
            } catch (e) {
                logError(e, `Failed to read ${path}`);
            }
        }
    }
    return null;
}

/**
 * The holes at the top of the built-in panel, in its own pixels and upright.
 *
 * @returns {Promise<?{width: number, boxes: number[][]}>} null for none
 */
async function readPanel() {
    let Gm, compatibles;
    try {
        ({default: Gm} = await import('gi://Gm?version=0'));
        Gm.init();
        compatibles = Gm.device_tree_get_compatibles('/sys');
    } catch {
        // No gmobile, or no device tree: nothing is known about the panel
        return null;
    }
    if (!compatibles?.length)
        return null;

    const panel = new Gm.DeviceInfo({compatibles}).get_display_panel() ??
        readPanelFile(Gm, compatibles);
    if (!panel)
        return null;

    const cutouts = panel.get_cutouts();
    const boxes = [];
    for (let i = 0; i < (cutouts?.get_n_items() ?? 0); i++) {
        const {x, y, width, height} = cutouts.get_item(i).get_bounds();
        if (width > 0 && height > 0 && y < panel.get_y_res() / 2)
            boxes.push([x, y, width, height]);
    }
    return boxes.length > 0 ? {width: panel.get_x_res(), boxes} : null;
}

/**
 * The camera hole or notch of the built-in panel, wherever the rotation puts it
 * on the primary monitor. Without one, or with another monitor as the primary
 * one, the insets are 0.
 *
 * The idea and the way to the panel's data are from VibeOS's cutout.js.
 */
export const DisplayCutout = GObject.registerClass({
    Signals: {'changed': {}},
}, class DisplayCutout extends GObject.Object {
    constructor(layoutManager) {
        super();

        this._layoutManager = layoutManager;
        this._panel = null;
        this._transform = null;
        this._state = '';

        readPanel().then(panel => {
            if (panel)
                this.setPanel(panel);
        }).catch(logError);
    }

    /**
     * @param {?{width: number, boxes: number[][]}} panel - the width of the
     * upright panel and the holes at its top, in pixels
     */
    setPanel(panel) {
        const hadPanel = !!this._panel;
        this._panel = panel;

        if (panel && !hadPanel) {
            this._layoutManager.connectObject(
                'monitors-changed', () => this._update(), this);
        } else if (!panel) {
            this._layoutManager.disconnectObject(this);
        }
        this._update();
    }

    /**
     * The side of the primary monitor with the holes, null for none
     *
     * @type {?St.Side}
     */
    get side() {
        if (!this._panel || this._transform === null ||
            !this._layoutManager.primaryMonitor)
            return null;
        return SIDES[this._transform];
    }

    /**
     * The holes in the coordinates of the primary monitor
     *
     * @type {Mtk.Rectangle[]}
     */
    get rects() {
        const {side} = this;
        if (side === null)
            return [];

        const {width, height} = this._layoutManager.primaryMonitor;
        const upright = side === St.Side.TOP || side === St.Side.BOTTOM;
        const scale = (upright ? width : height) / this._panel.width;

        return this._panel.boxes.map(box => {
            const x1 = Math.floor(box[0] * scale);
            const y1 = Math.floor(box[1] * scale);
            const w = Math.ceil((box[0] + box[2]) * scale) - x1;
            const h = Math.ceil((box[1] + box[3]) * scale) - y1;

            switch (side) {
            case St.Side.TOP:
                return new Mtk.Rectangle({x: x1, y: y1, width: w, height: h});
            case St.Side.RIGHT:
                return new Mtk.Rectangle({x: width - y1 - h, y: x1, width: h, height: w});
            case St.Side.BOTTOM:
                return new Mtk.Rectangle({x: width - x1 - w, y: height - y1 - h, width: w, height: h});
            default:
                return new Mtk.Rectangle({x: y1, y: height - x1 - w, width: h, height: w});
            }
        });
    }

    /**
     * How far the holes reach in from the sides of the primary monitor
     *
     * @type {{top: number, right: number, bottom: number, left: number}}
     */
    get insets() {
        const {side, rects} = this;
        if (side === null)
            return NO_INSETS;

        const {width, height} = this._layoutManager.primaryMonitor;
        const insets = {...NO_INSETS};
        switch (side) {
        case St.Side.TOP:
            insets.top = Math.max(...rects.map(r => r.y + r.height));
            break;
        case St.Side.RIGHT:
            insets.right = Math.max(...rects.map(r => width - r.x));
            break;
        case St.Side.BOTTOM:
            insets.bottom = Math.max(...rects.map(r => height - r.y));
            break;
        case St.Side.LEFT:
            insets.left = Math.max(...rects.map(r => r.x + r.width));
            break;
        }
        return insets;
    }

    /**
     * What the holes leave of the top bar: its content starts and ends at
     * `left` and `right`, and between `gap[0]` and `gap[1]` there is a hole in
     * the middle.
     *
     * @param {number} width - of the top bar
     * @returns {{left: number, right: number, gap: ?number[]}}
     */
    getTopBarRoom(width) {
        const {left, right} = this.insets;
        const room = {left, right: width - right, gap: null};
        if (this.side !== St.Side.TOP)
            return room;

        for (const {x, width: w} of this.rects) {
            const center = x + w / 2;
            if (center < width / 4)
                room.left = Math.max(room.left, x + w);
            else if (center > width * 3 / 4)
                room.right = Math.min(room.right, x);
            else
                room.gap = [Math.min(room.gap?.[0] ?? x, x), Math.max(room.gap?.[1] ?? 0, x + w)];
        }
        return room;
    }

    _update() {
        const monitor = this._layoutManager.primaryMonitor;
        if (!this._panel || !monitor) {
            this._setTransform(null);
            return;
        }

        // Right away from the shape of the monitor and the sensor, so nothing
        // is laid out for the old side first
        if (this._layoutManager.monitors.length === 1) {
            if (monitor.height >= monitor.width) {
                this._setTransform(this._transform === 2 ? 2 : 0);
            } else {
                const orientation = global.backend.get_orientation_manager().get_orientation();
                if (orientation === Meta.Orientation.LEFT_UP)
                    this._setTransform(1);
                else if (orientation === Meta.Orientation.RIGHT_UP)
                    this._setTransform(3);
                else
                    this._setTransform(this._transform === 3 ? 3 : 1);
            }
        }
        this._queryTransform().then(
            transform => this._panel && this._setTransform(transform)).catch(logErrorUnlessCancelled);
    }

    /**
     * Asks mutter for the rotation of the primary monitor
     *
     * @returns {Promise<?number>} null if it is not the built-in one
     */
    async _queryTransform() {
        this._cancellable?.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();

        this._proxy ??= await DisplayConfigProxy.newAsync(Gio.DBus.session,
            'org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
            null, Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES);
        const [, monitors, logicalMonitors] =
            await this._proxy.GetCurrentStateAsync(cancellable);

        const builtin = monitors
            .filter(([, , props]) => props['is-builtin']?.deepUnpack())
            .map(([[connector]]) => connector);
        const primary = logicalMonitors.find(([, , , , isPrimary]) => isPrimary);
        if (!primary?.[5].some(([connector]) => builtin.includes(connector)))
            return null;
        return primary[3] & 3;
    }

    _setTransform(transform) {
        this._transform = transform;

        // The size of the monitor and its scale count as well
        const state = JSON.stringify([this.side, this.rects.map(
            ({x, y, width, height}) => [x, y, width, height]), this.insets]);
        if (state === this._state)
            return;
        this._state = state;
        this.emit('changed');
    }
});

const CutoutConstraint = GObject.registerClass({
    Implements: [Meta.ExternalConstraint],
}, class CutoutConstraint extends GObject.Object {
    constructor(getRect) {
        super();
        this._getRect = getRect;
    }

    vfunc_constrain(window, info) {
        const rect = this._getRect(window);
        if (!rect)
            return false;
        info.set_rect(rect);
        return true;
    }
});

/**
 * A black bar over the side with the holes, where the top bar is not over them:
 * at the side of a turned phone, and in the place of the top bar while an app is
 * fullscreen. Windows stay off it, also the fullscreen ones.
 */
export const CutoutBar = GObject.registerClass(
class CutoutBar extends St.Widget {
    constructor(cutout, layoutManager) {
        super({
            name: 'cutoutBar',
            style: 'background-color: black;',
            reactive: true,
            visible: false,
            width: 0,
            height: 0,
        });

        this._cutout = cutout;
        this._layoutManager = layoutManager;
        this._constraint = new CutoutConstraint(w => this._getFullscreenRect(w));
        this._watching = false;

        cutout.connectObject('changed', () => this.sync(), this);
    }

    _watchWindows() {
        if (this._watching)
            return;
        this._watching = true;

        const watch = window => window.add_external_constraint(this._constraint);
        global.display.list_all_windows().forEach(watch);
        global.display.connectObject('window-created', (_d, w) => watch(w), this);
    }

    _getFullscreenRect(window) {
        const {primaryMonitor, primaryIndex} = this._layoutManager;
        if (this._cutout.side === null || !primaryMonitor ||
            !window.is_fullscreen() || window.get_monitor() !== primaryIndex)
            return null;

        const {x, y, width, height} = primaryMonitor;
        const {top, right, bottom, left} = this._cutout.insets;
        return new Mtk.Rectangle({
            x: x + left,
            y: y + top,
            width: width - left - right,
            height: height - top - bottom,
        });
    }

    sync() {
        const {primaryMonitor: monitor} = this._layoutManager;
        const {side} = this._cutout;
        const {top, right, bottom, left} = this._cutout.insets;

        if (side !== null)
            this._watchWindows();

        // The struts of a hidden actor count too, so it has no size either
        const visible = side !== null && !!monitor &&
            (side !== St.Side.TOP || monitor.inFullscreen);
        this.visible = visible;
        this.set_position(
            (monitor?.x ?? 0) + (visible && right ? monitor.width - right : 0),
            (monitor?.y ?? 0) + (visible && bottom ? monitor.height - bottom : 0));
        this.set_size(
            visible ? left + right || monitor.width : 0,
            visible ? top + bottom || monitor.height : 0);

        this._refitWindows();
    }

    // Mutter fits fullscreen windows to a turned monitor before the holes are
    // known to be on another side
    _refitWindows() {
        if (!this._watching)
            return;

        const {primaryMonitor, primaryIndex} = this._layoutManager;
        if (!primaryMonitor)
            return;

        for (const window of global.display.list_all_windows()) {
            if (!window.is_fullscreen() || window.get_monitor() !== primaryIndex)
                continue;

            const {x, y, width, height} = this._getFullscreenRect(window) ?? primaryMonitor;
            if (!window.get_frame_rect().equal(new Mtk.Rectangle({x, y, width, height})))
                window.move_resize_frame(false, x, y, width, height);
        }
    }
});
