/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests the flashlight toggle on gnome-settings-daemon's
// org.gnome.SettingsDaemon.Power.Torch, served here by a fake that behaves
// like gsd-power: it announces the changes it makes, and reading the
// brightness reads the LED again, which other programs can switch too.

export var METRICS = {};

const TorchInterface = `<node>
  <interface name='org.gnome.SettingsDaemon.Power.Torch'>
    <property name='Brightness' type='i' access='readwrite'/>
    <property name='Steps' type='i' access='read'/>
    <method name='Toggle'>
      <arg type='i' name='new_percentage' direction='out'/>
    </method>
  </interface>
</node>`;

class FakeTorch {
    constructor() {
        this.led = 0;
        this._announced = 0;
        this._saved = 100;
        this._steps = 22;
        this.calls = [];
        this.impl = Gio.DBusExportedObject.wrapJSObject(TorchInterface, this);
    }

    get Brightness() {
        this.calls.push('Get');
        this.announce();
        return this.led;
    }

    set Brightness(value) {
        this.calls.push(`Set ${value}`);
        this.led = value;
        if (value > 0)
            this._saved = value;
        this.announce();
    }

    get Steps() {
        return this._steps;
    }

    Toggle() {
        this.calls.push('Toggle');
        this.led = this.led > 0 ? 0 : this._saved;
        this.announce();
        return this.led;
    }

    announce() {
        if (this.led === this._announced)
            return;
        this._announced = this.led;
        this.impl.emit_property_changed('Brightness', new GLib.Variant('i', this.led));
    }

    setSteps(steps) {
        this._steps = steps;
        this.impl.emit_property_changed('Steps', new GLib.Variant('i', steps));
    }
}

async function waitFor(condition, what) {
    for (let waited = 0; !condition(); waited += 100) {
        if (waited >= 3000)
            throw new Error(`Timed out waiting for ${what}`);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);
    }
}

/**
 * run:
 */
export async function run() {
    await Scripting.waitLeisure();

    const quickSettings = Main.panel.statusArea.quickSettings;
    const [toggle] = quickSettings._flashlight.quickSettingsItems;
    console.assert(!toggle.visible,
        'Expected no flashlight toggle without gnome-settings-daemon');

    const torch = new FakeTorch();
    torch.impl.export(Gio.DBus.session, '/org/gnome/SettingsDaemon/Power');
    Gio.bus_own_name_on_connection(Gio.DBus.session,
        'org.gnome.SettingsDaemon.Power', Gio.BusNameOwnerFlags.NONE, null, null);

    await waitFor(() => toggle.visible, 'the flashlight toggle');
    console.assert(!toggle.checked && toggle.menuEnabled,
        'Expected the toggle of an unlit flashlight, with a brightness menu');

    // Clicking turns it on, at the brightness gnome-settings-daemon picks
    toggle.emit('clicked', 1);
    await waitFor(() => toggle.checked, 'the flashlight to turn on');
    console.assert(torch.calls.includes('Toggle'),
        `Expected the click to call Toggle, got ${torch.calls}`);
    console.assert(toggle._sliderItem.value === 100,
        `Expected the slider at 100, got ${toggle._sliderItem.value}`);

    toggle._sliderItem.value = 30;
    await waitFor(() => torch.led === 30, 'the slider to set the brightness');

    // Turned off by another program, which gnome-settings-daemon announces
    // only once asked
    torch.led = 0;
    quickSettings.menu.open();
    await waitFor(() => !toggle.checked, 'the toggle to follow the LED');
    quickSettings.menu.close();

    // An LED that is only on or off needs no menu
    torch.setSteps(2);
    await waitFor(() => !toggle.menuEnabled, 'the brightness menu to go away');

    torch.led = -1;
    torch.announce();
    await waitFor(() => !toggle.visible, 'the toggle to go away with the flashlight');

    torch.impl.unexport();
    await Scripting.waitLeisure();
}
