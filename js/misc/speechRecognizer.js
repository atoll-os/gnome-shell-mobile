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

export class SpeechRecognizerClient extends Signals.EventEmitter {
    /**
     * @param {Gio.DBusConnection} connection The session bus
     */
    constructor(connection = Gio.DBus.session) {
        super();

        this._connection = connection;
        this._providers = new Map();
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

    async _readModels(name, flags) {
        const reply = await this._connection.call(
            name, objectPathForName(name), PROPERTIES_IFACE, 'Get',
            new GLib.Variant('(ss)', [RECOGNIZER_IFACE, 'Models']),
            new GLib.VariantType('(v)'), flags, 5000, null);
        return parseModels(reply.get_child_value(0).get_variant().recursiveUnpack());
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
            // first time, or it would be started again each time it exits;
            // after that its models are read while it runs
            const known = this._providers.get(name);
            if (known && !running.has(name)) {
                providers.set(name, known);
                return;
            }

            const flags = known
                ? Gio.DBusCallFlags.NO_AUTO_START
                : Gio.DBusCallFlags.NONE;
            try {
                providers.set(name, await this._readModels(name, flags));
            } catch (e) {
                console.debug(`Could not read the models of ${name}: ${e.message}`);
                providers.set(name, known ?? []);
            }
        }));

        if (this._destroyed)
            return;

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
