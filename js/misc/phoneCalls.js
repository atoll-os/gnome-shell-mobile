import Gio from 'gi://Gio';

import {BusNameProcess} from './busNameProcess.js';

const CALLS_NAME = 'org.gnome.Calls';
const CALLS_PATH = '/org/gnome/Calls';
const CALL_IFACE = 'org.gnome.Calls.Call';

// Active, held, dialing, alerting, incoming, waiting; not unknown (0) and
// disconnected (7), see org.gnome.Calls.Call.xml in Calls
const ONGOING_STATES = [1, 2, 3, 4, 5, 6];

/**
 * Follows the calls of the Calls app, and which process it is.
 *
 * Everything is asked of, and only listened to from, the unique name that owns
 * org.gnome.Calls, so that no other client of the bus can report a call.
 */
export class PhoneCalls extends BusNameProcess {
    constructor(connection = Gio.DBus.session) {
        super(CALLS_NAME, connection);

        this._states = new Map();
        this._subscriptions = [];
    }

    /** Whether there is a call: ringing, dialing, active or on hold */
    get ongoing() {
        return [...this._states.values()].some(s => ONGOING_STATES.includes(s));
    }

    _setOwner(owner) {
        if (this._owner === owner)
            return;

        this._subscriptions.forEach(id => this._connection.signal_unsubscribe(id));
        this._subscriptions = [];
        this._states.clear();

        super._setOwner(owner);

        if (owner) {
            this._subscribe('org.freedesktop.DBus.ObjectManager', 'InterfacesAdded',
                (path, [objectPath, interfaces]) => {
                    if (interfaces[CALL_IFACE])
                        this._setState(objectPath, interfaces[CALL_IFACE]['State']);
                });
            this._subscribe('org.freedesktop.DBus.ObjectManager', 'InterfacesRemoved',
                (path, [objectPath, interfaces]) => {
                    if (interfaces.includes(CALL_IFACE))
                        this._setState(objectPath, null);
                });
            this._subscribe('org.freedesktop.DBus.Properties', 'PropertiesChanged',
                (path, [iface, changed]) => {
                    if (iface === CALL_IFACE && changed['State'] && this._states.has(path))
                        this._setState(path, changed['State']);
                });
            this._loadCalls(owner).catch(logError);
        }
    }

    _subscribe(iface, member, callback) {
        this._subscriptions.push(this._connection.signal_subscribe(
            this._owner, iface, member, null, null, Gio.DBusSignalFlags.NONE,
            (c, sender, path, i, m, params) => callback(path, params.deepUnpack())));
    }

    async _loadCalls(owner) {
        const objects = await this._call(owner, CALLS_PATH,
            'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects',
            null, '(a{oa{sa{sv}}})');
        if (this._owner !== owner)
            return;

        this._states.clear();
        for (const path in objects) {
            const call = objects[path][CALL_IFACE];
            if (call)
                this._states.set(path, call['State']?.deepUnpack() ?? 0);
        }
        this.emit('changed');
    }

    _setState(path, state) {
        if (state === null)
            this._states.delete(path);
        else
            this._states.set(path, state?.deepUnpack() ?? 0);
        this.emit('changed');
    }
}
