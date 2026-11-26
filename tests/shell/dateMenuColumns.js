/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */
import Clutter from 'gi://Clutter';
import MetaTest from 'gi://MetaTest';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the date menu fits a phone's screen: in portrait, the
// notifications show below the calendar, in one column as wide as the
// calendar; in landscape, next to it. Long notifications must not make the
// menu wider than the screen.

export var METRICS = {};

let monitor = null;

/** @returns {void} */
export function init() {
    // The narrowest phone: 408 logical pixels wide in portrait
    monitor = MetaTest.TestMonitor.new(global.context, 408, 900, 60.0);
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
 * @param {string} label - what is checked
 * @param {boolean} oneColumn - whether the notifications show below the calendar
 */
async function checkDateMenu(label, oneColumn) {
    const {dateMenu} = Main.panel.statusArea;
    dateMenu.menu.open(false);
    await Scripting.waitLeisure();

    const {primaryMonitor} = Main.layoutManager;
    const [menuX, , menuWidth] = geometry(dateMenu.menu.actor);
    console.assert(
        menuX >= primaryMonitor.x &&
        menuX + menuWidth <= primaryMonitor.x + primaryMonitor.width,
        `${label}: Expected the date menu within the screen, ` +
        `got x ${menuX}, width ${menuWidth} on a ${primaryMonitor.width} wide screen`);

    const [listX, listY, listWidth] = geometry(dateMenu._messageList);
    const [columnX, columnY, columnWidth, columnHeight] =
        geometry(dateMenu._calendarColumn);
    if (oneColumn) {
        console.assert(
            dateMenu._calendarArea.orientation === Clutter.Orientation.VERTICAL &&
            listY >= columnY + columnHeight &&
            Math.abs(listX - columnX) < 0.5 &&
            Math.abs(listWidth - columnWidth) < 0.5,
            `${label}: Expected the notifications below the calendar, as wide, ` +
            `got them at ${listX},${listY}, ${listWidth} wide, the calendar at ` +
            `${columnX},${columnY}, ${columnWidth}x${columnHeight}`);
    } else {
        console.assert(
            dateMenu._calendarArea.orientation === Clutter.Orientation.HORIZONTAL &&
            listX + listWidth <= columnX,
            `${label}: Expected the notifications next to the calendar, ` +
            `got them at x ${listX}, ${listWidth} wide, the calendar at x ${columnX}`);
    }

    dateMenu.menu.close(false);
    await Scripting.waitLeisure();
}

/**
 * run:
 */
export async function run() {
    // Long notifications, wider than a phone
    const source = new MessageTray.Source({
        title: 'Chat',
        iconName: 'dialog-information-symbolic',
    });
    Main.messageTray.add(source);
    for (const body of [
        'See you at eight in front of the cinema, and bring the tickets',
        'Are you there?',
    ])
        source.addNotification(new MessageTray.Notification({source, title: 'Alice', body}));
    await Scripting.waitLeisure();

    // A phone: with the handset chassis, a small monitor is extra small
    const {layoutManager} = Main;
    layoutManager._chassisType = 'handset';
    layoutManager._updateSizeClass();
    await Scripting.waitLeisure();

    await checkDateMenu('phone, portrait', true);

    await replaceMonitor(900, 408);
    await checkDateMenu('phone, landscape', false);

    source.destroy();
    monitor.destroy();
    monitor = null;
    await Scripting.waitLeisure();
}
