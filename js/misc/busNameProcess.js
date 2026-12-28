import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Signals from './signals.js';

// Which file a path leads to: its device and inode
function fileId(path) {
    try {
        return Gio.File.new_for_path(path)
            .query_info('id::file', Gio.FileQueryInfoFlags.NONE, null)
            .get_attribute_string('id::file');
    } catch {
        return null;
    }
}

/**
 * Follows which process owns a well-known name on the session bus.
 *
 * Emits 'changed' when it is another one, or known at last.
 */
export class BusNameProcess extends Signals.EventEmitter {
    constructor(name, connection = Gio.DBus.session, program = null) {
        super();

        this._connection = connection;
        this._owner = null;
        this._pid = 0;
        this._program = program;
        this._runsProgram = false;

        this._watchId = connection.watch_name(name,
            Gio.BusNameWatcherFlags.NONE,
            (c, n, owner) => this._setOwner(owner),
            () => this._setOwner(null));
    }

    /** The unique name of the connection that owns the name, or null */
    get owner() {
        return this._owner;
    }

    /** The process, 0 as long as it is not known */
    get pid() {
        return this._pid;
    }

    /**
     * Whether the process ran the given program when it was found
     *
     * This compares the files. The path that /proc tells is not enough: in a
     * mount namespace of its own a process can have any file at that path.
     */
    get runsProgram() {
        return this._runsProgram;
    }

    _setOwner(owner) {
        if (this._owner === owner)
            return;

        this._owner = owner;
        this._pid = 0;
        this._runsProgram = false;

        if (owner)
            this._loadPid(owner).catch(logError);

        this.emit('changed');
    }

    async _loadPid(owner) {
        const pid = await this._call('org.freedesktop.DBus',
            '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'GetConnectionUnixProcessID', new GLib.Variant('(s)', [owner]), '(u)');
        if (this._owner !== owner)
            return;

        this._pid = pid;
        if (this._program) {
            const id = fileId(this._program);
            this._runsProgram = id !== null && id === fileId(`/proc/${pid}/exe`);
        }
        this.emit('changed');
    }

    _call(name, path, iface, method, params, replyType) {
        return new Promise((resolve, reject) => {
            this._connection.call(name, path, iface, method, params,
                new GLib.VariantType(replyType),
                Gio.DBusCallFlags.NO_AUTO_START, -1, null, (c, res) => {
                    try {
                        resolve(c.call_finish(res).deepUnpack()[0]);
                    } catch (e) {
                        reject(e);
                    }
                });
        });
    }

    destroy() {
        this._connection.unwatch_name(this._watchId);
        this._setOwner(null);
    }
}
