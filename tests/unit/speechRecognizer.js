import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as SpeechRecognizer from 'resource:///org/gnome/shell/misc/speechRecognizer.js';

describe('isRecognizerName()', () => {
    it('accepts a well-known name that ends in Speech.Recognizer', () => {
        expect(SpeechRecognizer.isRecognizerName('org.atollos.Speech.Recognizer')).toBeTrue();
        expect(SpeechRecognizer.isRecognizerName('com.example.Speech.Recognizer')).toBeTrue();
    });

    it('rejects other names', () => {
        expect(SpeechRecognizer.isRecognizerName('org.freedesktop.Speech.Provider')).toBeFalse();
        expect(SpeechRecognizer.isRecognizerName('org.atollos.Speech.Recognizer.Extra')).toBeFalse();
        expect(SpeechRecognizer.isRecognizerName('NotSpeech.Recognizer')).toBeFalse();
    });

    it('rejects unique names', () => {
        expect(SpeechRecognizer.isRecognizerName(':1.42')).toBeFalse();
    });
});

describe('objectPathForName()', () => {
    it('turns dots into slashes', () => {
        expect(SpeechRecognizer.objectPathForName('org.atollos.Speech.Recognizer'))
            .toBe('/org/atollos/Speech/Recognizer');
    });
});

describe('parseResultLine()', () => {
    it('reads the three kinds of result', () => {
        expect(SpeechRecognizer.parseResultLine('{"interim": "hel"}'))
            .toEqual({type: 'interim', text: 'hel'});
        expect(SpeechRecognizer.parseResultLine('{"final": "hello"}'))
            .toEqual({type: 'final', text: 'hello'});
        expect(SpeechRecognizer.parseResultLine('{"error": "no-speech"}'))
            .toEqual({type: 'error', text: 'no-speech'});
    });

    it('keeps non-ASCII text', () => {
        expect(SpeechRecognizer.parseResultLine('{"final": "Grüße"}').text).toBe('Grüße');
    });

    it('ignores what is not a result', () => {
        expect(SpeechRecognizer.parseResultLine('')).toBeNull();
        expect(SpeechRecognizer.parseResultLine('not json')).toBeNull();
        expect(SpeechRecognizer.parseResultLine('null')).toBeNull();
        expect(SpeechRecognizer.parseResultLine('[]')).toBeNull();
        expect(SpeechRecognizer.parseResultLine('{"other": "x"}')).toBeNull();
        expect(SpeechRecognizer.parseResultLine('{"final": 3}')).toBeNull();
    });
});

describe('primaryLanguage()', () => {
    it('keeps the lowercase primary subtag', () => {
        expect(SpeechRecognizer.primaryLanguage('en-US')).toBe('en');
        expect(SpeechRecognizer.primaryLanguage('de_DE.UTF-8')).toBe('de');
        expect(SpeechRecognizer.primaryLanguage('DE')).toBe('de');
    });
});

describe('findCoveredLanguage()', () => {
    const models = SpeechRecognizer.parseModels([
        ['German', 'de-small', 1, ['de', 'de-AT']],
        ['English', 'en-small', 3, ['en-US']],
    ]);

    it('parses the models property', () => {
        expect(models[0]).toEqual({
            name: 'German', id: 'de-small', features: 1, languages: ['de', 'de-AT'],
        });
    });

    it('matches on the primary subtag', () => {
        expect(SpeechRecognizer.findCoveredLanguage(models, ['en'])).toBe('en');
        expect(SpeechRecognizer.findCoveredLanguage(models, ['de-CH'])).toBe('de-CH');
    });

    it('prefers the first candidate that is covered', () => {
        expect(SpeechRecognizer.findCoveredLanguage(models, ['fr', 'en', 'de'])).toBe('en');
    });

    it('returns null when no model covers a candidate', () => {
        expect(SpeechRecognizer.findCoveredLanguage(models, ['fr'])).toBeNull();
        expect(SpeechRecognizer.findCoveredLanguage(models, [])).toBeNull();
        expect(SpeechRecognizer.findCoveredLanguage([], ['en'])).toBeNull();
    });

    it('survives a malformed property value', () => {
        expect(SpeechRecognizer.parseModels(null)).toEqual([]);
    });
});

describe('layoutLanguages()', () => {
    const xkbInfo = {
        get_languages_for_layout: id => ({ch: ['gsw', 'deu'], us: ['eng']})[id],
    };

    it('maps ISO 639-3 codes to BCP 47 tags', () => {
        expect(SpeechRecognizer.layoutLanguages(xkbInfo, 'us')).toEqual(['en']);
        expect(SpeechRecognizer.layoutLanguages(xkbInfo, 'ch')).toEqual(['gsw', 'de']);
    });

    it('gives nothing for an unknown layout', () => {
        expect(SpeechRecognizer.layoutLanguages(xkbInfo, 'zz')).toEqual([]);
    });
});

describe('joinFinal()', () => {
    it('does not separate the first phrase', () => {
        expect(SpeechRecognizer.joinFinal('hello', false)).toBe('hello');
    });

    it('separates a later phrase with one space', () => {
        expect(SpeechRecognizer.joinFinal('world', true)).toBe(' world');
    });

    it('commits nothing for an empty phrase', () => {
        expect(SpeechRecognizer.joinFinal('', true)).toBe('');
    });
});

describe('openSocketPair()', () => {
    it('connects two real descriptors', () => {
        const [ours, theirs] = SpeechRecognizer.openSocketPair();
        try {
            expect(ours.get_fd()).toBeGreaterThan(2);
            expect(theirs.get_fd()).toBeGreaterThan(2);
            expect(ours.get_fd()).not.toBe(theirs.get_fd());

            theirs.send(new TextEncoder().encode('{"final": "hallo"}\n'), null);
            theirs.close();

            const stream = new Gio.DataInputStream({
                base_stream: ours.connection_factory_create_connection().get_input_stream(),
            });
            const [line] = stream.read_line(null);
            expect(new TextDecoder().decode(line)).toBe('{"final": "hallo"}');
            expect(stream.read_line(null)[0]).toBeNull();
        } finally {
            ours.close();
        }
    });
});

describe('SpeechRecognizerClient', () => {
    const NAME = 'org.atollos.Speech.Recognizer';
    const GERMAN = [['German', 'de-small', 1, ['de']]];
    const ENGLISH = [['English', 'en-small', 1, ['en']]];

    // A session bus with one provider, as far as the client sees it
    class FakeBus {
        running = false;
        activatable = true;
        models = GERMAN;
        fails = false;
        directories = null;
        reads = [];

        signal_subscribe(_sender, _iface, member, _path, _arg0, _flags, callback) {
            if (member === 'NameOwnerChanged')
                this._nameOwnerChanged = callback;
            return 1;
        }

        signal_unsubscribe() {}

        async call(_dest, _path, _iface, method, _params, _type, flags) {
            if (method === 'ListNames')
                return new GLib.Variant('(as)', [this.running ? [NAME] : []]);
            if (method === 'ListActivatableNames')
                return new GLib.Variant('(as)', [this.activatable ? [NAME] : []]);

            this.reads.push(flags);
            if (!this.running && flags !== Gio.DBusCallFlags.NONE)
                throw new Error('Not running');
            if (this.fails)
                throw new Error('No reply');
            this.running = true;
            const properties = {
                Models: new GLib.Variant('a(sstas)', this.models),
            };
            if (this.directories)
                properties.ModelDirectories = new GLib.Variant('as', this.directories);
            return new GLib.Variant('(a{sv})', [properties]);
        }

        setRunning(running) {
            this.running = running;
            this._nameOwnerChanged(null, null, null, null, null,
                new GLib.Variant('(sss)',
                    [NAME, running ? '' : ':1.1', running ? ':1.1' : '']));
        }
    }

    function refreshed(client) {
        return new Promise(resolve => {
            const id = client.connect('providers-changed', () => {
                client.disconnect(id);
                resolve();
            });
        });
    }

    async function setRunning(client, bus, running) {
        const done = refreshed(client);
        bus.setRunning(running);
        await done;
    }

    async function newClient(bus) {
        const client = new SpeechRecognizer.SpeechRecognizerClient(bus, 100);
        await refreshed(client);
        return client;
    }

    it('may start a provider to read its models the first time', async () => {
        const bus = new FakeBus();
        const client = await newClient(bus);

        expect(bus.reads).toEqual([Gio.DBusCallFlags.NONE]);
        expect(client.findRecognizer(['de'])?.busName).toBe(NAME);
    });

    it('keeps the models and reads nothing when the provider exits', async () => {
        const bus = new FakeBus();
        const client = await newClient(bus);
        bus.reads = [];
        await setRunning(client, bus, false);

        expect(bus.reads).toEqual([]);
        expect(client.findRecognizer(['de'])?.busName).toBe(NAME);
    });

    it('reads the models again, without starting it, when it appears', async () => {
        const bus = new FakeBus();
        const client = await newClient(bus);
        await setRunning(client, bus, false);
        bus.reads = [];
        bus.models = ENGLISH;
        await setRunning(client, bus, true);

        expect(bus.reads).toEqual([Gio.DBusCallFlags.NO_AUTO_START]);
        expect(client.findRecognizer(['de'])).toBeNull();
        expect(client.findRecognizer(['en'])?.busName).toBe(NAME);
    });

    it('keeps the models when a running provider does not answer', async () => {
        const bus = new FakeBus();
        const client = await newClient(bus);
        bus.fails = true;
        await setRunning(client, bus, true);

        expect(client.findRecognizer(['de'])?.busName).toBe(NAME);
    });

    it('forgets a provider that is gone and cannot be started', async () => {
        const bus = new FakeBus();
        const client = await newClient(bus);
        bus.activatable = false;
        await setRunning(client, bus, false);

        expect(client.findRecognizer(['de'])).toBeNull();
    });

    it('does not start a provider again that failed its first read', async () => {
        const bus = new FakeBus();
        bus.fails = true;
        const client = await newClient(bus);
        bus.reads = [];
        await setRunning(client, bus, false);

        expect(bus.reads).toEqual([]);
    });

    describe('with model directories', () => {
        let root, models, bus, client;

        const sleep = ms => new Promise(resolve => {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
        const mkdir = path => GLib.mkdir_with_parents(path, 0o700);
        const write = path => GLib.file_set_contents(path, 'x');
        const remove = path => Gio.File.new_for_path(path).delete(null);

        beforeEach(async () => {
            root = GLib.Dir.make_tmp('speech-XXXXXX');
            // Not there yet, as before the first model package is installed
            models = `${root}/provider/models`;
            bus = new FakeBus();
            bus.directories = [models];
            client = await newClient(bus);
            await setRunning(client, bus, false);
            bus.reads = [];
        });

        afterEach(() => client.destroy());

        it('starts the provider once when a model is installed', async () => {
            bus.models = ENGLISH;
            mkdir(`${models}/en`);
            write(`${models}/en/weights`);
            await sleep(400);

            expect(bus.reads).toEqual([Gio.DBusCallFlags.NONE]);
            expect(client.findRecognizer(['en'])?.busName).toBe(NAME);
        });

        it('sees files written into a model and a model removed', async () => {
            mkdir(`${models}/en/am`);
            await sleep(400);
            await setRunning(client, bus, false);
            bus.reads = [];

            write(`${models}/en/am/weights`);
            await sleep(400);
            expect(bus.reads).toEqual([Gio.DBusCallFlags.NONE]);
            await setRunning(client, bus, false);
            bus.reads = [];

            remove(`${models}/en/am/weights`);
            remove(`${models}/en/am`);
            remove(`${models}/en`);
            remove(models);
            await sleep(400);
            expect(bus.reads).toEqual([Gio.DBusCallFlags.NONE]);
        });

        it('reads nothing for a change beside a missing directory', async () => {
            write(`${root}/other`);
            await sleep(400);

            expect(bus.reads).toEqual([]);
        });

        it('starts a running provider anew only after it exits', async () => {
            await setRunning(client, bus, true);
            bus.reads = [];
            mkdir(`${models}/en`);
            await sleep(400);
            expect(bus.reads).toEqual([Gio.DBusCallFlags.NO_AUTO_START]);

            bus.reads = [];
            await setRunning(client, bus, false);
            expect(bus.reads).toEqual([Gio.DBusCallFlags.NONE]);
        });

        it('stops watching when destroyed', async () => {
            client.destroy();
            mkdir(`${models}/en`);
            await sleep(400);

            expect(bus.reads).toEqual([]);
        });
    });
});
