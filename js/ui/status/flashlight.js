import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import * as PopupMenu from '../popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from '../quickSettings.js';
import {Slider} from '../slider.js';

import {loadInterfaceXML} from '../../misc/fileUtils.js';

const BUS_NAME = 'org.gnome.SettingsDaemon.Power';
const OBJECT_PATH = '/org/gnome/SettingsDaemon/Power';
const TORCH_INTERFACE = 'org.gnome.SettingsDaemon.Power.Torch';

const TorchInterface = loadInterfaceXML(TORCH_INTERFACE);
const TorchProxy = Gio.DBusProxy.makeProxyWrapper(TorchInterface);

const SliderItem = GObject.registerClass({
    Properties: {
        'value': GObject.ParamSpec.int(
            'value', null, null,
            GObject.ParamFlags.READWRITE,
            0, 100, 0),
    },
}, class SliderItem extends PopupMenu.PopupBaseMenuItem {
    constructor() {
        super({
            activate: false,
        });

        this._slider = new Slider(0);

        this._sliderChangedId = this._slider.connect('notify::value',
            () => this.notify('value'));
        this._slider.accessible_name = _('Flashlight Brightness');

        this.add_child(this._slider);
    }

    get value() {
        return Math.round(this._slider.value * 100);
    }

    set value(value) {
        if (this.value === value)
            return;

        this._slider.block_signal_handler(this._sliderChangedId);
        this._slider.value = value / 100;
        this._slider.unblock_signal_handler(this._sliderChangedId);

        this.notify('value');
    }

    vfunc_navigate_focus(from, direction) {
        return this._slider.navigate_focus(from, direction, false);
    }
});

const FlashlightToggle = GObject.registerClass(
class FlashlightToggle extends QuickMenuToggle {
    constructor() {
        super({
            title: _('Flashlight'),
            iconName: 'flashlight-symbolic',
            menuButtonAccessibleName: _('Open flashlight brightness menu'),
        });

        this._proxy = new TorchProxy(Gio.DBus.session, BUS_NAME, OBJECT_PATH,
            (proxy, error) => {
                if (error)
                    console.error(error.message);
                else
                    this._proxy.connectObject('g-properties-changed', () => this._sync(), this);
                this._sync();
            });

        // gnome-settings-daemon turns it on at the brightness it had last
        this.connect('clicked', () => {
            this._proxy.ToggleAsync().catch(logError);
        });

        this._sliderItem = new SliderItem();
        this.menu.box.add_child(this._sliderItem);
        const sliderAccessible = this._sliderItem._slider.get_accessible();
        sliderAccessible.set_parent(this.menu.box.get_accessible());
        this._sliderItem.set_accessible(sliderAccessible);

        this._sliderItemChangedId = this._sliderItem.connect('notify::value', () => {
            this._proxy.Brightness = this._sliderItem.value;
        });

        // Other programs can switch the LED as well, which
        // gnome-settings-daemon only notices when asked: ask again whenever
        // the toggle is shown
        this.connect('notify::mapped', () => {
            if (this.mapped)
                this._refresh().catch(logError);
        });
    }

    async _refresh() {
        // A changed brightness comes back as PropertiesChanged
        await Gio.DBus.session.call(BUS_NAME, OBJECT_PATH,
            'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [TORCH_INTERFACE, 'Brightness']),
            null, Gio.DBusCallFlags.NONE, -1, null);
    }

    _sync() {
        const brightness = this._proxy.Brightness;
        const visible = Number.isInteger(brightness) && brightness >= 0;
        this.visible = visible;
        if (!visible)
            return;

        this.checked = brightness > 0;
        // An LED that is only on or off needs no menu
        this.menuEnabled = this._proxy.Steps > 2;

        this._sliderItem.block_signal_handler(this._sliderItemChangedId);
        this._sliderItem.value = brightness;
        this._sliderItem.unblock_signal_handler(this._sliderItemChangedId);
    }
});

export const Indicator = GObject.registerClass(
class Indicator extends SystemIndicator {
    constructor() {
        super();

        this.quickSettingsItems.push(new FlashlightToggle());
    }
});
