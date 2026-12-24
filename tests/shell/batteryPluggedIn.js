/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import UPower from 'gi://UPowerGlib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests the battery icon on the mock of UPower: with a charger it is
// the one of a battery that is charged, also when the charger is too weak and the
// battery goes down.

export var METRICS = {};

const {
    CHARGING, DISCHARGING, FULLY_CHARGED, PENDING_CHARGE,
} = UPower.DeviceState;

/**
 * @param {string} path - the object of UPower
 * @param {string} iface - the interface below org.freedesktop
 * @param {object} properties - the properties to set, as variants
 */
function update(path, iface, properties) {
    Gio.DBus.system.call_sync('org.freedesktop.UPower', path,
        'org.freedesktop.DBus.Mock', 'UpdateProperties',
        new GLib.Variant('(sa{sv})', [`org.freedesktop.${iface}`, properties]),
        null, Gio.DBusCallFlags.NONE, -1, null);
}

/**
 * run:
 */
export async function run() {
    await Scripting.waitLeisure();

    // The indicators are made after the panel
    const {quickSettings} = Main.panel.statusArea;
    for (let i = 0; i < 100 && !quickSettings._system; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);
    }
    const {powerToggle} = quickSettings._system._systemItem;

    const check = async (name, {onBattery, state, percentage, threshold = false}, expected) => {
        update('/org/freedesktop/UPower', 'UPower', {
            OnBattery: new GLib.Variant('b', onBattery),
        });
        update('/org/freedesktop/UPower/devices/DisplayDevice', 'UPower.Device', {
            IsPresent: new GLib.Variant('b', true),
            State: new GLib.Variant('u', state),
            Percentage: new GLib.Variant('d', percentage),
            ChargeThresholdEnabled: new GLib.Variant('b', threshold),
        });
        await Scripting.sleep(300);

        const [icon] = powerToggle.gicon.names;
        if (icon !== `battery-level-${expected}-symbolic`)
            throw new Error(`${name}: the icon is ${icon} instead of ${expected}`);
    };

    await check('No charger',
        {onBattery: true, state: DISCHARGING, percentage: 76}, '70');
    await check('A charger',
        {onBattery: false, state: CHARGING, percentage: 76}, '70-charging');
    await check('A charger that is too weak',
        {onBattery: false, state: DISCHARGING, percentage: 76}, '70-charging');
    await check('A charger that is just enough',
        {onBattery: false, state: PENDING_CHARGE, percentage: 76}, '70-charging');
    await check('Charged as far as wanted',
        {onBattery: false, state: PENDING_CHARGE, percentage: 80, threshold: true}, '80-plugged-in');
    await check('Full',
        {onBattery: false, state: FULLY_CHARGED, percentage: 100}, '100-charged');
    await check('Full, with a charger that is too weak',
        {onBattery: false, state: DISCHARGING, percentage: 100}, '100-charged');
    await check('The charger is gone',
        {onBattery: true, state: DISCHARGING, percentage: 100}, '100');
}
