import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Signals from './signals.js';

// The client side of org.atollos.Speech.Recognizer. A provider is a session bus
// service whose well-known name ends in "Speech.Recognizer"; one method call,
// Recognize(), is one recognition. Audio goes to the provider and results come
// back over file descriptors that the caller passes, so nothing that is said
// is broadcast on the bus.

Gio._promisify(Gio.DBusConnection.prototype, 'call');
Gio._promisify(Gio.DBusConnection.prototype, 'call_with_unix_fd_list');
Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async');

const RECOGNIZER_SUFFIX = 'Speech.Recognizer';
const RECOGNIZER_IFACE = 'org.atollos.Speech.Recognizer';
const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';

const SIGTERM = 15;

// How long a provider may take to close the result pipe after the audio ended
const STOP_TIMEOUT_SECONDS = 5;

// How long a provider's model directories must be quiet after a change, so
// that an installation has finished when the models are read
const MODEL_SETTLE_MS = 10000;
// How far below a model directory a change is seen: model/subdirectory
const MODEL_WATCH_DEPTH = 2;

const RECORD_COMMAND = [
    'pw-record', '--raw', '--rate', '16000', '--channels', '1', '--format', 's16', '-',
];

// ISO 639-3 codes, which is what XkbInfo reports, to the BCP 47 primary subtag
const ISO_639_3_TO_BCP47 = {
    ara: 'ar', ben: 'bn', bul: 'bg', cat: 'ca', ces: 'cs', dan: 'da', deu: 'de',
    ell: 'el', eng: 'en', est: 'et', eus: 'eu', fas: 'fa', fin: 'fi', fra: 'fr',
    gle: 'ga', glg: 'gl', heb: 'he', hin: 'hi', hrv: 'hr', hun: 'hu', ind: 'id',
    isl: 'is', ita: 'it', jpn: 'ja', kor: 'ko', lav: 'lv', lit: 'lt', msa: 'ms',
    nld: 'nl', nno: 'nn', nob: 'nb', nor: 'no', pol: 'pl', por: 'pt', ron: 'ro',
    rus: 'ru', slk: 'sk', slv: 'sl', spa: 'es', srp: 'sr', swe: 'sv', tha: 'th',
    tur: 'tr', ukr: 'uk', vie: 'vi', zho: 'zh',
};

/**
 * @param {string} name A bus name
 * @returns {boolean} Whether the name is a speech recognizer provider
 */
export function isRecognizerName(name) {
    return typeof name === 'string' && !name.startsWith(':') &&
        name.endsWith(`.${RECOGNIZER_SUFFIX}`);
}

/**
 * @param {string} name A provider's bus name
 * @returns {string} The object path of its recognizer
 */
export function objectPathForName(name) {
    return `/${name.replaceAll('.', '/')}`;
}

/**
 * @param {string} line One line a provider wrote to the result pipe
 * @returns {{type: string, text: string}|null} The result, or null if the
 *   line is not one
 */
export function parseResultLine(line) {
    let data;
    try {
        data = JSON.parse(line);
    } catch {
        return null;
    }

    if (data === null || typeof data !== 'object')
        return null;

    for (const type of ['interim', 'final', 'error']) {
        if (typeof data[type] === 'string')
            return {type, text: data[type]};
    }
    return null;
}

/**
 * @param {string} tag A BCP 47 tag or a locale-like string
 * @returns {string} The lowercase primary subtag
 */
export function primaryLanguage(tag) {
    return tag.split(/[-_.@]/)[0].toLowerCase();
}

/**
 * @param {Array} unpacked The unpacked value of the Models property
 * @returns {{name: string, id: string, features: number, languages: string[]}[]}
 *   The models
 */
export function parseModels(unpacked) {
    if (!Array.isArray(unpacked))
        return [];

    return unpacked.map(([name, id, features, languages]) =>
        ({name, id, features, languages}));
}

/**
 * @param {{languages: string[]}[]} models Models of one provider
 * @param {string[]} candidates BCP 47 tags, the most wanted first
 * @returns {string|null} The first candidate some model covers, or null
 */
export function findCoveredLanguage(models, candidates) {
    for (const candidate of candidates) {
        const wanted = primaryLanguage(candidate);
        for (const model of models) {
            if (model.languages.some(tag => primaryLanguage(tag) === wanted))
                return candidate;
        }
    }
    return null;
}

/**
 * @param {GnomeDesktop.XkbInfo} xkbInfo The layout database
 * @param {string} layoutId An XKB layout id such as "ch+fr"
 * @returns {string[]} The languages of the layout as BCP 47 tags
 */
export function layoutLanguages(xkbInfo, layoutId) {
    let codes;
    try {
        codes = xkbInfo.get_languages_for_layout(layoutId) ?? [];
    } catch {
        return [];
    }
    return codes.map(code => ISO_639_3_TO_BCP47[code] ?? code);
}

/**
 * @param {string} text A final result
 * @param {boolean} hasPrevious Whether this session committed a final already
 * @returns {string} The text to commit, separated from the previous phrase
 */
export function joinFinal(text, hasPrevious) {
    if (text === '')
        return '';
    return hasPrevious ? ` ${text}` : text;
}

/**
 * Finds the speech recognizer providers on the session bus and the languages
 * their models cover. Emits `providers-changed`.
 */
/**
 * A connected pair of unix stream sockets, the first end for us. gjs cannot
 * get the descriptors out of GLibUnix.open_pipe() (the array it fills stays
 * the caller's), and Gio has no socketpair(), so the pair comes from a
 * listener on a random abstract address that is closed once it accepted. An
 * end that some other process connected is refused.
 *
 * @returns {Gio.Socket[]} Our end and the end for the provider
 */
export function openSocketPair() {
    const address = Gio.UnixSocketAddress.new_with_type(
        `atoll-speech-${GLib.uuid_string_random()}`,
        Gio.UnixSocketAddressType.ABSTRACT);
    const newSocket = () => Gio.Socket.new(Gio.SocketFamily.UNIX,
        Gio.SocketType.STREAM, Gio.SocketProtocol.DEFAULT);

    const listener = newSocket();
    const ends = [];
    try {
        listener.bind(address, false);
        listener.listen();

        const ours = newSocket();
        ends.push(ours);
        ours.connect(address, null);
        const theirs = listener.accept(null);
        ends.push(theirs);

        const self = new Gio.Credentials().get_unix_pid();
        if (theirs.get_credentials().get_unix_pid() !== self)
            throw new Error('Another process connected to the result socket');
        return [ours, theirs];
    } catch (e) {
        ends.forEach(end => end.close());
        throw e;
    } finally {
        listener.close();
    }
}

/**
 * Calls back once the files under some directories have changed and been
 * quiet again for a while. A directory that does not exist is waited for at
 * its nearest existing parent: a file monitor on a missing path would poll.
 */
class DirectoryWatch {
    constructor(paths, settleMs, callback) {
        this._paths = paths.filter(path => GLib.path_is_absolute(path));
        this._settleMs = settleMs;
        this._callback = callback;
        this._monitors = new Map();
        this._timeoutId = 0;
        this._update();
    }

    destroy() {
        for (const {monitor} of this._monitors.values())
            monitor.cancel();
        this._monitors.clear();

        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;
    }

    // What to monitor now: directory -> the names in it that matter, or null
    // for all of them
    _wanted() {
        const wanted = new Map();
        const addTree = (path, depth) => {
            wanted.set(path, null);
            if (depth === 0)
                return;

            let children;
            try {
                children = Gio.File.new_for_path(path).enumerate_children(
                    'standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
            } catch {
                return;
            }
            let info;
            while ((info = children.next_file(null))) {
                if (info.get_file_type() === Gio.FileType.DIRECTORY)
                    addTree(`${path}/${info.get_name()}`, depth - 1);
            }
        };

        for (let path of this._paths) {
            if (GLib.file_test(path, GLib.FileTest.IS_DIR)) {
                addTree(path, MODEL_WATCH_DEPTH);
                continue;
            }

            let name;
            do {
                name = GLib.path_get_basename(path);
                path = GLib.path_get_dirname(path);
            } while (!GLib.file_test(path, GLib.FileTest.IS_DIR));

            if (!wanted.has(path))
                wanted.set(path, new Set());
            wanted.get(path)?.add(name);
        }
        return wanted;
    }

    _update() {
        const wanted = this._wanted();

        for (const [path, {monitor}] of this._monitors) {
            if (!wanted.has(path)) {
                monitor.cancel();
                this._monitors.delete(path);
            }
        }

        for (const [path, names] of wanted) {
            const existing = this._monitors.get(path);
            if (existing) {
                existing.names = names;
                continue;
            }

            try {
                const monitor = Gio.File.new_for_path(path).monitor_directory(
                    Gio.FileMonitorFlags.WATCH_MOVES, null);
                this._monitors.set(path, {monitor, names});
                monitor.connect('changed',
                    (_m, file, otherFile, event) => this._onChanged(path, file, otherFile, event));
            } catch (e) {
                console.debug(`Could not monitor ${path}: ${e.message}`);
            }
        }
    }

    _onChanged(path, file, otherFile, event) {
        const entry = this._monitors.get(path);
        if (!entry)
            return;

        const {names} = entry;
        if (names && ![file, otherFile].some(f => f && names.has(f.get_basename())))
            return;

        // A directory that is gone would be polled for
        if (event === Gio.FileMonitorEvent.DELETED && file.get_path() === path) {
            entry.monitor.cancel();
            this._monitors.delete(path);
        }
        this._update();

        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._settleMs, () => {
            this._timeoutId = 0;
            this._callback();
            return GLib.SOURCE_REMOVE;
        });
    }
}

export class SpeechRecognizerClient extends Signals.EventEmitter {
    /**
     * @param {Gio.DBusConnection} connection The session bus
     * @param {number} settleMs How long model directories must be quiet after
     *   a change before the models are read again
     */
    constructor(connection = Gio.DBus.session, settleMs = MODEL_SETTLE_MS) {
        super();

        this._connection = connection;
        this._settleMs = settleMs;
        this._providers = new Map();
        // Per provider, a watch on its model directories
        this._watches = new Map();
        // Providers whose models changed on disk since they were last started
        this._stale = new Set();
        this._refreshing = false;
        this._refreshAgain = false;
        this._destroyed = false;

        this._subscriptions = [
            this._connection.signal_subscribe(
                'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
                '/org/freedesktop/DBus', null, Gio.DBusSignalFlags.NONE,
                (_c, _s, _p, _i, _n, params) => {
                    const [name] = params.deepUnpack();
                    if (isRecognizerName(name))
                        this._refresh();
                }),
            this._connection.signal_subscribe(
                null, PROPERTIES_IFACE, 'PropertiesChanged', null, RECOGNIZER_IFACE,
                Gio.DBusSignalFlags.NONE, () => this._refresh()),
        ];

        this._refresh();
    }

    destroy() {
        this._destroyed = true;
        for (const id of this._subscriptions)
            this._connection.signal_unsubscribe(id);
        this._subscriptions = [];

        for (const {watch} of this._watches.values())
            watch.destroy();
        this._watches.clear();
    }

    get connection() {
        return this._connection;
    }

    /**
     * @param {string[]} candidates BCP 47 tags, the most wanted first
     * @returns {{busName: string, language: string}|null} A provider with a
     *   model for one of the languages, or null
     */
    findRecognizer(candidates) {
        for (const [busName, models] of this._providers) {
            const language = findCoveredLanguage(models, candidates);
            if (language !== null)
                return {busName, language};
        }
        return null;
    }

    async _listNames(method) {
        const reply = await this._connection.call(
            'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            method, null, new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE, -1, null);
        return reply.deepUnpack()[0];
    }

    async _readProvider(name, flags) {
        const reply = await this._connection.call(
            name, objectPathForName(name), PROPERTIES_IFACE, 'GetAll',
            new GLib.Variant('(s)', [RECOGNIZER_IFACE]),
            new GLib.VariantType('(a{sv})'), flags, 5000, null);
        const properties = reply.recursiveUnpack()[0];
        return {
            models: parseModels(properties.Models),
            directories: properties.ModelDirectories ?? [],
        };
    }

    _watchDirectories(name, directories) {
        const key = JSON.stringify(directories);
        const old = this._watches.get(name);
        if (old?.key === key)
            return;

        old?.watch.destroy();
        const watch = new DirectoryWatch(directories, this._settleMs, () => {
            this._stale.add(name);
            this._refresh();
        });
        this._watches.set(name, {key, watch});
    }

    async _refresh() {
        if (this._refreshing) {
            this._refreshAgain = true;
            return;
        }

        this._refreshing = true;
        try {
            do {
                this._refreshAgain = false;
                // eslint-disable-next-line no-await-in-loop
                await this._refreshOnce();
            } while (this._refreshAgain && !this._destroyed);
        } finally {
            this._refreshing = false;
        }
    }

    async _refreshOnce() {
        let names, running;
        try {
            const [owned, activatable] = await Promise.all([
                this._listNames('ListNames'),
                this._listNames('ListActivatableNames'),
            ]);
            running = new Set(owned);
            names = new Set([...owned, ...activatable].filter(isRecognizerName));
        } catch (e) {
            console.warn(`Could not list speech recognizers: ${e.message}`);
            return;
        }

        const providers = new Map();
        await Promise.all([...names].map(async name => {
            // A provider may exit when idle. Reading may start one only the
            // first time and once its models changed on disk, or it would be
            // started again each time it exits; otherwise its models are read
            // while it runs
            const known = this._providers.get(name);
            const isRunning = running.has(name);
            const stale = this._stale.has(name);
            if (known && !isRunning && !stale) {
                providers.set(name, known);
                return;
            }

            // A running provider may have looked before the change, so it
            // stays stale until it has been started anew
            if (!isRunning)
                this._stale.delete(name);

            const flags = known && isRunning
                ? Gio.DBusCallFlags.NO_AUTO_START
                : Gio.DBusCallFlags.NONE;
            try {
                const {models, directories} = await this._readProvider(name, flags);
                providers.set(name, models);
                if (!this._destroyed)
                    this._watchDirectories(name, directories);
            } catch (e) {
                console.debug(`Could not read the models of ${name}: ${e.message}`);
                providers.set(name, known ?? []);
            }
        }));

        if (this._destroyed)
            return;

        for (const [name, {watch}] of this._watches) {
            if (!providers.has(name)) {
                watch.destroy();
                this._watches.delete(name);
            }
        }

        this._providers = providers;
        this.emit('providers-changed');
    }
}

/**
 * One dictation: records the microphone, hands the audio to a provider, and
 * reports what it recognizes. Emits `ended` once, when nothing more will come.
 */
export class DictationSession extends Signals.EventEmitter {
    /**
     * @param {object} params Session parameters
     * @param {Gio.DBusConnection} params.connection The session bus
     * @param {string} params.busName The provider
     * @param {string} params.language BCP 47 tag of the language spoken
     * @param {Function} params.setPreedit Called with the interim text, or null
     * @param {Function} params.commit Called with text to insert, may return a promise
     */
    constructor({connection, busName, language, setPreedit, commit}) {
        super();

        this._connection = connection;
        this._busName = busName;
        this._language = language;
        this._setPreedit = setPreedit;
        this._commit = commit;

        this._process = null;
        this._results = null;
        this._stream = null;
        this._cancellable = new Gio.Cancellable();
        this._stopTimeoutId = 0;
        this._hasFinal = false;
        this._stopping = false;
        this._ended = false;
    }

    async start() {
        const fdList = Gio.UnixFDList.new();
        let ours = null, theirs = null;
        try {
            // The recorder writes straight into the provider; when it exits,
            // the provider reads the end of the audio
            this._process = Gio.Subprocess.new(RECORD_COMMAND,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            [ours, theirs] = openSocketPair();

            const audioIndex = fdList.append(this._process.get_stdout_pipe().get_fd());
            const resultIndex = fdList.append(theirs.get_fd());

            const options = {
                interim: new GLib.Variant('b', true),
                continuous: new GLib.Variant('b', true),
            };
            await this._connection.call_with_unix_fd_list(
                this._busName, objectPathForName(this._busName),
                RECOGNIZER_IFACE, 'Recognize',
                new GLib.Variant('(hhssa{sv})',
                    [audioIndex, resultIndex, '', this._language, options]),
                null, Gio.DBusCallFlags.NONE, -1, fdList, this._cancellable);
        } catch (e) {
            ours?.close();
            console.warn(`Could not start dictation: ${e.message}`);
            this._end();
            return;
        } finally {
            // Only the provider may keep the write end of the results: any
            // other copy, the one the fd list holds until it is collected
            // included, keeps their end from ever being read
            for (const fd of fdList.steal_fds())
                GLib.close(fd);
            theirs?.close();
            this._process?.get_stdout_pipe().close(null);
        }

        this._results = ours.connection_factory_create_connection();
        this._stream = new Gio.DataInputStream({
            base_stream: this._results.get_input_stream(),
        });

        if (this._stopping) {
            // Stopped while the call was in flight
            this._process?.send_signal(SIGTERM);
            this._armStopTimeout();
        }

        await this._readResults();
    }

    /**
     * Ends listening. With `discard` the pending results are dropped, otherwise
     * the provider still delivers what it recognized so far.
     *
     * @param {boolean} discard Whether to drop what is still to come
     */
    stop(discard = false) {
        if (this._ended)
            return;

        if (discard) {
            this._cancellable.cancel();
            this._end();
            return;
        }

        if (this._stopping)
            return;
        this._stopping = true;

        if (this._process) {
            this._process.send_signal(SIGTERM);
            if (this._stream)
                this._armStopTimeout();
        }
    }

    _armStopTimeout() {
        if (this._stopTimeoutId)
            return;
        this._stopTimeoutId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, STOP_TIMEOUT_SECONDS, () => {
                this._stopTimeoutId = 0;
                this._end();
                return GLib.SOURCE_REMOVE;
            });
        GLib.Source.set_name_by_id(this._stopTimeoutId,
            '[gnome-shell] DictationSession stop timeout');
    }

    async _readResults() {
        const decoder = new TextDecoder();
        try {
            while (!this._ended) {
                // eslint-disable-next-line no-await-in-loop
                const [line] = await this._stream.read_line_async(
                    GLib.PRIORITY_DEFAULT, this._cancellable);
                if (line === null)
                    break;

                // eslint-disable-next-line no-await-in-loop
                if (!await this._handleLine(decoder.decode(line)))
                    break;
            }
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) &&
                !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CLOSED))
                console.warn(`Reading dictation results failed: ${e.message}`);
        }
        this._end();
    }

    async _handleLine(line) {
        const result = parseResultLine(line);
        if (result === null)
            return true;

        switch (result.type) {
        case 'interim':
            this._setPreedit(result.text === '' ? null : result.text);
            return true;
        case 'final': {
            this._setPreedit(null);
            const text = joinFinal(result.text, this._hasFinal);
            if (text === '')
                return true;
            this._hasFinal = true;
            await this._commit(text);
            return true;
        }
        default:
            console.debug(`Dictation ended with "${result.text}"`);
            return false;
        }
    }

    _end() {
        if (this._ended)
            return;
        this._ended = true;

        if (this._stopTimeoutId) {
            GLib.source_remove(this._stopTimeoutId);
            this._stopTimeoutId = 0;
        }

        this._cancellable.cancel();
        this._process?.send_signal(SIGTERM);
        this._process = null;

        try {
            this._stream?.close(null);
            this._results?.close(null);
        } catch {
            // Already closed
        }
        this._stream = null;
        this._results = null;

        try {
            this._setPreedit(null);
        } catch (e) {
            console.warn(`Could not clear the preedit: ${e.message}`);
        }

        this.emit('ended');
    }
}
