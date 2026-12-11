import GLib from 'gi://GLib';

import * as ScreenLockSecret from 'resource:///org/gnome/shell/misc/screenLockSecret.js';

describe('parseScreenLockSecret()', () => {
    it('reads a password', () => {
        expect(ScreenLockSecret.parseScreenLockSecret('password\n'))
            .toEqual({form: 'password', length: null});
    });

    it('reads a PIN without a length', () => {
        expect(ScreenLockSecret.parseScreenLockSecret('pin\n'))
            .toEqual({form: 'pin', length: null});
    });

    it('reads the length of a PIN', () => {
        expect(ScreenLockSecret.parseScreenLockSecret('pin 4\n'))
            .toEqual({form: 'pin', length: 4});
    });

    it('ignores a length outside 4 to 12', () => {
        expect(ScreenLockSecret.parseScreenLockSecret('pin 3').length).toBeNull();
        expect(ScreenLockSecret.parseScreenLockSecret('pin 13').length).toBeNull();
    });

    it('ignores a length that is not a number', () => {
        expect(ScreenLockSecret.parseScreenLockSecret('pin six').length).toBeNull();
    });

    it('gives no length to a password', () => {
        expect(ScreenLockSecret.parseScreenLockSecret('password 6').length).toBeNull();
    });

    it('knows nothing of an unknown form', () => {
        expect(ScreenLockSecret.parseScreenLockSecret('swipe'))
            .toEqual({form: null, length: null});
        expect(ScreenLockSecret.parseScreenLockSecret(''))
            .toEqual({form: null, length: null});
    });
});

describe('readScreenLockSecret()', () => {
    const none = {form: null, length: null};

    it('reads the file of the user', () => {
        const dir = GLib.dir_make_tmp('screen-lock-XXXXXX');
        GLib.file_set_contents(`${dir}/alice`, 'pin 4\n');
        expect(ScreenLockSecret.readScreenLockSecret('alice', dir))
            .toEqual({form: 'pin', length: 4});
    });

    it('degrades to nothing when the file is missing', () => {
        const dir = GLib.dir_make_tmp('screen-lock-XXXXXX');
        expect(ScreenLockSecret.readScreenLockSecret('bob', dir)).toEqual(none);
    });

    it('degrades to nothing when the file cannot be read', () => {
        const dir = GLib.dir_make_tmp('screen-lock-XXXXXX');
        GLib.mkdir_with_parents(`${dir}/alice`, 0o755);
        expect(ScreenLockSecret.readScreenLockSecret('alice', dir)).toEqual(none);
    });
});

describe('pinLengthOf()', () => {
    it('uses the recorded length', () => {
        expect(ScreenLockSecret.pinLengthOf({form: 'pin', length: 4})).toBe(4);
    });

    it('falls back to the default without one', () => {
        expect(ScreenLockSecret.pinLengthOf({form: null, length: null})).toBe(6);
        expect(ScreenLockSecret.pinLengthOf({form: 'pin', length: null})).toBe(6);
    });
});

describe('shouldSubmitPin()', () => {
    it('submits at the PIN length', () => {
        expect(ScreenLockSecret.shouldSubmitPin(4, 4, true)).toBeTrue();
    });

    it('does not submit before the PIN length', () => {
        expect(ScreenLockSecret.shouldSubmitPin(3, 4, true)).toBeFalse();
    });

    it('does not submit past it', () => {
        expect(ScreenLockSecret.shouldSubmitPin(5, 4, true)).toBeFalse();
    });

    it('does not submit a 4 digit PIN at 6, the upstream length', () => {
        expect(ScreenLockSecret.shouldSubmitPin(6, 4, true)).toBeFalse();
    });

    it('does not submit while the pad is hidden', () => {
        expect(ScreenLockSecret.shouldSubmitPin(4, 4, false)).toBeFalse();
    });
});
