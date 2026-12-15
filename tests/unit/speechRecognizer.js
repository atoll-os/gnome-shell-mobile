import Gio from 'gi://Gio';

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
