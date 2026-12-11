import Gio from 'gi://Gio';

// Where the system records which kind of secret a user's screen lock takes.
// The file is <dir>/<user name>; it is optional, and its absence leaves the
// lock screen as it is without it.
export const SCREEN_LOCK_DIR = '/var/lib/atoll/screen-lock';

// What the PIN pad shows when nothing says how long the PIN is.
export const DEFAULT_PIN_LENGTH = 6;

const MIN_PIN_LENGTH = 4;
const MAX_PIN_LENGTH = 12;

/**
 * parseScreenLockSecret:
 *
 * @param {string} text contents of the file: `pin`, `pin <length>` or `password`
 * @returns {{form: ?string, length: ?number}} what the file says; anything
 *   it does not say, or says unreadably, is %null
 */
export function parseScreenLockSecret(text) {
    const [form, count] = text.trim().split(/\s+/);
    const result = {form: null, length: null};

    if (form !== 'pin' && form !== 'password')
        return result;

    result.form = form;

    if (form === 'pin' && /^\d+$/.test(count ?? '')) {
        const length = Number.parseInt(count, 10);
        if (length >= MIN_PIN_LENGTH && length <= MAX_PIN_LENGTH)
            result.length = length;
    }

    return result;
}

/**
 * readScreenLockSecret:
 *
 * @param {string} userName the user whose screen lock to look up
 * @param {string} [dir] directory holding the files
 * @returns {{form: ?string, length: ?number}} see parseScreenLockSecret();
 *   all %null if the file is missing or cannot be read
 */
export function readScreenLockSecret(userName, dir = SCREEN_LOCK_DIR) {
    try {
        const file = Gio.File.new_for_path(`${dir}/${userName}`);
        const [, bytes] = file.load_contents(null);
        return parseScreenLockSecret(new TextDecoder().decode(bytes));
    } catch {
        return {form: null, length: null};
    }
}

/**
 * pinLengthOf:
 *
 * @param {{length: ?number}} secret result of readScreenLockSecret()
 * @returns {number} how many digits the PIN pad expects
 */
export function pinLengthOf(secret) {
    return secret.length ?? DEFAULT_PIN_LENGTH;
}

/**
 * shouldSubmitPin:
 *
 * A wrong attempt counts against the lockout, so the PIN is only sent once it
 * has the one length it is known (or assumed) to have.
 *
 * @param {number} typedLength digits entered so far
 * @param {number} pinLength digits the PIN has
 * @param {boolean} padActive whether the PIN pad is the active input
 * @returns {boolean}
 */
export function shouldSubmitPin(typedLength, pinLength, padActive) {
    return padActive && typedLength === pinLength;
}
