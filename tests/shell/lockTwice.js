import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ScreenShield from 'resource:///org/gnome/shell/ui/screenShield.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as UserVerifier from 'resource:///org/gnome/shell/gdm/userVerifier.js';

// org.gnome.ScreenSaver.Lock() returns once the lock screen is shown, also
// when it is shown already.

function lock() {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(Gio.DBus.session.get_unique_name(),
            '/org/gnome/ScreenSaver', 'org.gnome.ScreenSaver', 'Lock',
            null, null, Gio.DBusCallFlags.NONE, 5000, null,
            (connection, res) => {
                try {
                    connection.call_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
    });
}

async function waitFor(what, condition) {
    for (let i = 0; i < 50 && !condition(); i++)
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);

    if (!condition())
        throw new Error(`Timed out waiting for ${what}`);
}

/**
 * run:
 */
export async function run() {
    Main.overview.hide();
    await Scripting.waitLeisure();

    // The unlock dialog may start verifying the user, over a
    // reauthentication channel to GDM that the mocked GDM of the test runner
    // can't open: leave the verification pending instead
    const {prototype} = UserVerifier.ShellUserVerifier;
    const {_getUserVerifierProxies} = prototype;
    prototype._getUserVerifierProxies = () => new Promise(() => {});

    // There is a screen shield only where logind lets the session lock
    const shield = Main.screenShield ?? new ScreenShield.ScreenShield();

    await lock();
    if (!shield.locked || !shield.lockScreenShown)
        throw new Error('Lock() returned before the lock screen was shown');

    // The lock screen is shown already, so it isn't shown again
    await lock();

    shield.deactivate(false);
    await waitFor('the unlock', () => !shield.locked && !shield.active);
    await Scripting.waitLeisure();

    prototype._getUserVerifierProxies = _getUserVerifierProxies;
}
