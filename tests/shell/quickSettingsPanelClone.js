/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */
import MetaTest from 'gi://MetaTest';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the top bar row of the quick settings sheet on a
// phone shows the top bar's boxes where and as large as the top bar has them,
// in portrait and landscape, also when the status icons don't fit the top bar:
// the row's clones paint their sources scaled to their own size.

export var METRICS = {};

let monitor = null;

/** @returns {void} */
export function init() {
    monitor = MetaTest.TestMonitor.new(global.context, 360, 720, 60.0);
}

/**
 * @param {number} width - the width of the new monitor
 * @param {number} height - the height of the new monitor
 */
async function replaceMonitor(width, height) {
    const manager = global.backend.get_monitor_manager();
    await new Promise(resolve => {
        const id = manager.connect('monitors-changed', () => {
            manager.disconnect(id);
            resolve();
        });
        monitor.destroy();
        monitor = MetaTest.TestMonitor.new(global.context, width, height, 60.0);
    });
    await Scripting.waitLeisure();
}

/**
 * @param {Clutter.Actor} actor - an actor
 * @returns {number[]} its position and size on the stage
 */
function geometry(actor) {
    return [...actor.get_transformed_position(), ...actor.get_transformed_size()];
}

/**
 * @returns {Promise} resolved once the stage painted a frame
 */
function waitForFrame() {
    return new Promise(resolve => {
        const id = global.stage.connect('after-paint', () => {
            global.stage.disconnect(id);
            resolve();
        });
        global.stage.queue_redraw();
    });
}

/**
 * @param {string} label - what is checked
 */
async function checkClones(label) {
    const {menu} = Main.panel.statusArea.quickSettings;
    menu.open({animate: false});
    await Scripting.waitLeisure();
    // When the top bar is laid out in the same frame, the clones follow it
    // in the next one; leisure does not wait for frames
    await waitForFrame();
    await waitForFrame();

    const clones = menu._panelBox.get_children();
    console.assert(clones.length === 2,
        `${label}: Expected clones of the top bar's two boxes, got ${clones.length}`);

    for (const clone of clones) {
        const [cloneX, , cloneWidth, cloneHeight] = geometry(clone);
        const [sourceX, , sourceWidth, sourceHeight] = geometry(clone.source);
        console.assert(
            Math.abs(cloneX - sourceX) < 0.5 &&
            Math.abs(cloneWidth - sourceWidth) < 0.5 &&
            Math.abs(cloneHeight - sourceHeight) < 0.5,
            `${label}: Expected a clone at x ${sourceX}, ${sourceWidth}x${sourceHeight} ` +
            `like its source, got x ${cloneX}, ${cloneWidth}x${cloneHeight}`);
    }

    menu.close({animate: false});
    await Scripting.waitLeisure();
}

/**
 * run:
 */
export async function run() {
    // A phone: with the handset chassis, a small monitor is extra small
    const {layoutManager} = Main;
    layoutManager._chassisType = 'handset';
    layoutManager._updateSizeClass();
    await Scripting.waitLeisure();

    await checkClones('portrait');

    // More status icons than the top bar has room for in portrait, as on a
    // phone with battery, Wi-Fi, mobile data, volume and Bluetooth icons
    const indicators = Main.panel.statusArea.quickSettings._indicators;
    const icons = [
        'battery-level-80-symbolic',
        'network-wireless-signal-good-symbolic',
        'network-cellular-signal-good-symbolic',
        'audio-volume-medium-symbolic',
        'bluetooth-active-symbolic',
    ].map(iconName => {
        const icon = new St.Icon({iconName, style_class: 'system-status-icon'});
        indicators.add_child(icon);
        return icon;
    });
    await Scripting.waitLeisure();
    await checkClones('portrait, crowded top bar');

    await replaceMonitor(720, 360);
    await checkClones('landscape, crowded top bar');

    icons.forEach(icon => icon.destroy());
    monitor.destroy();
    monitor = null;
    await Scripting.waitLeisure();
}
