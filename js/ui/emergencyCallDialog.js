import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Dialog from './dialog.js';
import * as ModalDialog from './modalDialog.js';

/**
 * The emergency numbers that Calls knows, to call one of them from the lock
 * screen. Calls dials no other number for this interface.
 */
export const EmergencyCallDialog = GObject.registerClass(
class EmergencyCallDialog extends ModalDialog.ModalDialog {
    _init() {
        super._init();

        this._content = new Dialog.MessageDialogContent({
            title: _('Emergency Call'),
        });
        this.contentLayout.add_child(this._content);

        this._numbers = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this.contentLayout.add_child(this._numbers);

        this.setButtons([{
            label: _('Cancel'),
            action: () => this.close(),
            key: Clutter.KEY_Escape,
        }]);

        this._cancellable = new Gio.Cancellable();
        this.connect('destroy', () => this._cancellable.cancel());
        this._loadNumbers().catch(e => this._showError(e));
    }

    async _loadNumbers() {
        const [contacts] =
            await this._call('GetEmergencyContacts', null, '(a(ssia{sv}))');
        for (const [number, name] of contacts) {
            const button = new St.Button({
                style_class: 'emergency-call-button',
                label: name && name !== number ? `${number} · ${name}` : number,
                x_align: Clutter.ActorAlign.CENTER,
                can_focus: true,
            });
            button.connect('clicked', () => this._dial(number));
            this._numbers.add_child(button);
        }

        if (contacts.length === 0)
            this._content.description = _('No emergency number is available');
    }

    async _dial(number) {
        this._numbers.get_children().forEach(b => (b.reactive = false));
        try {
            await this._call('CallEmergencyContact',
                new GLib.Variant('(s)', [number]), null);
            // The call window shows on top of the lock screen
            this.close();
        } catch (e) {
            this._showError(e);
            this._numbers.get_children().forEach(b => (b.reactive = true));
        }
    }

    _showError(error) {
        if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            return;

        logError(error, 'Emergency call failed');
        this._content.description = _('The call could not be made');
    }

    _call(method, params, replyType) {
        return new Promise((resolve, reject) => {
            Gio.DBus.session.call('org.gnome.Calls', '/org/gnome/Calls',
                'org.gnome.Calls.EmergencyCalls', method, params,
                replyType ? new GLib.VariantType(replyType) : null,
                Gio.DBusCallFlags.NONE, -1, this._cancellable, (c, res) => {
                    try {
                        resolve(c.call_finish(res).deepUnpack());
                    } catch (e) {
                        reject(e);
                    }
                });
        });
    }
});
